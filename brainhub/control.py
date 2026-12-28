"""Transactional two-target controller and deterministic agent-team fixture."""

import copy
import json
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from http.client import HTTPException

from .ao import AOError
from .decoders import CCADecoder
from .signal import decode, fixture
from .stream import Recording, Stream, calibrate, personal
from .sync import NETWORK_ERRORS, UNREAD, recover, refresh


class Conflict(ValueError):
    pass


BRIEF = "Cegah pencatatan transaksi ganda saat ID permintaan yang sama dikirim dua kali. Buktikan dengan tes regresi."
REVISION = "Tambahkan kasus ID berbeda dengan jumlah sama, lalu laporkan hasil tes."
PATCHES = [
    "diff --git a/ledger.py b/ledger.py\n@@ append(transaction) @@\n+ if transaction.id in seen_ids:\n+     return\n+ seen_ids.add(transaction.id)\n  entries.append(transaction)",
    "diff --git a/test_ledger.py b/test_ledger.py\n@@ test_distinct_ids @@\n+ ledger.append(Transaction('a', 20))\n+ ledger.append(Transaction('b', 20))\n+ assert len(ledger.entries) == 2",
]


def new_session(role, title, status, **extra):
    return dict(
        id=uuid.uuid4().hex,
        role=role,
        title=title,
        status=status,
        turn=uuid.uuid4().hex,
        revision=0,
        **extra,
    )


def initial():
    planner = new_session("planner", "Planner", "siap")
    return {
        "sessions": [planner],
        "selected": planner["id"],
        "cursor": 0,
        "pending": None,
        "armed": True,
        "version": 1,
        "note": "Pilih untuk melihat brief sebelum delegasi.",
        "patch": False,
        "history": [],
        "scores": {},
    }


def selected(state):
    return next(s for s in state["sessions"] if s["id"] == state["selected"])


def reviewed(state, session):
    return any(
        s["role"] == "reviewer"
        and s["status"] == "selesai"
        and s["source"] == session["id"]
        and s["source_revision"] == session["revision"]
        for s in state["sessions"]
    )


def options(state):
    session = selected(state)
    if state.get("unresolved") or state.get("offline"):
        return []
    if state["pending"]:
        return [("back", "Kembali"), ("confirm", "Konfirmasi")]
    if state["patch"]:
        return [("back", "Kembali ke sesi")]
    if state.get("picker"):
        return [(s["id"], s["title"]) for s in state["sessions"]] + [("back", "Kembali")]
    if session["role"] == "planner":
        actions = [("delegate", "Delegasikan brief")]
        if state.get("codex"):
            actions.append(("codex", "Delegasikan ke Codex · akun aktif"))
        if state.get("noca"):
            ctrl = state.get("noca_controller", "computer")
            actions.append(("noca", f"Jalankan di perangkat · NOCA ({ctrl})"))
    elif session["role"] == "noca":
        actions = []
        if session["status"] == "berjalan":
            actions.append(("stop", "Stop tugas NOCA"))
    elif session["role"] == "codex":
        actions = []
        if session["status"] == "berjalan":
            actions.append(("stop", "Stop turn ini"))
        if session.get("ao_diff"):
            actions.append(("diff", "Baca diff Codex"))
    elif session["status"] == "berjalan":
        actions = [("stop", "Stop turn ini"), ("advance", "Terima hasil simulasi")]
        actions.append(("ask", "Simulasikan permintaan izin"))
    elif session["status"] == "menunggu izin":
        actions = [("allow", "Izinkan sekali"), ("deny", "Tolak izin"), ("stop", "Stop turn ini")]
    elif session["status"] == UNREAD:
        actions = []
    elif session["role"] == "builder" and session["revision"]:
        actions = [("diff", "Baca diff"), ("review", "Kirim ke reviewer")]
        if session["revision"] < len(PATCHES):
            actions.append(("revise", "Minta revisi"))
        if (
            session["revision"] == len(PATCHES)
            and not session.get("accepted")
            and session.get("test_result") != "Tes gagal"
            and ("worker" not in session or session.get("test_result") == "Tes lulus")
            and reviewed(state, session)
        ):
            actions.append(("accept", "Terima hasil review"))
    else:
        actions = []
    return actions + [("sessions", "Pilih sesi")]


def history(state, message):
    state["history"] = (state["history"] + [message])[-40:]
    state["note"] = message


def apply_action(state, key, now):
    session = selected(state)
    if key == "back":
        state.update(picker=False, patch=False, pending=None)
    elif state.get("picker"):
        state.update(selected=key, picker=False)
    elif key == "sessions":
        state["picker"] = True
    elif key == "diff":
        state["patch"] = True
        state["note"] = "Diff terbuka. Beri netral sebelum kembali."
    elif key == "ask":
        session.update(status="menunggu izin", request=uuid.uuid4().hex)
        history(state, f"{session['title']} meminta izin membaca ledger.py.")
    elif key in ("codex", "delegate", "noca", "revise", "review", "allow", "deny", "accept"):
        ctrl = state.get("noca_controller", "computer")
        detail = {
            "delegate": BRIEF,
            "codex": "Gunakan kuota akun Codex untuk menulis dan menguji ledger.py di repo uji. "
            + BRIEF,
            "noca": f"Jalankan agent NOCA ({ctrl}) pada mesin target terisolasi untuk: "
            + BRIEF,
            "revise": REVISION,
            "review": f"Periksa snapshot patch r{session['revision']} dari {session['title']}.",
            "allow": "Izinkan membaca ledger.py sekali.",
            "deny": "Tolak pembacaan ledger.py dan akhiri turn simulasi.",
            "accept": f"Catat persetujuan pengguna untuk patch r{session['revision']}.",
        }[key]
        state["pending"] = {
            "action": key,
            "detail": detail,
            "target": session["id"],
            "revision": session["revision"],
            "turn": session["turn"],
            "request": session.get("request"),
            "expires": now + 30,
        }
        state["cursor"] = 1
        return
    elif key == "confirm":
        pending = state["pending"]
        if (pending["target"], pending["turn"], pending["revision"], pending["request"]) != (
            session["id"],
            session["turn"],
            session["revision"],
            session.get("request"),
        ):
            raise Conflict("Tujuan pratinjau berubah.")
        action = pending["action"]
        state["pending"] = None
        if action in ("delegate", "codex", "noca", "review"):
            role = {
                "delegate": "builder",
                "codex": "codex",
                "noca": "noca",
                "review": "reviewer",
            }[action]
            number = 1 + sum(s["role"] == role for s in state["sessions"])
            title = (
                f"NOCA {number}"
                if role == "noca"
                else f"{role.capitalize()} {number}"
            )
            worker = new_session(
                role,
                title,
                "berjalan",
                source=session["id"],
                source_revision=session["revision"],
                **({"controller": state.get("noca_controller", "computer")} if role == "noca" else {}),
            )
            state["sessions"].append(worker)
            state["selected"] = worker["id"]
            history(state, f"{worker['title']} menerima tugas dari {session['title']}.")
        elif action == "revise":
            session.update(turn=uuid.uuid4().hex, status="berjalan")
            history(state, f"{session['title']} menerima permintaan revisi.")
        elif action in ("allow", "deny"):
            session.pop("request")
            session["status"] = "berjalan" if action == "allow" else "dihentikan"
            verb = "diizinkan" if action == "allow" else "ditolak"
            history(state, f"Pembacaan ledger.py oleh {session['title']} {verb}.")
        else:
            session["accepted"] = True
            history(state, f"Patch r{session['revision']} dari {session['title']} disetujui.")
    elif key == "stop":
        session.pop("request", None)
        session["status"] = "dihentikan"
        history(state, f"Turn {session['turn'][:6]} di {session['title']} dihentikan.")
    elif key == "advance":
        session["status"] = "selesai"
        if session["role"] == "builder":
            session["revision"] += 1
            history(
                state, f"{session['title']} menghasilkan patch simulasi r{session['revision']}."
            )
        else:
            session["finding"] = (
                "Tambahkan tes untuk dua ID berbeda dengan jumlah sama."
                if session["source_revision"] == 1
                else "Kedua kasus tercakup dalam fixture."
            )
            history(
                state,
                f"{session['title']} memeriksa r{session['source_revision']}. {session['finding']}",
            )
    state["cursor"] = 0


class Hub:
    def __init__(self, filename, clock=time.time, lab=None, decoder=None, bioamp=None, noca=None):
        self.lab = lab
        self.decoder = decoder or CCADecoder()
        self.bioamp = bioamp
        self.noca = noca
        self.lock = threading.RLock()
        # One AO command at a time. It runs without the lock; its journal row is already saved.
        self.idle = threading.Condition(self.lock)
        self.inflight = False
        self.stream = Stream(decoder=self.decoder)
        self.clock = clock
        self.db = sqlite3.connect(filename, check_same_thread=False)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS hub (id INTEGER PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS inputs (
                event_id TEXT PRIMARY KEY, signal TEXT, source TEXT, session TEXT,
                menu_version INTEGER, outcome TEXT, created REAL);
        """)
        with self.db:
            first = self.db.execute("SELECT 1 FROM hub WHERE id=1").fetchone()
            state = self.read() if first else initial()
            if first:
                self.disarm(state, "Hub dimulai ulang. Beri netral untuk melanjutkan.")
            self.stream.profile = self._matching_profile(state)
            state["codex"] = getattr(lab, "codex", False) is True
            state["noca"] = self.noca is not None
            state.setdefault("noca_controller", "computer")
            self.save(state)
        if self.bioamp is not None:
            self.bioamp.start()

    def _matching_profile(self, state):
        profile = state.get("calibration")
        return profile if self.decoder.accepts(profile) else None

    def read(self):
        return json.loads(self.db.execute("SELECT data FROM hub WHERE id=1").fetchone()[0])

    def save(self, state):
        self.db.execute("INSERT OR REPLACE INTO hub VALUES(1,?)", (json.dumps(state),))

    @staticmethod
    def disarm(state, message):
        state.update(pending=None, armed=False, cursor=0, scores={}, note=message)
        state["version"] += 1

    def reset_stream(self, state):
        self.stream = Stream(decoder=self.decoder)
        self.stream.profile = self._matching_profile(state)

    def fresh(self):
        state = self.read()
        if state["pending"] and not self.inflight and self.clock() >= state["pending"]["expires"]:
            self.disarm(state, "Pratinjau kedaluwarsa. Pilih ulang.")
            self.save(state)
        return state

    def view(self, state):
        if self.noca is not None:
            for item in state["sessions"]:
                task_id = item.get("noca_task")
                if task_id:
                    task = self.noca.get_task(task_id)
                    if task:
                        item["status"] = task["status"]
                        if task["steps"]:
                            item["finding"] = " → ".join(task["steps"][-3:])
        session = selected(state)
        patch = ""
        if state["patch"]:
            patch = session.get("ao_diff") or "\n".join(PATCHES[: session["revision"]])
        public = {k: v for k, v in state.items() if k != "outbox"}
        # Only the open diff is shown; every session's copy would travel on each 100 ms tick.
        public["sessions"] = [
            {k: v for k, v in s.items() if k != "ao_diff"} for s in state["sessions"]
        ]
        bioamp_info = (
            self.bioamp.status()
            if self.bioamp is not None
            else {"enabled": False, "board": "BioAmp EXG Pill", "connected": False}
        )
        return dict(
            public,
            calibration=self._matching_profile(state),
            decoder=self.decoder.metadata(self.stream.profile),
            bioamp=bioamp_info,
            noca=self.noca.info() if self.noca is not None else None,
            menu=[{"id": k, "label": v} for k, v in options(state)],
            diff=patch,
            brief=BRIEF,
            ao_lab=self.lab is not None,
            inflight=self.inflight,
        )

    def set_noca_controller(self, controller):
        if controller not in ("computer", "browser", "terminal"):
            raise ValueError("Controller NOCA tidak dikenal.")
        with self.lock, self.db:
            state = self.fresh()
            state["noca_controller"] = controller
            state["version"] += 1
            self.save(state)
            return self.view(state)

    def snapshot(self):
        with self.lock, self.db:
            return self.view(self.fresh())

    def close(self):
        if self.bioamp is not None:
            self.bioamp.close()
        with self.idle:
            self.idle.wait_for(lambda: not self.inflight)
            self.db.close()

    def verify(self, state, full):
        """Read AO for one state copy. Returns (verified, state, recovered action)."""
        command, action = state.get("unresolved"), None
        if command:
            if not state.get("outbox"):
                return False, state, None
            action, target = state["outbox"]
            if not recover(self.lab, state, action, target, command):
                return False, state, None
            state = target
        refresh(self.lab, state, full or bool(command))
        return True, state, action

    @contextmanager
    def observed(self, full=True):
        """Yield (state, verified, changed, recovered, error) under the lock.

        AO is read without the lock. The result is discarded and read again if a
        command changed the sessions meanwhile, so an old snapshot never wins.
        """

        def basis(state):
            return state if state.get("unresolved") else state["sessions"]

        while True:
            with self.lock:
                self.idle.wait_for(lambda: not self.inflight)
                base = self.read()
            verified, action, error = False, None, None
            try:
                verified, result, action = self.verify(
                    copy.deepcopy(base), full or base.get("offline")
                )
            except NETWORK_ERRORS as failure:
                error = failure
            with self.lock, self.db:
                state = self.read()
                if self.inflight or basis(state) != basis(base):
                    continue
                changed = verified and result["sessions"] != state["sessions"]
                if action:
                    result["version"] = state["version"]
                    if "ao_cursor" in state:
                        result["ao_cursor"] = state["ao_cursor"]
                    state = result
                    self.db.execute(
                        "UPDATE inputs SET outcome=? WHERE event_id=?",
                        ("recovered:" + action, base["unresolved"]),
                    )
                    history(state, "Perintah ditemukan di AO tanpa pengiriman ulang.")
                elif verified:
                    state["sessions"] = result["sessions"]
                yield state, verified, changed, action, error
                return

    def sync(self, cursor, reset=False):
        with self.observed(full=reset) as (state, verified, changed, recovered, error):
            if error:
                raise error
            if not verified:
                return
            if changed or recovered or state.get("offline") or reset:
                self.reset_stream(state)
                self.disarm(state, "Status AO diperbarui. Beri netral untuk melanjutkan.")
                state["patch"] = False
            state["offline"] = False
            state["ao_cursor"] = cursor
            self.save(state)

    def disconnected(self):
        with self.lock, self.db:
            self.idle.wait_for(lambda: not self.inflight)
            state = self.read()
            if not state.get("offline"):
                self.disarm(state, "Koneksi AO terputus. Menyambungkan ulang…")
                state["offline"] = True
                self.save(state)

    def reconnect(self):
        message = "Kontrol tersambung. Beri netral untuk mengaktifkan pilihan."
        with self.lock, self.db:
            state = self.read()
            self.reset_stream(state)
            if self.inflight:
                # The command already disarmed the controls and consumed the preview.
                return self.view(state)
            # Cancel the preview before any slow AO read.
            self.disarm(state, message)
            self.save(state)
            if not self.lab:
                return self.view(state)
        with self.observed() as (state, verified, _, recovered, error):
            self.reset_stream(state)
            self.disarm(state, state["note"] if recovered else message)
            if verified:
                state["offline"] = False
            elif error:
                state["offline"] = True
                history(state, "Status sesi AO belum dapat diverifikasi.")
            self.save(state)
            return self.view(state)

    def record(self):
        """Start one person's calibration. Any reset of the stream cancels it."""
        if self.decoder.name != "cca":
            raise ValueError("Kalibrasi per orang hanya tersedia untuk decoder CCA.")
        with self.lock, self.db:
            self.idle.wait_for(lambda: not self.inflight)
            state = self.read()
            self.disarm(state, "Kalibrasi per orang dimulai.")
            self.reset_stream(state)
            self.stream.recording = Recording()
            self.save(state)
            return dict(self.view(state), stream=self.stream.status())

    def calibrate(self, trials=None):
        """Fit a profile on synthetic windows, or on one person's recorded trials."""
        kind = "per orang" if trials else "sintetis"
        profile = failure = None
        with self.lock, self.db:
            self.idle.wait_for(lambda: not self.inflight)
            state = self.read()
            self.disarm(state, f"Kalibrasi {kind} berjalan…")
            self.reset_stream(state)
            self.save(state)
        # A model encodes 144 windows here; the hub stays readable meanwhile.
        try:
            if trials:
                profile = personal(trials)
            elif self.decoder.name == "cca":
                profile = calibrate()
                profile["backend"] = "cca"
            else:
                profile = self.decoder.calibrate()
        except (ValueError, RuntimeError) as error:
            failure = error
        with self.lock, self.db:
            self.idle.wait_for(lambda: not self.inflight)
            state = self.read()
            if failure is None:
                state["calibration"] = profile
                message = f"Kalibrasi {kind} selesai. Beri netral untuk melanjutkan."
            else:
                reason = f"{failure} " if trials else ""
                message = f"Kalibrasi gagal. {reason}Profil sebelumnya dipertahankan. Beri netral sebelum memilih."
            self.disarm(state, message)
            self.reset_stream(state)
            self.save(state)
            result = self.view(state)
        if failure is not None and not trials:
            raise failure
        return result

    def tick(self, event):
        with self.lock, self.db:
            state = self.fresh()
            if (event["version"], event["session"]) != (state["version"], state["selected"]):
                self.reset_stream(state)
                return self.view(state)
            recording, signal = self.stream.recording, event["signal"]
            if recording and signal != "gap":
                signal = recording.cue  # The simulated person looks where the cue says.
            if event.get("source") == "bioamp" and self.bioamp is not None:
                if self.bioamp.port == "sim":
                    self.bioamp.set_sim_focus(signal)
                rows = self.bioamp.drain()
                label = (
                    self.stream.window.push(rows, rows[0][0] / 250.0, self.stream.profile)
                    if rows
                    else None
                )
            else:
                label = self.stream.tick(signal, time.monotonic())
            command = None
            if recording and recording.done:
                self.stream.recording = None
            if label is None or recording:
                result = self.view(state)
            else:
                result, command = self.decide(event, label, "stream", self.stream.window.scores)
        if command:
            result = self.dispatch(*command)
        elif recording and recording.done:
            result = self.calibrate(recording.trials)
        with self.lock:
            result["stream"] = self.stream.status()
        return result

    def input(self, event):
        event_id = str(uuid.UUID(event["id"]))
        label, source = event["signal"], event["source"]
        if source not in ("intent", "samples") or label not in (
            "next",
            "select",
            "neutral",
            "bad",
            "uncertain",
            "gap",
            "flat",
        ):
            raise ValueError("Input tidak dikenal.")
        if source == "samples" and label not in ("next", "select", "neutral", "gap", "flat"):
            raise ValueError("Fixture sampel tidak tersedia.")
        scores = {}
        if source == "samples":
            sample_rows = fixture(label, uuid.UUID(event_id).int)
            if self.decoder.name == "cca":
                label, scores = decode(sample_rows)
            else:
                label, scores = self.decoder.decode(sample_rows, self.stream.profile)
        return self.consume(event, label, source, scores)

    def consume(self, event, label, source, scores):
        result, command = self.decide(event, label, source, scores)
        return self.dispatch(*command) if command else result

    def decide(self, event, label, source, scores):
        """Apply one input. Returns (view, None), or (None, command) to send to AO."""
        event_id = str(uuid.UUID(event["id"]))
        with self.lock, self.db:
            state = self.fresh()
            if state.get("unresolved") or state.get("offline"):
                return self.view(state), None
            if self.db.execute("SELECT 1 FROM inputs WHERE event_id=?", (event_id,)).fetchone():
                return self.view(state), None
            if (event["version"], event["session"]) != (state["version"], state["selected"]):
                raise Conflict("Menu berubah. Muat keadaan terbaru lalu pilih ulang.")
            if source != "stream":
                self.reset_stream(state)
            state["scores"] = scores
            outcome = "hold"
            if label == "neutral":
                state.update(armed=True, note="Netral terdeteksi. Pilihan berikutnya siap.")
                outcome = "neutral"
            elif label not in ("select", "next"):
                self.disarm(state, "Input ditolak. Beri netral sebelum memilih lagi.")
                outcome = "abstain"
            elif state["armed"]:
                state["armed"] = False
                menu = options(state)
                if label == "next":
                    state["cursor"] = (state["cursor"] + 1) % len(menu)
                    outcome = "next"
                else:
                    outcome = menu[state["cursor"]][0]
                    action = state["pending"]["action"] if outcome == "confirm" else outcome
                    apply_action(state, outcome, self.clock())
                    if self.noca is not None and outcome == "confirm" and action == "noca":
                        noca_session = selected(state)
                        ctrl = noca_session.get("controller", state.get("noca_controller", "computer"))
                        task = self.noca.start_task(BRIEF, controller=ctrl, command_id=event_id)
                        noca_session["noca_task"] = task["id"]
                    elif self.noca is not None and outcome == "stop":
                        cur_session = selected(state)
                        if cur_session.get("noca_task"):
                            self.noca.stop_task(cur_session["noca_task"])
                    elif self.lab and outcome in ("confirm", "advance", "stop", "ask", "diff"):
                        return None, self.journal(
                            state, event_id, {**event, "source": source}, action, label
                        )
                if outcome not in ("confirm", "stop", "advance", "ask", "diff"):
                    state["note"] = "Pilihan diterima. Beri netral sebelum input berikutnya."
            else:
                state["note"] = "Pilihan ditahan. Beri netral dahulu."
            state["version"] += 1
            self.db.execute(
                "INSERT INTO inputs VALUES(?,?,?,?,?,?,?)",
                (
                    event_id,
                    label,
                    source,
                    event["session"],
                    event["version"],
                    outcome,
                    self.clock(),
                ),
            )
            self.save(state)
            return self.view(state), None

    def journal(self, state, event_id, event, action, label):
        # Persist the command and freeze its original target before network I/O.
        before = self.read()
        self.db.execute(
            "INSERT INTO inputs VALUES(?,?,?,?,?,?,?)",
            (
                event_id,
                label,
                event["source"],
                event["session"],
                event["version"],
                "pending:" + action,
                self.clock(),
            ),
        )
        before["unresolved"] = event_id
        before["outbox"] = [action, json.loads(json.dumps(state))]
        self.save(before)
        self.db.commit()
        self.inflight = True
        return state, before, event_id, action

    def dispatch(self, state, before, event_id, action):
        try:
            return self.send(state, before, event_id, action)
        finally:
            with self.idle:
                self.inflight = False
                self.idle.notify_all()

    def send(self, state, before, event_id, action):
        try:
            self.lab.run(action, before, state, event_id)
        except (AOError, HTTPException, OSError, KeyError, ValueError) as error:
            state = before
            self.disarm(state, "Hasil AO belum diketahui. Pengiriman dibekukan.")
            history(state, f"{action} · hasil belum diketahui ({type(error).__name__}).")
            if isinstance(error, ValueError):
                history(state, str(error)[:300])
            outcome = "unknown:" + action
        else:
            outcome = "verified:" + action
            state["version"] += 1
        with self.lock, self.db:
            self.db.execute("UPDATE inputs SET outcome=? WHERE event_id=?", (outcome, event_id))
            self.save(state)
            return dict(self.view(state), inflight=False)
