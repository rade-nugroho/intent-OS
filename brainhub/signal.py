"""Two-channel, two-target CCA baseline for synthetic windows (no dependencies)."""

import math
import random

RATE = 250
SAMPLES = RATE * 2
TARGETS = {"next": 13, "select": 15}
# Causal Butterworth band-pass, order 4: scipy.signal.butter(4, BAND, "band", fs=RATE, output="sos")
BAND = [7, 45]
SECTIONS = (
    (0.01937756, 0.03875511, 0.01937756, -0.73503157, 0.20464751),
    (1, 2, 1, -0.7061899, 0.5824594),
    (1, -2, 1, -1.64165939, 0.68469644),
    (1, -2, 1, -1.86867776, 0.89950683),
)


def fixture(label, seed=7, offset=0):
    rng = random.Random(seed)
    rows = []
    for i in range(SAMPLES):
        t = (i + offset) / RATE
        f = TARGETS.get(label, 0)
        channels = [
            math.sin(2 * math.pi * f * t + phase) + rng.gauss(0, 0.45) if f else rng.gauss(0, 0.45)
            for phase in (0, 0.8)
        ]
        if label == "flat":
            channels = [0, 0]
        rows.append((i, *channels))
    if label == "gap":
        del rows[SAMPLES // 2]
    return rows


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def bandpass(values):
    """Remove slow drift and mains hum. Starting from the mean keeps the onset transient small."""
    mean = sum(values) / len(values)
    out = [v - mean for v in values]
    for b0, b1, b2, a1, a2 in SECTIONS:
        z1 = z2 = 0.0
        for i, x in enumerate(out):
            out[i] = y = b0 * x + z1
            z1 = b1 * x - a1 * y + z2
            z2 = b2 * x - a2 * y
    return out


def basis(columns):
    vectors = []
    for column in columns:
        mean = sum(column) / len(column)
        v = [x - mean for x in column]
        for previous in vectors:
            overlap = dot(v, previous)
            v = [x - overlap * y for x, y in zip(v, previous)]
        length = math.sqrt(dot(v, v))
        if length > 1e-8:
            vectors.append([x / length for x in v])
    return vectors


def reference(frequency):
    return basis(
        [
            [wave(2 * math.pi * frequency * h * i / RATE) for i in range(SAMPLES)]
            for h in (1, 2)
            for wave in (math.sin, math.cos)
        ]
    )


REFERENCES = {target: reference(f) for target, f in TARGETS.items()}


def correlation(channels, refs):
    # Largest singular value of Q_eeg.T @ Q_ref for two EEG channels.
    a, b = [[dot(channel, ref) for ref in refs] for channel in channels]
    aa, bb, ab = dot(a, a), dot(b, b), dot(a, b)
    return math.sqrt(max(0, (aa + bb + math.hypot(aa - bb, 2 * ab)) / 2))


def moments(channels):
    """Power of two channels as 2x2 matrices: in total, and at each target's frequencies."""
    means = [sum(c) / len(c) for c in channels]
    x, y = [[v - mean for v in c] for c, mean in zip(channels, means)]
    powers = {}
    for target, refs in REFERENCES.items():
        a, b = [[dot(channel, ref) for ref in refs] for channel in (x, y)]
        powers[target] = (dot(a, a), dot(a, b), dot(b, b))
    return (dot(x, x), dot(x, y), dot(y, y)), powers


def weighted(moment, weights):
    """Correlation with each target after mixing the two channels with fixed weights."""
    a, b = weights
    total, *powers = [
        a * a * xx + 2 * a * b * xy + b * b * yy for xx, xy, yy in (moment[0], *moment[1].values())
    ]
    return {k: math.sqrt(max(0, p / total)) for k, p in zip(moment[1], powers)}


def classify(scores, limits):
    first, second = sorted(scores, key=scores.get, reverse=True)
    if scores[first] < limits["idle"]:
        return "neutral"
    if scores[first] < limits["threshold"] or scores[first] - scores[second] < limits["margin"]:
        return "uncertain"
    return first


def decode(rows, profile=None):
    limits = profile or {"threshold": 0.65, "idle": 0.45, "margin": 0.18}
    if len(rows) != SAMPLES or any(
        len(row) != 3 or row[0] != rows[0][0] + i or any(not math.isfinite(x) for x in row)
        for i, row in enumerate(rows)
    ):
        return "bad", {}
    filtered = [bandpass(channel) for channel in list(zip(*rows))[1:]]
    channels = basis(filtered)
    if len(channels) != 2:
        return "bad", {}
    if "weights" in limits:
        scores = weighted(moments(filtered), limits["weights"])
    else:
        scores = {k: correlation(channels, refs) for k, refs in REFERENCES.items()}
    return classify(scores, limits), scores
