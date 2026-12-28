"""Start the local BCI control lab."""

import argparse
import hmac
import json
import secrets
import signal
from contextlib import nullcontext
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from .ao_lab import laboratory
from .bioamp import BioAmpBridge
from .control import Conflict, Hub
from .decoders import make_decoder
from .noca import NocaAdapter
from .sync import EventSync

STATIC = Path(__file__).with_name("static")


class Handler(BaseHTTPRequestHandler):
    def send(self, code, data, mime="application/json; charset=utf-8"):
        if not isinstance(data, bytes):
            data = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
        )
        self.end_headers()
        self.wfile.write(data)

    def local_host(self):
        return self.headers.get("Host") in (
            f"127.0.0.1:{self.server.server_port}",
            f"localhost:{self.server.server_port}",
        )

    def do_GET(self):
        if not self.local_host():
            return self.send(403, {"error": "Host lokal diperlukan."})
        if self.path == "/api/state":
            return self.send(200, self.server.hub.snapshot())
        assets = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/app.js": ("app.js", "text/javascript; charset=utf-8"),
            "/style.css": ("style.css", "text/css; charset=utf-8"),
        }
        if self.path not in assets:
            return self.send(404, {"error": "Tidak ditemukan."})
        name, mime = assets[self.path]
        data = (STATIC / name).read_bytes()
        if name == "index.html":
            data = data.replace(b"__LOCAL_TOKEN__", self.server.token.encode())
        self.send(200, data, mime)

    def do_POST(self):
        if (
            not self.local_host()
            or self.headers.get("Origin") != "http://" + self.headers["Host"]
            or not hmac.compare_digest(
                self.headers.get("X-Hub-Token", "").encode(), self.server.token.encode()
            )
        ):
            return self.send(403, {"error": "Asal atau token sesi tidak cocok."})
        if self.path not in ("/api/input", "/api/reconnect", "/api/stream", "/api/calibrate", "/api/noca"):
            return self.send(404, {"error": "Endpoint tidak dikenal."})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < size <= 4096:
                raise ValueError("Payload JSON tidak valid.")
            event = json.loads(self.rfile.read(size))
            if not isinstance(event, dict):
                raise TypeError("Event harus berupa objek.")
            if self.path == "/api/reconnect":
                state = self.server.hub.reconnect()
            elif self.path == "/api/calibrate":
                hub = self.server.hub
                state = hub.record() if event.get("personal") is True else hub.calibrate()
            elif self.path == "/api/stream":
                state = self.server.hub.tick(event)
            elif self.path == "/api/noca":
                state = self.server.hub.set_noca_controller(event.get("controller"))
            else:
                state = self.server.hub.input(event)
            self.send(200, state)
        except Conflict as error:
            self.send(409, {"error": str(error)})
        except RuntimeError as error:
            self.send(503, {"error": str(error)})
        except (KeyError, TypeError, ValueError, AttributeError):
            self.send(400, {"error": "Format event tidak valid."})

    def log_message(self, fmt, *args):
        if len(args) > 1 and str(args[1]) != "200":
            super().log_message(fmt, *args)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--db", type=Path)
    modes.add_argument(
        "--ao-lab",
        type=Path,
        metavar="AO_BINARY",
        help="Jalankan AO 0.15.9 di repo sementara dengan agent ACP tiruan.",
    )
    parser.add_argument(
        "--codex", action="store_true", help="Aktifkan delegasi Codex melalui login CLI lokal."
    )
    parser.add_argument(
        "--decoder",
        choices=("cca", "universal-brain"),
        default="cca",
        help="Backend decoder EEG (default: cca).",
    )
    parser.add_argument(
        "--ubm-model",
        default="tiny",
        help="Ukuran model atau path checkpoint untuk decoder universal-brain (default: tiny).",
    )
    parser.add_argument(
        "--ubm-channels",
        default="O1,O2",
        help="Dua nama kanal EEG 10-20 dipisahkan koma untuk universal-brain (default: O1,O2).",
    )
    parser.add_argument(
        "--ubm-device",
        choices=("auto", "cpu", "mps"),
        default="auto",
        help="Perangkat PyTorch untuk universal-brain (default: auto).",
    )
    parser.add_argument(
        "--bioamp-port",
        default="sim",
        help="Port serial BioAmp EXG Pill atau 'sim' untuk simulasi (default: sim).",
    )
    parser.add_argument(
        "--bioamp-baud",
        type=int,
        default=115200,
        help="Baud rate serial BioAmp EXG Pill (default: 115200).",
    )
    parser.add_argument(
        "--noca-bin",
        default=None,
        help="Path biner CLI NOCA (default: cari di PATH atau simulasi lokal).",
    )
    parser.add_argument(
        "--noca-target",
        default="local",
        help="Nama target perangkat untuk NOCA (default: local).",
    )
    parser.add_argument(
        "--noca-model",
        default="ollama/lfm3-omni:latest",
        help="Model untuk agent NOCA (default: ollama/lfm3-omni:latest).",
    )
    args = parser.parse_args()
    if args.codex and not args.ao_lab:
        parser.error("--codex memerlukan --ao-lab")
    channels = tuple(ch.strip() for ch in args.ubm_channels.split(",") if ch.strip())
    try:
        decoder = make_decoder(
            args.decoder,
            model=args.ubm_model,
            channels=channels,
            device=args.ubm_device,
        )
    except ValueError as error:
        parser.error(str(error))
    # Closing the terminal or kill must clean up like Ctrl+C, or the AO daemon keeps running.
    for name in (signal.SIGTERM, signal.SIGHUP):
        if signal.getsignal(name) == signal.SIG_DFL:
            signal.signal(name, signal.default_int_handler)
    try:
        decoder.prepare()
    except (RuntimeError, ValueError, OSError) as error:
        parser.error(str(error))
    context = laboratory(args.ao_lab.resolve(), codex=args.codex) if args.ao_lab else nullcontext()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server, context as lab:
        database = lab.root / "lab.sqlite3" if lab else args.db or Path(".brainhub/lab.sqlite3")
        database.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        bioamp = BioAmpBridge(port=args.bioamp_port, baud=args.bioamp_baud) if args.bioamp_port else None
        noca = NocaAdapter(binary=args.noca_bin, target=args.noca_target, model=args.noca_model)
        server.hub = Hub(database, lab=lab, decoder=decoder, bioamp=bioamp, noca=noca)
        sync = EventSync(server.hub) if lab else None
        server.token = secrets.token_urlsafe(32)
        mode = "AO + ACP tiruan" if lab else "simulasi lokal"
        if args.codex:
            mode += " + Codex CLI"
        print(
            f"b'OS · http://127.0.0.1:{server.server_port} · {mode} · {decoder.label}",
            flush=True,
        )
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if sync:
                sync.close()
            server.hub.close()


if __name__ == "__main__":
    main()
