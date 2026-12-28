import tempfile
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from brainhub.control import Hub
from brainhub.signal import RATE, fixture
from brainhub.stream import Stream, Window, calibrate


class StreamingTests(unittest.TestCase):
    def test_calibration_and_holdout(self):
        profile = calibrate()
        self.assertLess(profile["idle"], profile["threshold"])
        self.assertEqual(profile["total"], 24)
        self.assertEqual(profile["correct"], 24)
        self.assertEqual(profile["matrix"]["neutral"], {"neutral": 8})

    def test_stream_rate_and_hold(self):
        stream = Stream()
        events = [stream.tick("select", i / 10) for i in range(51)]
        self.assertEqual([e for e in events if e], ["select"])
        self.assertAlmostEqual(stream.offset, 5 * RATE, delta=1)
        self.assertEqual(stream.tick("select", 6), "bad")
        self.assertEqual(len(stream.window.rows), 0)

    def test_invalid_packets(self):
        packet = fixture("select")[:25]
        for issue in ("loss", "time", "clip"):
            win = Window()
            win.push(packet, 0)
            second = fixture("select")[25:50]
            if issue == "loss":
                second.pop(3)
            if issue == "clip":
                second[4] = (29, 9, 1)
            result = win.push(second, 0.2 if issue == "time" else 0.1)
            self.assertEqual(result, "bad")
            self.assertFalse(win.rows)

    def test_calibration_persists_without_dispatch(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "samples.sqlite3"
            hub = Hub(path)
            state = hub.calibrate()
            hub.db.close()
            restored = Hub(path)
            self.addCleanup(restored.db.close)
            self.assertEqual(restored.stream.profile, state["calibration"])
            self.assertFalse(restored.snapshot()["history"])

    def test_stream_to_menu_and_fault(self):
        hub = Hub(":memory:")
        self.addCleanup(hub.db.close)
        hub.reconnect()

        def packet(label, tick):
            s = hub.snapshot()
            with patch("brainhub.control.time.monotonic", return_value=tick / 10):
                return hub.tick(
                    {
                        "id": str(uuid.uuid4()),
                        "version": s["version"],
                        "session": s["selected"],
                        "signal": label,
                    }
                )

        for i in range(25):
            packet("neutral", i)
        for i in range(25, 65):
            state = packet("select", i)
        self.assertEqual(state["pending"]["action"], "delegate")
        self.assertFalse(state["armed"])
        state = packet("gap", 65)
        self.assertIsNone(state["pending"])
        self.assertEqual(len(state["sessions"]), 1)

class DecoderMatrixTests(unittest.TestCase):
    def test_invalid_window_shapes_and_values(self):
        import math
        from brainhub.signal import decode
        rows=fixture('select')
        for bad in ([],rows[:-1],rows+[(500,1,1)],[(i,0,0) for i in range(500)],[(i,1,1) for i in range(500)]):
            self.assertEqual(decode(bad)[0],'bad')
        for value in (math.nan,math.inf,-math.inf):
            bad=list(rows);bad[15]=(15,value,0)
            self.assertEqual(decode(bad)[0],'bad')
        bad=list(rows);bad[15]=(15,1)
        self.assertEqual(decode(bad)[0],'bad')

    def test_independent_seed_and_channel_swap(self):
        from brainhub.signal import decode
        for label in ('next','select','neutral'):
            for seed in range(20):
                rows=fixture(label,f'dod-independent-{seed}')
                self.assertEqual(decode(rows)[0],label)
                self.assertEqual(decode([(i,b,a) for i,a,b in rows])[0],label)

class StabilityBoundaryTests(unittest.TestCase):
    def test_first_emission_is_sample_550(self):
        from brainhub.stream import Window
        rows=fixture('select');extra=[(i+500,a,b) for i,a,b in rows[:50]]
        w=Window();self.assertIsNone(w.push(rows,0));self.assertIsNone(w.push(extra[:49],2));self.assertEqual(w.push(extra[49:],549/250),'select')

    def test_hold_and_target_switch_require_neutral(self):
        hub=Hub(':memory:');self.addCleanup(hub.db.close)
        tick=0
        for label,count in [('select',110),('next',40),('neutral',30),('select',40)]:
            for _ in range(count):
                s=hub.snapshot()
                with patch('brainhub.control.time.monotonic',return_value=tick/10):
                    state=hub.tick(dict(id=str(uuid.uuid4()),version=s['version'],session=s['selected'],signal=label))
                tick+=1
            if label in ('next','neutral'):self.assertEqual(len(state['sessions']),1)
        self.assertEqual(len(state['sessions']),2)

    def test_duplicate_reverse_and_missing_packets(self):
        from brainhub.stream import Window
        rows=fixture('select')
        for packet in (rows[:25],list(reversed(rows[25:50])),rows[26:50]):
            window=Window();window.push(rows[:25],0)
            self.assertEqual(window.push(packet,.1),'bad')
            self.assertFalse(window.rows)

    def test_overlapping_training_classes_fail(self):
        with patch('brainhub.stream.fixture',side_effect=lambda label,seed:fixture('neutral',seed)):
            with self.assertRaises(ValueError):calibrate()

    def test_score_thresholds(self):
        from brainhub.signal import decode
        for a,b,expected in ((.449,.1,'neutral'),(.45,.1,'uncertain'),(.649,.1,'uncertain'),(.65,.1,'next'),(.8,.621,'uncertain'),(.8,.619,'next'),(.8,.62,'next')):
            with patch('brainhub.signal.correlation',side_effect=[a,b]):
                self.assertEqual(decode(fixture('next'))[0],expected)

    def test_bandpass_keeps_targets_and_removes_drift(self):
        import math
        from brainhub.signal import bandpass
        def gain(hz):
            wave=[math.sin(math.tau*hz*i/RATE) for i in range(2000)]
            return math.sqrt(sum(v*v for v in bandpass(wave)[1000:])/sum(v*v for v in wave[1000:]))
        for hz in (13,15,26,30):self.assertAlmostEqual(gain(hz),1,delta=.05)
        for hz,limit in ((1,.01),(3,.05),(60,.25)):self.assertLess(gain(hz),limit)

    def test_filter_recovers_target_under_slow_drift(self):
        import math
        from brainhub.signal import decode
        for label in ('next','select','neutral'):
            for seed in range(10):
                rows=[(i,a+3*math.sin(math.tau*.7*i/RATE),b+3*math.cos(math.tau*1.3*i/RATE)) for i,a,b in fixture(label,f'drift-{label}-{seed}')]
                self.assertEqual(decode(rows)[0],label)

    def test_profile_from_before_the_filter_is_ignored(self):
        from brainhub.decoders import CCADecoder
        profile=calibrate()
        self.assertTrue(CCADecoder().accepts(profile))
        del profile['band']
        self.assertFalse(CCADecoder().accepts(profile))

    def test_candidate_change_and_uncertainty_reset_streak(self):
        from brainhub.stream import Window
        window=Window();offset=0;results=[]
        decisions=[('select',{}),('next',{}),('uncertain',{}),('next',{}),('next',{})]
        with patch('brainhub.stream.decode',side_effect=decisions):
            for size in (500,50,50,50,50):
                rows=[(i,.1,.2) for i in range(offset,offset+size)]
                results.append(window.push(rows,offset/250));offset+=size
        self.assertEqual(results,[None,None,'uncertain',None,'next'])
