"""Pluggable EEG decoder backends (zero-dependency CCA default + optional Universal Brain Model)."""

import math
import random
import statistics
import threading
import time

from .signal import BAND, RATE, SAMPLES, basis, decode as cca_decode, dot, fixture

UBM_RATE = 200
UBM_SAMPLES = UBM_RATE * 2
UBM_MODELS = ("xtiny", "tiny", "small", "base")
# Both targets repeat together after 125 samples, so offsets below that cover every phase.
PHASES = RATE // 2
# Slow drift and 50/60 Hz mains, fitted and removed per window. A 2 s window is too short
# for the recording-level 0.1 Hz high-pass and notch filters used in pretraining.
NUISANCE = basis(
    [[i for i in range(SAMPLES)], [i * i for i in range(SAMPLES)]]
    + [
        [wave(math.tau * hz * i / RATE) for i in range(SAMPLES)]
        for hz in (50, 60)
        for wave in (math.sin, math.cos)
    ]
)

# Approximate MNI305 coordinates (meters) for common 10-20 EEG channels.
MNI305_1020 = {
    "Fp1": (-0.0294, 0.0839, -0.0069),
    "Fp2": (0.0299, 0.0849, -0.0071),
    "F3": (-0.0502, 0.0531, 0.0422),
    "F4": (0.0518, 0.0543, 0.0408),
    "Fz": (0.0003, 0.0585, 0.0665),
    "C3": (-0.0653, -0.0116, 0.0644),
    "C4": (0.0672, -0.0112, 0.0645),
    "Cz": (0.0004, -0.0091, 0.1002),
    "P3": (-0.0530, -0.0788, 0.0556),
    "P4": (0.0556, -0.0785, 0.0566),
    "Pz": (0.0003, -0.0811, 0.0824),
    "O1": (-0.0294, -0.1140, 0.0086),
    "O2": (0.0298, -0.1140, 0.0086),
    "Oz": (0.0001, -0.1170, 0.0148),
}


def valid_window(rows):
    """Validate 2-channel window shape, sample contiguity, finiteness, and non-flat signal."""
    if len(rows) != SAMPLES or any(
        len(row) != 3
        or row[0] != rows[0][0] + i
        or any(not math.isfinite(x) for x in row)
        for i, row in enumerate(rows)
    ):
        return False
    return len(basis(list(zip(*rows))[1:])) == 2


def _clean(values):
    for ref in NUISANCE:
        overlap = dot(values, ref)
        values = [v - overlap * r for v, r in zip(values, ref)]
    return values


def _any_phase(label, name):
    """A synthetic window that starts anywhere in the cycle, as live windows do."""
    return fixture(label, name, offset=random.Random(name).randrange(PHASES))


def _resample_channel(values, target_len=UBM_SAMPLES):
    """Linearly resample a 1D channel from RATE (250 Hz) to UBM_RATE (200 Hz)."""
    n = len(values)
    if n == target_len:
        return list(values)
    step = n / target_len
    out = []
    for k in range(target_len):
        pos = k * step
        idx = int(pos)
        if idx >= n - 1:
            out.append(float(values[-1]))
        else:
            frac = pos - idx
            out.append(values[idx] * (1.0 - frac) + values[idx + 1] * frac)
    return out


def _robust_scale(values, clip=20.0):
    """Per-channel median/IQR scaling clipped to [-clip, clip], matching UBM EEG preprocessing."""
    ordered = sorted(values)
    n = len(ordered)
    med = statistics.median(ordered)
    q25 = ordered[n // 4]
    q75 = ordered[(3 * n) // 4]
    scale = q75 - q25
    if scale < 1e-8:
        mean = sum(values) / n
        scale = math.sqrt(sum((v - mean) ** 2 for v in values) / n)
    if scale < 1e-8:
        scale = 1.0
    return [max(-clip, min(clip, (v - med) / scale)) for v in values]


def _l2_normalize(vec):
    norm = math.sqrt(sum(v * v for v in vec))
    if norm < 1e-12:
        return [0.0 for _ in vec]
    return [v / norm for v in vec]


def _solve_linear(matrix, rhs):
    """Solve A x = B for small dense matrices (120x120) using Gaussian elimination with pivoting."""
    n = len(matrix)
    m = len(rhs[0])
    a = [list(row) for row in matrix]
    b = [list(row) for row in rhs]
    for col in range(n):
        pivot = max(range(col, n), key=lambda r: abs(a[r][col]))
        if abs(a[pivot][col]) < 1e-12:
            raise ValueError("Matriks kalibrasi singular.")
        if pivot != col:
            a[col], a[pivot] = a[pivot], a[col]
            b[col], b[pivot] = b[pivot], b[col]
        diag = a[col][col]
        for j in range(col, n):
            a[col][j] /= diag
        for j in range(m):
            b[col][j] /= diag
        for r in range(n):
            if r == col:
                continue
            factor = a[r][col]
            if factor == 0.0:
                continue
            for j in range(col, n):
                a[r][j] -= factor * a[col][j]
            for j in range(m):
                b[r][j] -= factor * b[col][j]
    return b


def _fit_ridge_probe(embeddings, labels, classes=("next", "select", "neutral"), ridge=0.03):
    """Fit a 3-class ridge linear probe in dual form (pure Python, independent of dim)."""
    n = len(embeddings)
    aug = [list(e) + [1.0] for e in embeddings]
    gram = [[0.0] * n for _ in range(n)]
    for i in range(n):
        xi = aug[i]
        for j in range(i, n):
            dot_ij = sum(a * b for a, b in zip(xi, aug[j]))
            gram[i][j] = dot_ij
            gram[j][i] = dot_ij
        gram[i][i] += ridge
    targets = [[1.0 if lbl == c else 0.0 for c in classes] for lbl in labels]
    alpha = _solve_linear(gram, targets)
    dim = len(aug[0])
    weights = [[0.0] * dim for _ in range(len(classes))]
    for c in range(len(classes)):
        for i in range(n):
            ai = alpha[i][c]
            xi = aug[i]
            for d in range(dim):
                weights[c][d] += ai * xi[d]
    return weights


def _probe_scores(embedding, weights, classes=("next", "select", "neutral"), temperature=0.25):
    aug = list(embedding) + [1.0]
    logits = [sum(w * x for w, x in zip(row, aug)) / temperature for row in weights]
    top = max(logits)
    exps = [math.exp(z - top) for z in logits]
    denom = sum(exps)
    probs = {c: e / denom for c, e in zip(classes, exps)}
    return {"next": probs["next"], "select": probs["select"]}


class CCADecoder:
    """Default zero-dependency 2-channel 13/15 Hz SSVEP CCA decoder (outside 8–12 Hz Alpha)."""

    name = "cca"
    label = "Decoder CCA"
    meta = "2 kanal · 250 Hz · 2 detik · filter 7–45 Hz"
    rate = RATE
    samples = SAMPLES

    def decode(self, rows, profile=None):
        return cca_decode(rows, profile)

    def accepts(self, profile):
        """Limits fitted without this filter do not apply to filtered scores."""
        return (
            bool(profile)
            and profile.get("backend", "cca") == self.name
            and profile.get("band") == BAND
        )

    def prepare(self):
        pass

    def calibrate(self):
        from . import stream

        profile = stream.calibrate()
        profile["backend"] = self.name
        return profile

    def metadata(self, profile=None):
        return {
            "name": self.name,
            "label": self.label,
            "meta": self.meta,
            "calibrated": self.accepts(profile),
        }


class UniversalBrainDecoder:
    """Optional EEG foundation-model decoder backed by facebookresearch/universal-brain.

    Imports `universal_brain` lazily so the default CCA path remains stdlib-only.
    An optional `encoder` callable may be injected for fast stdlib unit testing.
    """

    name = "universal-brain"
    rate = RATE
    samples = SAMPLES

    def __init__(self, model="tiny", channels=("O1", "O2"), device="auto", encoder=None):
        if len(channels) != 2:
            raise ValueError("UniversalBrainDecoder membutuhkan tepat 2 kanal EEG.")
        self.model = str(model)
        self.channels = tuple(channels)
        self.device = device
        self._encoder = encoder
        self._torch_encoder = None
        self._torch_device = None
        # Calibration runs beside live ticks; the model handles one window at a time.
        self._encoding = threading.Lock()
        self.label = f"Universal Brain · {self.model}"
        self.meta = f"2 kanal ({', '.join(self.channels)}) · 200 Hz · 2 detik"

    def accepts(self, profile):
        """Probe weights only fit the exact model and channels they were trained on."""
        return (
            bool(profile)
            and profile.get("backend") == self.name
            and profile.get("model") == self.model
            and profile.get("channels") == list(self.channels)
            and "weights" in profile
        )

    def prepare(self):
        """Load (and on first use download) the model before the hub serves requests."""
        if self._encoder is None:
            self._load_torch_encoder()

    def _positions(self):
        return [list(MNI305_1020.get(ch, (0.0, 0.0, 0.0))) for ch in self.channels]

    def _prepare(self, rows):
        if not valid_window(rows):
            return None
        ch0 = _robust_scale(_resample_channel(_clean([r[1] for r in rows])))
        ch1 = _robust_scale(_resample_channel(_clean([r[2] for r in rows])))
        return [ch0, ch1], self._positions()

    def _load_torch_encoder(self):
        if self._torch_encoder is not None:
            return self._torch_encoder, self._torch_device
        try:
            # Import universal_brain BEFORE torch/neuraltrain so skip_moe_kernels()
            # stubs torchtitan's triton MoE kernels on macOS and CPU-only PyTorch.
            import universal_brain
            import torch
        except ImportError as error:
            raise RuntimeError(
                "Paket `universal-brain` belum terpasang pada interpreter ini "
                "(membutuhkan Python >= 3.12). Jalankan `make ubm-venv` lalu "
                "`make run-ubm`, atau pasang dengan `pip install universal-brain`."
            ) from error
        if self.device == "auto":
            target = "mps" if torch.backends.mps.is_available() else "cpu"
        else:
            target = self.device
        enc = universal_brain.load_encoder(self.model, device="eeg", progress=False)
        enc = enc.eval().to(target)
        self._torch_encoder = enc
        self._torch_device = target
        return enc, target

    def _embed(self, rows):
        prepared = self._prepare(rows)
        if prepared is None:
            return None
        channels_200hz, positions = prepared
        if self._encoder is not None:
            vec = list(self._encoder(channels_200hz, positions))
            return _l2_normalize([float(v) for v in vec])
        enc, target = self._load_torch_encoder()
        import torch

        x = torch.tensor([channels_200hz], dtype=torch.float32, device=target)
        pos = torch.tensor([positions], dtype=torch.float32, device=target)
        with self._encoding, torch.no_grad():
            tokens = enc(x=x, channel_positions=pos)
            vec = tokens.mean(dim=1).squeeze(0).detach().cpu().tolist()
        return _l2_normalize([float(v) for v in vec])

    def embed_file(self, path, starts=None, duration=None):
        """Offline helper using universal_brain.load_processor for MNE-readable files."""
        import universal_brain
        import torch

        processor = universal_brain.load_processor(self.model, device="eeg")
        enc, _ = self._load_torch_encoder()
        inputs = processor(path, starts=starts, duration=duration)
        with torch.no_grad():
            tokens = enc(**inputs)
            return tokens.mean(dim=1).detach().cpu().tolist()

    def calibrate(self):
        classes = ("next", "select", "neutral")
        train_x, train_y = [], []
        for label in classes:
            for seed in range(40):
                emb = self._embed(_any_phase(label, f"train-{label}-{seed}"))
                if emb is None:
                    raise ValueError("Jendela latih tidak valid.")
                train_x.append(emb)
                train_y.append(label)
        weights = _fit_ridge_probe(train_x, train_y, classes=classes)
        idle, hits, gaps = [], [], []
        for emb, label in zip(train_x, train_y):
            scores = _probe_scores(emb, weights, classes=classes)
            if label == "neutral":
                idle.append(max(scores.values()))
            else:
                hits.append(scores[label])
                gaps.append(scores[label] - min(scores.values()))
        idle_max = max(idle)
        hit_min = min(hits)
        if hit_min <= idle_max or min(gaps) < 0.10:
            raise ValueError("Kelas kalibrasi bertumpang tindih.")
        profile = {
            "backend": self.name,
            "model": self.model,
            "channels": list(self.channels),
            "classes": list(classes),
            "weights": weights,
            "idle": idle_max + (hit_min - idle_max) * 0.30,
            "threshold": (hit_min + idle_max) / 2,
            "margin": min(gaps) / 2,
            "samples": SAMPLES,
            "rate": RATE,
            "source": "synthetic",
            "created": time.time(),
        }
        counts = {key: {} for key in classes}
        correct = 0
        for label in classes:
            for seed in range(8):
                result, _ = self.decode(_any_phase(label, f"test-{label}-{seed}"), profile)
                counts[label][result] = counts[label].get(result, 0) + 1
                correct += int(label == result)
        profile.update(correct=correct, total=24, matrix=counts)
        return profile

    def decode(self, rows, profile=None):
        if not valid_window(rows):
            return "bad", {}
        if not self.accepts(profile):
            return "uncertain", {}
        emb = self._embed(rows)
        if emb is None:
            return "bad", {}
        classes = tuple(profile.get("classes", ("next", "select", "neutral")))
        scores = _probe_scores(emb, profile["weights"], classes=classes)
        first, second = sorted(scores, key=scores.get, reverse=True)
        if scores[first] < profile["idle"]:
            return "neutral", scores
        if (
            scores[first] < profile["threshold"]
            or scores[first] - scores[second] < profile["margin"]
        ):
            return "uncertain", scores
        return first, scores

    def metadata(self, profile=None):
        return {
            "name": self.name,
            "label": self.label,
            "meta": self.meta,
            "calibrated": self.accepts(profile),
        }


def make_decoder(name="cca", **kwargs):
    if name == "cca":
        return CCADecoder()
    if name == "universal-brain":
        return UniversalBrainDecoder(**kwargs)
    raise ValueError(f"Decoder tidak dikenal: {name!r}")
