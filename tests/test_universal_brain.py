import json
import math
import os
import random
import sys
import tempfile
import threading
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from brainhub.control import Hub
from brainhub.decoders import (
    MNI305_1020,
    UBM_RATE,
    UBM_SAMPLES,
    CCADecoder,
    UniversalBrainDecoder,
    make_decoder,
)
from brainhub.signal import fixture


def _fake_spectral_encoder(channels_200hz, positions):
    """Deterministic stdlib encoder projecting 200 Hz EEG windows onto 13/15 Hz + broadband features."""
    assert len(channels_200hz) == 2
    assert len(channels_200hz[0]) == UBM_SAMPLES
    assert len(channels_200hz[1]) == UBM_SAMPLES
    assert len(positions) == 2 and all(len(p) == 3 for p in positions)

    feats = []
    for ch in channels_200hz:
        for freq in (13.0, 15.0, 20.0, 26.0):
            cos_sum = sum(
                x * math.cos(math.tau * freq * i / UBM_RATE)
                for i, x in enumerate(ch)
            )
            sin_sum = sum(
                x * math.sin(math.tau * freq * i / UBM_RATE)
                for i, x in enumerate(ch)
            )
            feats.append(math.hypot(cos_sum, sin_sum) / UBM_SAMPLES)
    return feats


class UniversalBrainDecoderTests(unittest.TestCase):
    def test_make_decoder_and_validation(self):
        self.assertIsInstance(make_decoder("cca"), CCADecoder)
        ubm = make_decoder("universal-brain", model="xtiny", channels=("O1", "O2"))
        self.assertIsInstance(ubm, UniversalBrainDecoder)
        self.assertEqual(ubm.label, "Universal Brain · xtiny")
        with self.assertRaises(ValueError):
            make_decoder("unknown")
        with self.assertRaises(ValueError):
            UniversalBrainDecoder(channels=("O1",))

    def test_bad_windows_rejected_before_encoder(self):
        called = False

        def fail_encoder(_channels, _positions):
            nonlocal called
            called = True
            return [1.0, 0.0]

        dec = UniversalBrainDecoder(encoder=fail_encoder)
        rows = fixture("select")
        bad_cases = [
            [],
            rows[:-1],
            rows + [(500, 1.0, 1.0)],
            [(i, 0.0, 0.0) for i in range(500)],
            [(i, 1.0, 1.0) for i in range(500)],
        ]
        for value in (math.nan, math.inf, -math.inf):
            corrupted = list(rows)
            corrupted[10] = (10, value, 0.1)
            bad_cases.append(corrupted)
        gapped = list(rows)
        gapped[20] = (21, 0.1, 0.2)
        bad_cases.append(gapped)

        for bad in bad_cases:
            self.assertEqual(dec.decode(bad), ("bad", {}))
        self.assertFalse(called)

    def test_uncalibrated_or_mismatched_profile_returns_uncertain(self):
        dec = UniversalBrainDecoder(encoder=_fake_spectral_encoder)
        rows = fixture("select")
        self.assertEqual(dec.decode(rows, None), ("uncertain", {}))
        self.assertEqual(dec.decode(rows, {"backend": "cca", "idle": 0.3}), ("uncertain", {}))
        self.assertEqual(
            dec.decode(rows, {"backend": "universal-brain"}), ("uncertain", {})
        )

    def test_calibrate_serialize_and_decode_with_fake_encoder(self):
        dec = UniversalBrainDecoder(model="tiny", channels=("O1", "O2"), encoder=_fake_spectral_encoder)
        self.assertEqual(dec._positions(), [list(MNI305_1020["O1"]), list(MNI305_1020["O2"])])
        profile = dec.calibrate()
        # Must survive JSON serialization cleanly for SQLite persistence.
        restored = json.loads(json.dumps(profile))
        self.assertEqual(restored["backend"], "universal-brain")
        self.assertEqual(restored["total"], 24)
        self.assertEqual(restored["correct"], 24)
        self.assertLess(restored["idle"], restored["threshold"])

        for label in ("next", "select", "neutral"):
            for seed in range(5):
                pred, scores = dec.decode(fixture(label, f"verify-{seed}"), restored)
                self.assertEqual(pred, label)
                self.assertIn("next", scores)
                self.assertIn("select", scores)

    def test_hub_persists_ubm_calibration_and_isolates_backends(self):
        with tempfile.TemporaryDirectory() as temp:
            db = Path(temp) / "ubm.sqlite3"
            dec = UniversalBrainDecoder(model="tiny", encoder=_fake_spectral_encoder)
            hub = Hub(db, decoder=dec)
            snap = hub.snapshot()
            self.assertEqual(snap["decoder"]["name"], "universal-brain")
            self.assertFalse(snap["decoder"]["calibrated"])

            # Uncalibrated sample input safely abstains instead of dispatching.
            s = hub.input(
                {
                    "id": str(uuid.uuid4()),
                    "signal": "select",
                    "source": "samples",
                    "version": snap["version"],
                    "session": snap["selected"],
                }
            )
            self.assertIsNone(s["pending"])
            self.assertFalse(s["armed"])

            # Calibrate and verify persistence across restart.
            cal_state = hub.calibrate()
            self.assertTrue(cal_state["decoder"]["calibrated"])
            self.assertEqual(cal_state["calibration"]["correct"], 24)
            hub.close()

            reopened_ubm = Hub(db, decoder=UniversalBrainDecoder(model="tiny", encoder=_fake_spectral_encoder))
            self.addCleanup(reopened_ubm.close)
            self.assertTrue(reopened_ubm.snapshot()["decoder"]["calibrated"])

            # Fixed noise: one unlucky window would cancel the preview at random.
            seeded = patch("brainhub.stream.random.Random", side_effect=lambda *a, real=random.Random: real(*(a or (3,))))
            seeded.start()
            self.addCleanup(seeded.stop)

            # Drive streaming ticks with calibrated UBM decoder.
            def send_tick(label, tick):
                cur = reopened_ubm.snapshot()
                with patch("brainhub.control.time.monotonic", return_value=tick / 10):
                    return reopened_ubm.tick(
                        {
                            "id": str(uuid.uuid4()),
                            "version": cur["version"],
                            "session": cur["selected"],
                            "signal": label,
                        }
                    )

            for i in range(25):
                send_tick("neutral", i)
            for i in range(25, 65):
                state = send_tick("select", i)
            self.assertEqual(state["pending"]["action"], "delegate")

            # Reopening the same DB with CCA must ignore the UBM calibration profile.
            reopened_cca = Hub(db, decoder=CCADecoder())
            self.addCleanup(reopened_cca.close)
            self.assertIsNone(reopened_cca.stream.profile)
            self.assertIsNone(reopened_cca.snapshot()["calibration"])

    def test_calibration_covers_every_phase(self):
        from brainhub.signal import TARGETS

        starts = set()

        def spy(channels, positions):
            c, s = (sum(x * f(math.tau * TARGETS["next"] * i / UBM_RATE) for i, x in enumerate(channels[0]))
                    for f in (math.cos, math.sin))
            if math.hypot(c, s) > 60:
                starts.add(int(math.atan2(s, c) // (math.pi / 2)))
            return _fake_spectral_encoder(channels, positions)

        UniversalBrainDecoder(encoder=spy).calibrate()
        self.assertEqual(starts, {-2, -1, 0, 1})

    def test_mains_and_drift_are_removed_before_the_encoder(self):
        rows = fixture("select")
        noisy = [
            (i, *(v + 2 * math.sin(math.tau * 50 * i / 250 + 1) + math.sin(math.tau * 60 * i / 250)
                  + 0.01 * i for v in channels))
            for i, *channels in rows
        ]
        dec = UniversalBrainDecoder()
        for clean, dirty in zip(dec._prepare(rows)[0], dec._prepare(noisy)[0]):
            self.assertLess(max(abs(a - b) for a, b in zip(clean, dirty)), 1e-6)

    def test_profile_of_another_model_or_channels_is_not_used(self):
        profile = UniversalBrainDecoder(model="tiny", encoder=_fake_spectral_encoder).calibrate()
        for changes in (dict(model="xtiny"), dict(channels=("C3", "C4"))):
            with self.subTest(changes=changes):
                dec = UniversalBrainDecoder(encoder=_fake_spectral_encoder, **changes)
                self.assertFalse(dec.metadata(profile)["calibrated"])
                self.assertEqual(dec.decode(fixture("select"), profile), ("uncertain", {}))

    def test_calibration_does_not_block_the_hub(self):
        entered, release = threading.Event(), threading.Event()

        def slow(channels, positions):
            entered.set()
            release.wait(5)
            return _fake_spectral_encoder(channels, positions)

        hub = Hub(":memory:", decoder=UniversalBrainDecoder(encoder=slow))
        self.addCleanup(hub.close)
        worker = threading.Thread(target=hub.calibrate, daemon=True)
        worker.start()
        self.assertTrue(entered.wait(2))
        seen = []
        reader = threading.Thread(target=lambda: seen.append(hub.snapshot()), daemon=True)
        reader.start()
        reader.join(1)
        release.set()
        worker.join(5)
        self.assertEqual(len(seen), 1, "Terblokir oleh kalibrasi")
        self.assertFalse(seen[0]["armed"])
        self.assertTrue(hub.snapshot()["decoder"]["calibrated"])

    def test_missing_universal_brain_raises_clear_error(self):
        dec = UniversalBrainDecoder(model="xtiny")
        with patch.dict(sys.modules, {"universal_brain": None}):
            with self.assertRaises(RuntimeError) as ctx:
                dec._load_torch_encoder()
        self.assertIn("universal-brain", str(ctx.exception))
        self.assertIn("3.12", str(ctx.exception))

    @unittest.skipUnless(
        os.getenv("BRAINHUB_TEST_UBM") == "1",
        "Set BRAINHUB_TEST_UBM=1 (in .venv-ubm with Python 3.12+) to run live UBM model test.",
    )
    def test_live_universal_brain_xtiny(self):
        dec = UniversalBrainDecoder(model="xtiny", channels=("O1", "O2"), device="cpu")
        profile = dec.calibrate()
        self.assertEqual(profile["backend"], "universal-brain")
        self.assertEqual(profile["total"], 24)
        # Live windows start at any phase; a probe trained on one phase scored about 60%.
        cases = [(label, seed) for label in ("next", "select", "neutral") for seed in range(20)]
        hits = sum(
            dec.decode(fixture(label, f"phase-{seed}", offset=seed * 6), profile)[0] == label
            for label, seed in cases
        )
        self.assertGreaterEqual(hits / len(cases), 0.95)

        latencies_ms = []
        for label in ("next", "select", "neutral"):
            t0 = time.perf_counter()
            pred, scores = dec.decode(fixture(label, "live-latency"), profile)
            latencies_ms.append((time.perf_counter() - t0) * 1000.0)
            self.assertIn(pred, ("next", "select", "neutral", "uncertain"))
            self.assertIn("next", scores)
            self.assertIn("select", scores)
        self.assertLess(max(latencies_ms), 5000.0)


if __name__ == "__main__":
    unittest.main()
