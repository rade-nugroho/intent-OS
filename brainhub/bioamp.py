"""BioAmp EXG Pill (Upside Down Labs) 2-channel 250 Hz EEG serial & replay bridge.

Supports:
- Real BioAmp EXG Pill connected through Arduino/ESP32 USB serial (115200 baud, 250 Hz)
  emitting either `ch1,ch2` or `seq,ch1,ch2` CSV lines (10-bit/12-bit ADC or scaled floats).
- Pure Python stdlib POSIX serial reader (termios) with optional pyserial fallback.
- Deterministic synthetic/replay BioAmp frame generator (`port="sim"`) for bench testing.
"""

import glob
import math
import os
import random
import threading
import time
from collections import deque

from .signal import RATE, TARGETS

DEFAULT_BAUD = 115200
DEFAULT_ADC_BITS = 10


def discover_serial_ports():
    """Return candidate macOS/Linux USB serial ports for Arduino/ESP32 BioAmp boards."""
    patterns = (
        "/dev/cu.usbmodem*",
        "/dev/cu.usbserial*",
        "/dev/ttyACM*",
        "/dev/ttyUSB*",
    )
    ports = []
    for pattern in patterns:
        ports.extend(sorted(glob.glob(pattern)))
    return ports


def parse_bioamp_line(line, expected_seq=0, adc_bits=DEFAULT_ADC_BITS):
    """Parse one CSV serial line from BioAmp EXG Pill firmware into (seq, ch1, ch2).

    Accepts:
      - `ch1,ch2` (auto-increments sequence using expected_seq)
      - `seq,ch1,ch2` (uses firmware sequence counter for packet-loss detection)

    Raw integer ADC readings (e.g. 0..1023 for 10-bit Arduino UNO/Nano) are centered
    around mid-rail and normalized to [-4.0, 4.0] so they fit brainhub's clipping guard.
    Float values already within [-7.9, 7.9] are passed through directly.
    """
    text = line.strip()
    if not text or text.startswith("#"):
        return None
    parts = [p.strip() for p in text.split(",")]
    if len(parts) == 2:
        seq = expected_seq
        raw_ch1, raw_ch2 = parts
    elif len(parts) == 3:
        try:
            seq = int(parts[0])
        except ValueError:
            return None
        raw_ch1, raw_ch2 = parts[1], parts[2]
    else:
        return None
    try:
        v1 = float(raw_ch1)
        v2 = float(raw_ch2)
    except ValueError:
        return None
    if not (math.isfinite(v1) and math.isfinite(v2)):
        return None

    mid = (1 << adc_bits) / 2.0
    if abs(v1) > 8.0 or abs(v2) > 8.0:
        v1 = ((v1 - mid) / mid) * 4.0
        v2 = ((v2 - mid) / mid) * 4.0
    return (seq, v1, v2)


class BioAmpBridge:
    """Background 2-channel 250 Hz packet reader for BioAmp EXG Pill (serial or sim)."""

    def __init__(self, port="sim", baud=DEFAULT_BAUD, adc_bits=DEFAULT_ADC_BITS):
        self.port = port
        self.baud = baud
        self.adc_bits = adc_bits
        self.lock = threading.Lock()
        self.buffer = deque(maxlen=RATE * 4)
        self.connected = False
        self.error = None
        self.samples_read = 0
        self.dropped_lines = 0
        self._stop = threading.Event()
        self._thread = None
        self._sim_focus = "neutral"
        self._seq = 0
        self._rng = random.Random(250)

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        target = self._run_sim if self.port == "sim" else self._run_serial
        self._thread = threading.Thread(target=target, name="bioamp-exg", daemon=True)
        self._thread.start()

    def close(self):
        self._stop.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=1.5)
        self.connected = False

    def set_sim_focus(self, focus):
        if focus in ("next", "select", "neutral"):
            with self.lock:
                self._sim_focus = focus

    def drain(self):
        """Return and clear buffered (seq, ch1, ch2) samples since the last call."""
        with self.lock:
            rows = list(self.buffer)
            self.buffer.clear()
            return rows

    def status(self):
        return {
            "enabled": True,
            "board": "BioAmp EXG Pill (2-ch · 250 Hz)",
            "port": self.port,
            "baud": self.baud,
            "connected": self.connected,
            "samples": self.samples_read,
            "dropped": self.dropped_lines,
            "error": self.error,
            "available_ports": discover_serial_ports(),
        }

    def _run_sim(self):
        self.connected = True
        self.error = None
        step = 1.0 / RATE
        next_at = time.monotonic()
        while not self._stop.is_set():
            now = time.monotonic()
            if now < next_at:
                time.sleep(min(0.008, next_at - now))
                continue
            batch = []
            with self.lock:
                focus = self._sim_focus
            while now >= next_at and len(batch) < 25:
                i = self._seq
                self._seq += 1
                freq = TARGETS.get(focus, 0)
                angle = math.tau * freq * i / RATE
                # Simulate 10-bit ADC BioAmp EXG Pill reading -> parse_bioamp_line
                c1 = (math.sin(angle) if freq else 0.0) + self._rng.gauss(0, 0.35)
                c2 = (math.sin(angle + 0.8) if freq else 0.0) + self._rng.gauss(0, 0.35)
                line = f"{i},{c1:.4f},{c2:.4f}"
                parsed = parse_bioamp_line(line, expected_seq=i, adc_bits=self.adc_bits)
                if parsed is not None:
                    batch.append(parsed)
                next_at += step
            if batch:
                with self.lock:
                    self.buffer.extend(batch)
                    self.samples_read += len(batch)

    def _run_serial(self):
        try:
            import serial  # type: ignore[import-not-found]
        except ImportError:
            self._run_posix_serial()
            return
        try:
            with serial.Serial(self.port, self.baud, timeout=0.2) as ser:
                self.connected = True
                self.error = None
                while not self._stop.is_set():
                    raw = ser.readline()
                    if not raw:
                        continue
                    self._ingest_line(raw.decode("ascii", errors="ignore"))
        except OSError as exc:
            self.connected = False
            self.error = str(exc)

    def _run_posix_serial(self):
        import termios

        fd = None
        try:
            fd = os.open(self.port, os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
            attrs = termios.tcgetattr(fd)
            baud_const = getattr(termios, f"B{self.baud}", termios.B115200)
            attrs[4] = baud_const
            attrs[5] = baud_const
            attrs[3] &= ~(termios.ICANON | termios.ECHO | termios.ISIG)
            termios.tcsetattr(fd, termios.TCSANOW, attrs)
            self.connected = True
            self.error = None
            partial = b""
            while not self._stop.is_set():
                try:
                    chunk = os.read(fd, 512)
                except BlockingIOError:
                    time.sleep(0.01)
                    continue
                if not chunk:
                    time.sleep(0.01)
                    continue
                partial += chunk
                while b"\n" in partial:
                    line, partial = partial.split(b"\n", 1)
                    self._ingest_line(line.decode("ascii", errors="ignore"))
        except OSError as exc:
            self.connected = False
            self.error = str(exc)
        finally:
            if fd is not None:
                os.close(fd)

    def _ingest_line(self, text):
        parsed = parse_bioamp_line(text, expected_seq=self._seq, adc_bits=self.adc_bits)
        if parsed is None:
            self.dropped_lines += 1
            return
        self._seq = parsed[0] + 1
        with self.lock:
            self.buffer.append(parsed)
            self.samples_read += 1
