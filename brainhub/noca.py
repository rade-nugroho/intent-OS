"""NVIDIA-Labs Open Computer Agent (NOCA) adapter for isolated target-device workflows.

Bridges confirmed EEG/BCI commands from `brainhub` to NOCA's CLI (`noca task start`,
`noca task status`, `noca task stop`) across Desktop (8000), Browser (8001), and
Terminal (8002) controllers on a linked target machine (Multipass VM, SSH host, or
`vm add local`). When the `noca` binary is not installed, runs a safe local simulation
that still exposes structured agent cursor telemetry and step timelines for the HUD.
"""

import json
import shutil
import subprocess
import threading
import time
import uuid


NOCA_CONTROLLERS = ("computer", "browser", "terminal")


class NocaAdapter:
    """Manages NOCA computer-use tasks and streams live agent cursor state to brainhub."""

    def __init__(
        self,
        binary=None,
        target="local",
        sandbox="brainhub-noca",
        mode="native",
        model="ollama/lfm3-omni:latest",
    ):
        self.binary = binary or shutil.which("noca")
        self.target = target
        self.sandbox = sandbox
        self.mode = mode
        self.model = model
        self.lock = threading.RLock()
        self.tasks = {}
        self.agent_cursor = {
            "active": False,
            "label": "Agent · NOCA",
            "controller": "computer",
            "target": self.target,
            "action": "Menunggu perintah EEG",
            "x": 0.5,
            "y": 0.5,
            "task_id": None,
            "updated": time.time(),
        }
        self._stop_flags = {}

    def info(self):
        with self.lock:
            active_tasks = [
                t for t in self.tasks.values() if t["status"] == "berjalan"
            ]
            return {
                "installed": bool(self.binary),
                "binary": self.binary,
                "mode": self.mode,
                "target": self.target,
                "sandbox": self.sandbox,
                "model": self.model,
                "controllers": {
                    "computer": "HTTPS :8000 (macOS Accessibility / UIA / AT-SPI)",
                    "browser": "HTTPS :8001 (CDP / browser-use)",
                    "terminal": "HTTPS :8002 (Persistent shell + FS)",
                },
                "active_tasks": len(active_tasks),
                "cursor": dict(self.agent_cursor),
            }

    def start_task(self, prompt, controller="computer", command_id=None):
        """Dispatch one idempotent computer-use task to NOCA (or local simulation)."""
        if controller not in NOCA_CONTROLLERS:
            raise ValueError(f"Controller NOCA tidak dikenal: {controller!r}")
        task_id = command_id or uuid.uuid4().hex
        with self.lock:
            if task_id in self.tasks:
                return dict(self.tasks[task_id])
            record = {
                "id": task_id,
                "prompt": prompt,
                "controller": controller,
                "target": self.target,
                "sandbox": self.sandbox,
                "status": "berjalan",
                "mode": "cli" if self.binary else "simulasi",
                "steps": [],
                "output": "",
                "started": time.time(),
            }
            self.tasks[task_id] = record
            stop_event = threading.Event()
            self._stop_flags[task_id] = stop_event
            self._set_cursor(
                active=True,
                controller=controller,
                action=f"Memulai tugas {controller} di {self.target}",
                x=0.32,
                y=0.38,
                task_id=task_id,
            )

        runner = self._run_cli_task if self.binary else self._run_simulated_task
        thread = threading.Thread(
            target=runner,
            args=(task_id, prompt, controller, stop_event),
            name=f"noca-{task_id[:6]}",
            daemon=True,
        )
        thread.start()
        return dict(record)

    def stop_task(self, task_id):
        with self.lock:
            flag = self._stop_flags.get(task_id)
            if flag:
                flag.set()
            record = self.tasks.get(task_id)
            if record and record["status"] == "berjalan":
                record["status"] = "dihentikan"
                record["steps"].append("Dihentikan oleh operator EEG.")
            if self.agent_cursor.get("task_id") == task_id:
                self._set_cursor(
                    active=False,
                    controller=self.agent_cursor["controller"],
                    action="Tugas dihentikan oleh pengguna",
                    x=self.agent_cursor["x"],
                    y=self.agent_cursor["y"],
                    task_id=task_id,
                )
        if self.binary:
            try:
                subprocess.run(
                    [self.binary, "task", "stop", task_id],
                    check=False,
                    capture_output=True,
                    text=True,
                    timeout=10,
                )
            except OSError:
                pass
        return self.get_task(task_id)

    def get_task(self, task_id):
        with self.lock:
            rec = self.tasks.get(task_id)
            return dict(rec) if rec else None

    def _set_cursor(self, *, active, controller, action, x, y, task_id):
        self.agent_cursor = {
            "active": active,
            "label": f"Agent · NOCA ({controller})",
            "controller": controller,
            "target": self.target,
            "action": action,
            "x": max(0.05, min(0.95, float(x))),
            "y": max(0.08, min(0.92, float(y))),
            "task_id": task_id,
            "updated": time.time(),
        }

    def _run_cli_task(self, task_id, prompt, controller, stop_event):
        cmd = [
            self.binary,
            "task",
            "start",
            "--sandbox",
            self.sandbox,
            "--prompt",
            f"[{controller}] {prompt}",
        ]
        try:
            proc = subprocess.Popen(
                cmd,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
            )
            while proc.poll() is None:
                if stop_event.is_set():
                    proc.terminate()
                    return
                time.sleep(0.25)
            out, err = proc.communicate(timeout=5)
            with self.lock:
                rec = self.tasks[task_id]
                if stop_event.is_set():
                    return
                rec["output"] = (out or err or "").strip()[:2000]
                rec["status"] = "selesai" if proc.returncode == 0 else "gagal"
                rec["steps"].append(
                    "Selesai via NOCA CLI"
                    if proc.returncode == 0
                    else f"NOCA CLI keluar kode {proc.returncode}"
                )
                self._set_cursor(
                    active=False,
                    controller=controller,
                    action=rec["steps"][-1],
                    x=0.5,
                    y=0.5,
                    task_id=task_id,
                )
        except OSError as exc:
            with self.lock:
                rec = self.tasks[task_id]
                rec["status"] = "gagal"
                rec["output"] = str(exc)
                self._set_cursor(
                    active=False,
                    controller=controller,
                    action=f"Gagal menjalankan NOCA CLI: {exc}",
                    x=0.5,
                    y=0.5,
                    task_id=task_id,
                )

    def _run_simulated_task(self, task_id, prompt, controller, stop_event):
        waypoints = [
            (0.28, 0.34, f"Menginspeksi accessibility tree ({controller})"),
            (0.54, 0.44, f"Menjalankan aksi di target {self.target}"),
            (0.68, 0.56, f"Memverifikasi hasil ({self.model})"),
        ]
        for x, y, step_msg in waypoints:
            if stop_event.is_set():
                return
            with self.lock:
                self.tasks[task_id]["steps"].append(step_msg)
                self._set_cursor(
                    active=True,
                    controller=controller,
                    action=step_msg,
                    x=x,
                    y=y,
                    task_id=task_id,
                )
            stop_event.wait(0.9)
        if stop_event.is_set():
            return
        with self.lock:
            rec = self.tasks[task_id]
            rec["status"] = "selesai"
            rec["output"] = json.dumps(
                {
                    "target": self.target,
                    "controller": controller,
                    "model": self.model,
                    "prompt": prompt,
                    "mode": "simulasi (pasang CLI `noca` untuk eksekusi mesin target penuh)",
                },
                ensure_ascii=False,
            )
            self._set_cursor(
                active=False,
                controller=controller,
                action=f"Selesai di {self.target} ({controller})",
                x=0.62,
                y=0.52,
                task_id=task_id,
            )
