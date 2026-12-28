import math
import os
import tempfile
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch

from brainhub.ao_lab import Lab, await_value, laboratory
from brainhub.control import Conflict, Hub, selected
from brainhub.signal import RATE, SAMPLES, decode, fixture
from brainhub.sync import EventSync


class Pilot:
    """Drive only the inputs available to a two-target user."""

    def __init__(self, hub, source="intent"):
        self.hub = hub
        self.source = source

    def event(self, label):
        state = self.hub.snapshot()
        return {
            "id": str(uuid.uuid4()),
            "source": self.source,
            "signal": label,
            "version": state["version"],
            "session": state["selected"],
        }

    def input(self, label):
        return self.hub.input(self.event(label))

    def choose(self, action):
        state = self.hub.snapshot()
        items = [m["id"] for m in state["menu"]]
        if action not in items:
            raise AssertionError(f"{action} tidak tersedia: {items}, {state['note']}")
        for _ in range((items.index(action) - state["cursor"]) % len(items)):
            self.input("neutral")
            self.input("next")
        self.input("neutral")
        state = self.input("select")
        if state.get("unresolved"):
            raise AssertionError(state["note"])
        return state

    def confirm(self, action):
        self.choose(action)
        return self.choose("confirm")

    def switch(self, sid):
        self.choose("sessions")
        self.choose(sid)


def walkthrough(test, hub):
    pilot = Pilot(hub, "samples")
    planner = hub.snapshot()["selected"]
    first = pilot.confirm("delegate")["selected"]
    pilot.switch(planner)
    second = pilot.confirm("delegate")["selected"]
    test.assertNotEqual(first, second)
    state = pilot.choose("stop")
    test.assertEqual(selected(state)["status"], "dihentikan")
    pilot.switch(first)
    builder = selected(hub.snapshot())
    test.assertEqual(builder["status"], "berjalan")
    if hub.lab:
        hub.lab.wait_turn(builder, "running")
    pilot.choose("ask")
    pending_id = selected(hub.snapshot())["request"]
    test.assertEqual(selected(hub.reconnect())["request"], pending_id)
    pilot.choose("allow")
    pilot.choose("back")
    pilot.confirm("allow")
    pilot.choose("advance")
    test.assertIn("ledger.py", pilot.choose("diff")["diff"])
    pilot.choose("back")
    pilot.confirm("review")
    pilot.choose("advance")
    pilot.switch(first)
    pilot.confirm("revise")
    pilot.choose("advance")
    if hub.lab:
        test.assertEqual(selected(hub.snapshot())["test_result"], "Tes lulus")
    test.assertNotIn("accept", [m["id"] for m in hub.snapshot()["menu"]])
    test.assertIn("test_ledger.py", pilot.choose("diff")["diff"])
    pilot.choose("back")
    pilot.confirm("review")
    pilot.choose("advance")
    pilot.switch(first)
    test.assertTrue(selected(pilot.confirm("accept"))["accepted"])


class HubTests(unittest.TestCase):
    def setUp(self):
        self.now = 100
        self.hub = Hub(":memory:", clock=lambda: self.now)
        self.addCleanup(self.hub.db.close)
        self.pilot = Pilot(self.hub)

    def test_complete_pilot(self):
        walkthrough(self, self.hub)

    def test_release_and_preview(self):
        self.pilot.input("select")
        state = self.pilot.input("select")
        self.assertEqual(len(state["sessions"]), 1)
        self.assertIsNotNone(state["pending"])
        self.pilot.choose("back")
        self.assertEqual(len(self.hub.snapshot()["sessions"]), 1)

    def test_expired_and_stale_menu(self):
        self.pilot.choose("delegate")
        event = self.pilot.event("select")
        self.now += 31
        with self.assertRaises(Conflict):
            self.hub.input(event)
        self.assertIsNone(self.hub.snapshot()["pending"])
        self.assertEqual(len(self.hub.snapshot()["sessions"]), 1)

    def test_bad_input_cancels_preview(self):
        for label in ("bad", "uncertain"):
            self.pilot.choose("delegate")
            state = self.pilot.input(label)
            self.assertFalse(state["armed"])
            self.assertIsNone(state["pending"])
            self.assertEqual(len(state["sessions"]), 1)

    def test_reconnect_invalidates_selection(self):
        self.pilot.choose("delegate")
        event = self.pilot.event("select")
        self.hub.reconnect()
        with self.assertRaises(Conflict):
            self.hub.input(event)
        self.assertIsNone(self.hub.snapshot()["pending"])

    def test_wrong_session(self):
        event = self.pilot.event("select")
        event["session"] = uuid.uuid4().hex
        with self.assertRaises(Conflict):
            self.hub.input(event)

    def test_replay_after_lost_response(self):
        self.pilot.choose("delegate")
        self.pilot.input("neutral")
        confirm = self.pilot.event("select")
        with ThreadPoolExecutor(4) as pool:
            states = list(pool.map(self.hub.input, [confirm] * 8))
        self.assertEqual(len({s["selected"] for s in states}), 1)
        self.assertEqual(len(states[-1]["sessions"]), 2)
        self.hub.reconnect()
        self.assertEqual(len(self.hub.input(confirm)["sessions"]), 2)

    def test_timeout_blocks_duplicate_worker(self):
        self.hub.lab = Mock()
        self.hub.lab.run.side_effect = TimeoutError
        self.pilot.choose("delegate")
        self.pilot.input("neutral")
        event = self.pilot.event("select")
        self.assertTrue(self.hub.input(event)["unresolved"])
        self.hub.reconnect()
        self.assertFalse(self.hub.input(event)["menu"])
        self.assertEqual(self.hub.lab.run.call_count, 1)

    def test_preview_never_contacts_daemon(self):
        self.hub.lab = Mock()
        self.pilot.choose("delegate")
        self.hub.lab.run.assert_not_called()
        self.pilot.choose("back")
        self.hub.lab.run.assert_not_called()
        self.pilot.confirm("delegate")
        self.hub.lab.run.assert_called_once()

    def test_changed_patch_cannot_be_approved(self):
        daemon = Mock()
        daemon.workspace.return_value = ("v2", ["replacement"])
        lab = Lab(daemon, "sandbox", None)
        with self.assertRaises(ValueError):
            lab.verify_patch({"worker": "builder", "workspace_version": "v1", "ao_diff": "old"})

    def test_neutral_samples_cannot_dispatch(self):
        self.pilot.source = "samples"
        for _ in range(40):
            state = self.pilot.input("neutral")
        self.assertFalse(state["history"])
        self.assertEqual(len(state["sessions"]), 1)

    def test_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data.sqlite3"
            hub = Hub(path)
            pilot = Pilot(hub)
            worker = pilot.confirm("delegate")["selected"]
            pilot.choose("ask")
            pilot.choose("deny")
            hub.db.close()
            recovered = Hub(path)
            self.addCleanup(recovered.db.close)
            self.assertEqual(recovered.snapshot()["selected"], worker)
            self.assertIsNone(recovered.snapshot()["pending"])
            self.assertFalse(recovered.snapshot()["armed"])

    def test_approval_denied(self):
        self.pilot.confirm("delegate")
        self.pilot.choose("ask")
        self.assertNotIn("request", selected(self.pilot.confirm("deny")))


class SignalTests(unittest.TestCase):
    def test_synthetic_targets(self):
        for seed in range(12):
            for label in ("next", "select", "neutral"):
                self.assertEqual(decode(fixture(label, seed))[0], label)

    def test_invalid_windows(self):
        invalid = fixture("next")
        invalid[5] = (5, math.nan, 0)
        missing = fixture("select")
        missing[8] = missing[7]
        for rows in (invalid, missing, fixture("gap"), fixture("flat"), []):
            self.assertEqual(decode(rows)[0], "bad")

    def test_close_scores(self):
        from brainhub.signal import TARGETS

        rows = [
            (
                i,
                math.sin(2 * math.pi * TARGETS["next"] * i / RATE),
                math.sin(2 * math.pi * TARGETS["select"] * i / RATE),
            )
            for i in range(SAMPLES)
        ]
        self.assertEqual(decode(rows)[0], "uncertain")


@unittest.skipUnless(os.getenv("BRAINHUB_AO"), "BRAINHUB_AO belum diatur")
class IntegrationTests(unittest.TestCase):
    def test_ao_walkthrough(self):
        with laboratory(Path(os.environ["BRAINHUB_AO"]).resolve()) as lab:
            hub = Hub(lab.root / "test.sqlite3", lab=lab)
            try:
                for _ in range(3):
                    walkthrough(self, hub)
                    Pilot(hub).switch(hub.snapshot()["sessions"][0]["id"])
            finally:
                hub.db.close()

    def test_ao_lost_delegation_response(self):
        with laboratory(Path(os.environ["BRAINHUB_AO"]).resolve()) as lab:
            hub = Hub(lab.root / "lost.sqlite3", lab=lab)
            pilot = Pilot(hub)
            created = []
            delegate = lab.ao.delegate

            def lose_response(*args):
                created.append(delegate(*args)["workerId"])
                raise TimeoutError("Penerimaan berhasil, respons hilang.")

            try:
                pilot.choose("delegate")
                pilot.input("neutral")
                event = pilot.event("select")
                with patch.object(lab.ao, "delegate", side_effect=lose_response):
                    self.assertTrue(hub.input(event)["unresolved"])
                    hub.db.close()
                    hub = Hub(lab.root / "lost.sqlite3", lab=lab)
                    result = await_value(
                        hub.reconnect, lambda s: not s.get("unresolved"), "Pemulihan delegasi"
                    )
                    self.assertEqual(selected(result)["worker"], created[0])
                    self.assertEqual(hub.input(event)["selected"], result["selected"])
                self.assertEqual(len(created), 1)
                sessions = lab.ao.request("/api/v1/sessions")["sessions"]
                self.assertIn(created[0], [session["id"] for session in sessions])
            finally:
                hub.db.close()

    def test_event_replay_and_daemon_restart(self):
        with laboratory(Path(os.environ["BRAINHUB_AO"]).resolve()) as lab:
            hub = Hub(lab.root / "replay.sqlite3", lab=lab)
            sync = EventSync(hub)
            try:
                pilot = Pilot(hub)
                target = selected(pilot.confirm("delegate"))
                await_value(hub.snapshot, lambda s: s.get("ao_cursor", 0) > 0, "Cursor awal")
                old = lab.process()
                old.terminate()
                old.wait(timeout=20)
                await_value(
                    hub.snapshot,
                    lambda s: lab.process().pid != old.pid and not s.get("offline"),
                    "Daemon pulih",
                )
                cursor = hub.snapshot()["ao_cursor"]
                lab.ao.interrupt(target["worker"], target["ao_turn"])
                result = await_value(
                    hub.snapshot,
                    lambda s: selected(s)["status"] == "dihentikan" and s["ao_cursor"] > cursor,
                    "Stop dari luar HUD",
                )
                self.assertEqual(selected(result)["worker"], target["worker"])
                self.assertFalse(result["armed"])
                hub.sync(0, reset=True)
                self.assertEqual(selected(hub.snapshot())["status"], "dihentikan")
            finally:
                sync.close()
                with hub.lock:
                    hub.db.close()


class ReplayTests(unittest.TestCase):
    def test_expired_cursor_resets_without_reusing_old_id(self):
        lab = Mock()
        hub = Hub(":memory:", lab=lab)
        calls = []

        def events(cursor, stop):
            calls.append(cursor)
            if len(calls) == 1:
                yield "reset", 0
            else:
                yield "ready", 100
                yield "event", 101
                yield "event", 100
                stop.set()

        lab.ao.events.side_effect = events
        hub.sync(42)
        sync = EventSync(hub)
        try:
            sync.thread.join(timeout=3)
            self.assertEqual(calls, [42, None])
            self.assertEqual(hub.snapshot()["ao_cursor"], 101)
        finally:
            sync.close()
            hub.db.close()
