"""Unit tests for BioAmp EXG Pill bridge, NOCA adapter, and Hub/HTTP wiring."""

import http.client
import json
import math
import threading
import time
import unittest
import uuid
from http.server import ThreadingHTTPServer
from unittest import mock

from brainhub.__main__ import Handler
from brainhub.bioamp import BioAmpBridge, parse_bioamp_line
from brainhub.control import Hub
from brainhub.noca import NocaAdapter


class ParseBioAmpLineTests(unittest.TestCase):
    def test_two_column_float_passthrough(self):
        self.assertEqual(parse_bioamp_line("0.5,-1.25", expected_seq=7), (7, 0.5, -1.25))
        self.assertEqual(parse_bioamp_line("  1.2 , -0.3 \n", expected_seq=42), (42, 1.2, -0.3))

    def test_three_column_with_seq(self):
        self.assertEqual(parse_bioamp_line("100,0.25,-0.75", expected_seq=0), (100, 0.25, -0.75))

    def test_ten_bit_adc_normalization(self):
        # 10-bit mid-rail is 512: 0 -> -4.0, 512 -> 0.0, 1024 -> +4.0
        seq, c1, c2 = parse_bioamp_line("512,1023", expected_seq=3, adc_bits=10)
        self.assertEqual(seq, 3)
        self.assertAlmostEqual(c1, 0.0, places=5)
        self.assertAlmostEqual(c2, ((1023 - 512) / 512.0) * 4.0, places=5)

        seq2, c3, c4 = parse_bioamp_line("12,0,512", expected_seq=0, adc_bits=10)
        self.assertEqual(seq2, 12)
        self.assertAlmostEqual(c3, -4.0, places=5)
        self.assertAlmostEqual(c4, 0.0, places=5)

    def test_comments_invalid_and_nan_lines_ignored(self):
        bad_lines = [
            "",
            "   ",
            "# header comment",
            "123",
            "1,2,3,4",
            "notaseq,0.1,0.2",
            "0.1,bad",
            "nan,0.1",
            "0.1,inf",
            "-inf,0.0",
        ]
        for line in bad_lines:
            with self.subTest(line=line):
                self.assertIsNone(parse_bioamp_line(line))


class BioAmpBridgeTests(unittest.TestCase):
    def test_sim_start_drain_status_close(self):
        bridge = BioAmpBridge(port="sim")
        self.addCleanup(bridge.close)
        bridge.start()
        bridge.set_sim_focus("next")

        deadline = time.monotonic() + 1.0
        rows = []
        while time.monotonic() < deadline and len(rows) < 10:
            rows.extend(bridge.drain())
            if len(rows) < 10:
                time.sleep(0.02)

        self.assertGreaterEqual(len(rows), 10)
        for idx, row in enumerate(rows):
            self.assertEqual(len(row), 3)
            seq, c1, c2 = row
            self.assertIsInstance(seq, int)
            self.assertTrue(math.isfinite(c1) and math.isfinite(c2))
            if idx > 0:
                self.assertEqual(seq, rows[idx - 1][0] + 1)

        status = bridge.status()
        self.assertTrue(status["enabled"])
        self.assertEqual(status["port"], "sim")
        self.assertTrue(status["connected"])
        self.assertGreaterEqual(status["samples"], len(rows))
        self.assertIsNone(status["error"])

        bridge.close()
        self.assertFalse(bridge.status()["connected"])


class NocaAdapterTests(unittest.TestCase):
    def test_simulated_task_idempotency_cursor_and_stop(self):
        with mock.patch("brainhub.noca.shutil.which", return_value=None):
            adapter = NocaAdapter(target="vm-test", model="ollama/lfm3-omni:latest")

        cmd_id = uuid.uuid4().hex
        first = adapter.start_task("Periksa ledger.py", controller="computer", command_id=cmd_id)
        self.assertEqual(first["id"], cmd_id)
        self.assertEqual(first["status"], "berjalan")
        self.assertEqual(first["mode"], "simulasi")
        self.assertEqual(first["controller"], "computer")

        # Idempotent duplicate command_id returns the existing task without starting a second one.
        dup = adapter.start_task("Prompt lain", controller="computer", command_id=cmd_id)
        self.assertEqual(dup["id"], cmd_id)
        self.assertEqual(dup["prompt"], "Periksa ledger.py")
        self.assertEqual(len(adapter.tasks), 1)

        # Live agent_cursor reflects the active task.
        info = adapter.info()
        self.assertFalse(info["installed"])
        self.assertEqual(info["active_tasks"], 1)
        cursor = info["cursor"]
        self.assertTrue(cursor["active"])
        self.assertEqual(cursor["controller"], "computer")
        self.assertEqual(cursor["task_id"], cmd_id)
        self.assertGreaterEqual(cursor["x"], 0.05)
        self.assertLessEqual(cursor["x"], 0.95)
        self.assertGreaterEqual(cursor["y"], 0.08)
        self.assertLessEqual(cursor["y"], 0.92)

        # Stopping the task transitions status and deactivates cursor.
        stopped = adapter.stop_task(cmd_id)
        self.assertEqual(stopped["status"], "dihentikan")
        self.assertFalse(adapter.info()["cursor"]["active"])

        with self.assertRaises(ValueError):
            adapter.start_task("Invalid", controller="unknown")


class HubBioAmpNocaTests(unittest.TestCase):
    def setUp(self):
        with mock.patch("brainhub.noca.shutil.which", return_value=None):
            self.noca = NocaAdapter()
        self.bioamp = BioAmpBridge(port="sim")
        self.hub = Hub(":memory:", bioamp=self.bioamp, noca=self.noca)
        self.addCleanup(self.hub.close)

    def _send_intent(self, state, signal):
        return self.hub.input(
            {
                "id": str(uuid.uuid4()),
                "signal": signal,
                "source": "intent",
                "session": state["selected"],
                "version": state["version"],
            }
        )

    def test_planner_noca_lifecycle_controller_and_bioamp_tick(self):
        state = self.hub.snapshot()
        menu_ids = [item["id"] for item in state["menu"]]
        self.assertIn("noca", menu_ids)
        self.assertEqual(state["noca_controller"], "computer")

        # Switch controller to browser before previewing.
        state = self.hub.set_noca_controller("browser")
        self.assertEqual(state["noca_controller"], "browser")
        noca_item = next(item for item in state["menu"] if item["id"] == "noca")
        self.assertIn("browser", noca_item["label"])

        # Move cursor to "noca" on Planner, preview, then confirm.
        noca_index = [item["id"] for item in state["menu"]].index("noca")
        while state["cursor"] != noca_index:
            state = self._send_intent(state, "next")
            state = self._send_intent(state, "neutral")

        state = self._send_intent(state, "select")
        self.assertIsNotNone(state["pending"])
        self.assertEqual(state["pending"]["action"], "noca")
        self.assertEqual(state["cursor"], 1)  # cursor defaults to "confirm"

        state = self._send_intent(state, "neutral")
        state = self._send_intent(state, "select")

        active = next(s for s in state["sessions"] if s["id"] == state["selected"])
        self.assertEqual(active["role"], "noca")
        self.assertEqual(active["title"], "NOCA 1")
        self.assertEqual(active["controller"], "browser")
        self.assertIn("noca_task", active)
        task_id = active["noca_task"]
        task = self.noca.get_task(task_id)
        self.assertIsNotNone(task)
        self.assertEqual(task["controller"], "browser")
        self.assertEqual(task["status"], "berjalan")

        # Tick with source="bioamp" drains BioAmp frames without error.
        time.sleep(0.05)
        ticked = self.hub.tick(
            {
                "id": str(uuid.uuid4()),
                "signal": "neutral",
                "source": "bioamp",
                "session": state["selected"],
                "version": state["version"],
            }
        )
        self.assertIn("stream", ticked)
        self.assertTrue(ticked["bioamp"]["connected"])

        # Stop the running NOCA task via the menu.
        state = self.hub.snapshot()
        state = self._send_intent(state, "neutral")
        stop_index = [item["id"] for item in state["menu"]].index("stop")
        while state["cursor"] != stop_index:
            state = self._send_intent(state, "next")
            state = self._send_intent(state, "neutral")
        state = self._send_intent(state, "select")

        self.assertEqual(self.noca.get_task(task_id)["status"], "dihentikan")
        stopped_session = next(s for s in state["sessions"] if s["id"] == active["id"])
        self.assertEqual(stopped_session["status"], "dihentikan")


class HttpNocaAndCspTests(unittest.TestCase):
    def setUp(self):
        with mock.patch("brainhub.noca.shutil.which", return_value=None):
            noca = NocaAdapter()
        bioamp = BioAmpBridge(port="sim")
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.hub = Hub(":memory:", bioamp=bioamp, noca=noca)
        self.server.token = "test-noca-token"
        self.thread = threading.Thread(target=self.server.serve_forever)
        self.thread.start()
        self.addCleanup(self.close)

    def close(self):
        self.server.shutdown()
        self.thread.join(3)
        self.server.server_close()
        self.server.hub.close()

    def test_noca_endpoint_and_csp_header(self):
        port = self.server.server_port
        headers = {
            "Content-Type": "application/json",
            "Origin": f"http://127.0.0.1:{port}",
            "X-Hub-Token": self.server.token,
        }
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            conn.request("POST", "/api/noca", json.dumps({"controller": "terminal"}), headers)
            resp = conn.getresponse()
            data = json.loads(resp.read())
            self.assertEqual(resp.status, 200)
            self.assertEqual(data["noca_controller"], "terminal")
            csp = resp.getheader("Content-Security-Policy")
            self.assertEqual(
                csp,
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
            )

            conn.request("POST", "/api/noca", json.dumps({"controller": "invalid"}), headers)
            bad_resp = conn.getresponse()
            bad_resp.read()
            self.assertEqual(bad_resp.status, 400)
        finally:
            conn.close()


if __name__ == "__main__":
    unittest.main()
