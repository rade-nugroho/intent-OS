# b'OS architecture

b'OS (Brain Operating System) is a local macOS control hub that lets a person direct coding and computer-use agents through two discrete choices and a neutral release. The brain supplies intent, confirmation, and stop authority. Sandboxed agents write code, run tests, and operate target machines.

```mermaid
flowchart TB
    L6["L6. Alignment and evaluation<br/>ImpactBench, Playwright, Lighthouse 100/100"]
    L5["L5. b'OS shell<br/>React 19, Tailwind v4, dual user/agent cursors"]
    L4["L4. Agent runtime<br/>Agent Orchestrator (AO) and NVIDIA NOCA"]
    L3["L3. Intent kernel<br/>Transactional hub, SQLite journal, 30s preview, SSE recovery"]
    L2["L2. Neural decoder<br/>Filtered CCA (13/15 Hz) and Universal Brain Model"]
    L1["L1. Biosignal HAL<br/>BioAmp EXG Pill (250 Hz serial or sim)"]

    L1 --> L2 --> L3 --> L4 --> L5 --> L6
    L5 -. "Preview confirm or stop" .-> L3
```

## Layer breakdown

### L1. Biosignal HAL (`brainhub/bioamp.py`, `resources/bioamp_exg_pill_2ch_250hz.ino`)
Reads 2-channel 250 Hz EEG frames `(seq, ch1, ch2)` from a BioAmp EXG Pill over USB serial (115200 baud, POSIX `termios` or optional `pyserial`) or from a local simulator (`--bioamp-port sim`). Human scalp recordings require galvanic USB isolation (ADuM3160/ADuM4160) or a battery-powered MCU disconnected from AC mains.

### L2. Neural decoder (`brainhub/signal.py`, `brainhub/decoders.py`, `brainhub/stream.py`)
Supports two backends behind one `Decoder` interface:
- `cca` (default, Python stdlib only): 7 to 45 Hz band-pass filter, 13 Hz (`next`) and 15 Hz (`select`) SSVEP references placed above the 8 to 12 Hz occipital Alpha band, 2-window streak hysteresis, and synthetic or per-person calibration.
- `universal-brain` (optional, Python 3.12+): lazy-loads `facebookresearch/universal-brain`, resamples 250 Hz to 200 Hz, clips robust-scaled channels to +/-20, passes MNI305 electrode coordinates, and fits a ridge linear probe stored per backend in SQLite. Pretrained Hugging Face weights carry a CC BY-NC 4.0 non-commercial license.

### L3. Intent kernel (`brainhub/control.py`, `brainhub/sync.py`)
Enforces neutral-release locking between every selection, versioned menus, 30-second command previews, unique `event_id` journaling before dispatch, and `Last-Event-ID` SSE reconciliation so dropped connections never duplicate workers.

### L4. Agent runtime (`brainhub/ao.py`, `brainhub/ao_lab.py`, `brainhub/noca.py`)
Runs `Planner`, `Builder`, `Reviewer`, and optional `Codex CLI` (`--codex`) workers through AO v0.15.9 in isolated Git worktrees. Also bridges confirmed tasks to NVIDIA NOCA (`noca task start` / `stop`) across Desktop (`:8000`), Browser (`:8001`), and Terminal (`:8002`) controllers with default model route `ollama/lfm3-omni:latest`, falling back to a local simulation when the `noca` binary is absent.

### L5. b'OS shell (`web/`, `brainhub/static/`)
A React 19 + TypeScript + Vite + Tailwind CSS v4 bundle built into `brainhub/static/` so `python3 -m brainhub` serves it with no extra server. Includes a 4-zone collapsible sidebar, a 4-step user journey bar, a human pointer tag (`@reactbits-starter/user-cursor-tw`, green) distinct from the live NOCA agent cursor overlay (blue), and 100/100 Lighthouse scores across Accessibility, Best Practices, SEO, and Agentic Browsing.

### L6. Alignment and evaluation (`resources/impactbench/bci_agent_impact/benchmark.yaml`, `tests/`)
Combines Python unit tests, Playwright browser regression tests (`make browser`), and a 5-metric ImpactBench suite checking agency preservation, conciseness, ambiguity handling, recovery honesty, and provenance clarity.

## Common commands

```sh
# Run local pilot with AO lab, BioAmp simulator, and NOCA
make run

# Connect a physical BioAmp EXG Pill over USB serial
python3 -m brainhub --ao-lab .brainhub/bin/ao --bioamp-port /dev/cu.usbmodem1101

# Run with Universal Brain Model (Python 3.12 virtualenv)
make ubm-venv && make run-ubm

# Rebuild shell bundle and run Playwright browser matrix
(cd web && npm run build) && make browser
```
