# b'OS: Brain Operating System
## Transactional control of coding and computer-use agents over non-invasive EEG

Version 0.2 | December 28, 2026 | Repository: `intent-OS` (`brainhub`)

## Abstract

Free-form typing from scalp EEG does not work well enough for daily engineering. Brain2Qwerty reports a 65% character error rate on scalp EEG, and FAST averages 34.7% accuracy across five imagined words. Autonomous coding and computer-use agents change what the brain needs to send. Instead of spelling characters, a person only needs to pick from a short menu, review a summary, confirm or cancel, and stop a worker.

b'OS (Brain Operating System) implements this control loop on macOS using two discrete choices (`next`, `select`) and a mandatory neutral release (`neutral`). The software separates signal acquisition, neural decoding, transactional command scheduling, isolated agent execution, dual-cursor UI, and behavioral evaluation into six layers. It ships with a zero-dependency filtered CCA decoder (13 Hz and 15 Hz, outside the 8 to 12 Hz Alpha band), an optional Universal Brain Model backend (`facebookresearch/universal-brain`), a 250 Hz BioAmp EXG Pill serial bridge, an Agent Orchestrator and NVIDIA NOCA runtime adapter, and a 5-metric ImpactBench evaluation suite. A seventh research track, the Neuron Protocol, specifies how post-quantum signatures and hash-based zero-knowledge proofs can authorize x402 stablecoin payments from neural intent without exposing PII.

## 1. Why control intent instead of characters

Scalp EEG is attenuated by the skull, drifts over hours, and picks up eye blinks and jaw muscle noise. Treating it as a keyboard produces high error rates and fast visual fatigue.

Supervising coding and desktop agents needs far less bandwidth and much stricter safety:
1. Small, versioned menus where each option maps to a concrete action.
2. A mandatory neutral release between selections so sustained gaze cannot fire twice.
3. A 30-second preview before any irreversible action runs.
4. A single-step `Stop` command that targets one running worker.
5. Clear separation between human input and autonomous agent actions on screen.

Rust and other strongly typed compiled languages fit this loop well. The human brain never dictates lifetimes or syntax. The person sets constraints (`no_std`, no `unsafe`, or choosing between two designs) and approves verified diffs. The coding agent synthesizes code, and `rustc` plus `cargo test` reject memory and type bugs inside an automated inner loop before the diff ever reaches the human.

## 2. Neurophysiological basis and signal processing

b'OS maps scalp electrodes using the International 10-20 system anchored to four physical landmarks: Nasion (`Nz`), Inion (`Iz`), and left and right preauricular points (`A1`, `A2`).

| Region | Key cortex | 10-20 sites | Signal | Role in b'OS |
| :--- | :--- | :--- | :--- | :--- |
| Occipital lobe | Primary visual cortex (V1) and V2-V5 | `O1`, `O2`, `Oz` | SSVEP (13 and 15 Hz) | Default discrete menu selector. Placing targets at 13 and 15 Hz avoids overlap with natural 8 to 12 Hz occipital Alpha waves during rest. |
| Parietal and central zone | Primary motor (precentral), somatosensory (postcentral), parietal association | `C3`, `C4`, `Cz`, `P3`, `P4`, `Pz` | Motor imagery (mu/beta) and P300 | Flicker-free control alternative (`C3`/`C4`) and P300 brief building (`Pz`) for users sensitive to visual flicker. |
| Frontal lobe | Prefrontal, premotor/SMA, Broca's area | `Fp1`, `Fp2`, `F3`, `F4`, `Fz` | ErrP (200 to 450 ms), frontal theta, EOG blinks | Fatigue and reading-state guard, error detection, and intentional blink pause. |
| Temporal lobe and references | Heschl's gyrus, Wernicke's area, mastoids | `T7`, `T8`, `A1`/`TP9`, `A2`/`TP10` | Mastoid reference, jaw EMG, experimental N400 | Electrical reference/ground (`A1`/`A2`) and optional jaw EMG emergency stop. |

Deep medial structures such as the hippocampus and amygdala are too attenuated for reliable direct readout from a 2-channel scalp board. b'OS restricts active scalp control to surface-accessible visual, motor, parietal, and frontal signals, and uses 3D MNI305 coordinates when feeding sparse channels into the Universal Brain Model.

### Filtering, referencing, and artifacts
- Re-referencing uses linked mastoids (`A1`/`A2`) for 2 to 4 channels. Common Average Reference (CAR) is avoided on 2-channel setups because it cancels shared occipital SSVEP power.
- The CCA path applies a 4th-order Butterworth band-pass filter from 7 to 45 Hz, stripping slow drift and blink energy while passing the 13/15 Hz fundamentals and 26/30 Hz second harmonics.
- The Universal Brain Model path resamples 250 Hz windows to 200 Hz, applies per-channel median/IQR scaling clipped to +/-20, and passes MNI305 coordinates.
- Any window with wrong length, non-contiguous indices, non-finite values, rail clipping, or flat channels is rejected as `bad` before decoding.
- Following lobe-decomposed XAI work (Hossain and Tawhid, PLOS ONE 2026), future multi-lobe montages can check whether a trigger originated in the occipital/motor cortex or from frontal/temporal muscle artifacts.

## 3. Six-layer software architecture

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

1. **L1. Biosignal HAL (`brainhub/bioamp.py`).** `BioAmpBridge` reads 250 Hz CSV frames (`seq,ch1,ch2`) from a BioAmp EXG Pill over USB serial or runs a deterministic simulator (`--bioamp-port sim`). Firmware for 10-bit Arduino/ESP32 boards lives in `resources/bioamp_exg_pill_2ch_250hz.ino`.
2. **L2. Neural decoder (`brainhub/signal.py`, `brainhub/decoders.py`, `brainhub/stream.py`).** `CCADecoder` runs with Python stdlib only and supports both synthetic and per-person cross-validated calibration. `UniversalBrainDecoder` lazy-loads Meta FAIR's `universal-brain` checkpoints on Python 3.12+, fits a pure-Python dual-form ridge probe, isolates calibration profiles per backend in SQLite, and abstains (`uncertain`) until calibrated.
3. **L3. Intent kernel (`brainhub/control.py`, `brainhub/sync.py`).** Every input carries `(event_id, session, menu_version)`. Stale menus return HTTP `409` and resynchronize without retrying. Pending actions are journaled to SQLite before network I/O; SSE replay (`Last-Event-ID`) reconciles lost responses without spawning duplicate workers.
4. **L4. Agent runtime (`brainhub/ao.py`, `brainhub/ao_lab.py`, `brainhub/noca.py`).** Runs `Planner`, `Builder`, `Reviewer`, and optional `Codex CLI` workers in isolated Git worktrees via AO v0.15.9. `NocaAdapter` routes confirmed device tasks to NVIDIA NOCA across Desktop (`:8000`), Browser (`:8001`), and Terminal (`:8002`) controllers using `ollama/lfm3-omni:latest` by default, with a safe local simulation when `noca` is not installed.
5. **L5. b'OS shell (`web/`, `brainhub/static/`).** React 19 + Tailwind CSS v4 single-bundle UI featuring a 4-zone collapsible sidebar, a 4-step journey bar, a green human pointer tag (`Anda · EEG`), and a blue agent cursor overlay (`Agent · NOCA`) that shows what the autonomous worker is doing.
6. **L6. Alignment and evaluation (`resources/impactbench/bci_agent_impact/benchmark.yaml`).** Draws on MIT Media Lab's Cyborg Psychology work to test agents on five human-impact metrics: `agency_preservation`, `cognitive_load_conciseness`, `ambiguity_and_sycophancy_safety`, `recovery_and_error_honesty`, and `provenance_clarity`.

## 4. Research track: Neuron Protocol over x402

Agent-to-agent stablecoin micropayments already use the HTTP `x402` flow (`402 Payment Required`). Extending `x402` to humans using scalp BCI or future implants (such as Neuralink or Stentrode) and to embodied humanoids requires post-quantum cryptography and strict PII isolation.

```mermaid
sequenceDiagram
    participant Payee as Agent or humanoid (x402)
    participant Kernel as b'OS intent kernel
    participant Human as Human (EEG or implant)
    participant Prover as Local PQ + STARK prover
    participant Relayer as Neuron / x402 verifier

    Payee->>Kernel: HTTP 402 challenge (amount, asset, stealth_pk, nonce, expiry)
    Kernel->>Human: 30s payment preview (amount, counterparty, purpose)
    Human->>Kernel: Confirmed intent (Neutral -> Select)
    Kernel->>Prover: intent_hash = SHAKE256(challenge || menu_version || enclave_nonce)
    Prover->>Prover: Generate ZK-STARK + ML-DSA or SLH-DSA signature
    Prover->>Relayer: Shielded bundle (no PII, no raw EEG)
    Relayer->>Payee: HTTP 200 receipt + shielded stablecoin settlement
```

### Cryptographic choices
- **Hashing:** SHA-3 / SHAKE256 (at least 256-bit preimage resistance for 128-bit post-quantum security against Grover search; 384/512-bit for long-term commitments) and Poseidon2 inside ZK circuits.
- **Signatures:** NIST FIPS 204 (`ML-DSA` / Dilithium) or FIPS 205 (`SLH-DSA` / SPHINCS+), replacing ECDSA and Ed25519 which Shor's algorithm breaks in quantum polynomial time.
- **Key exchange and stealth addresses:** NIST FIPS 203 (`ML-KEM` / Kyber), optionally hybrid with X25519 during migration, to block harvest-now-decrypt-later collection and address linkability.
- **Zero-knowledge proofs:** Transparent hash-based ZK-STARKs (FRI) instead of elliptic-curve pairing SNARKs. The proof attests solvency, local spend-cap compliance, and single-use `nullifier` uniqueness without revealing name, balance, wallet history, or raw neural data.

### Practical limits acknowledged
Full PQ signatures (8 to 50 KB for SLH-DSA) and STARK proofs are too heavy to generate on every sub-cent API call; high-frequency `x402` traffic needs bounded session keys or payment channels anchored under a PQ-authorized root. In addition, zero-knowledge proofs do not defend against a compromised display that shows `$1` while signing `$10,000`; real financial use requires an independent trusted display or hardware enclave, and identity keys must live in revocable hardware rather than raw brain biometrics.

## 5. Safety, security, and licensing

- **Electrical safety:** Never attach human scalp electrodes to an AC-powered host without galvanic USB isolation (ADuM3160/ADuM4160) or a battery-powered wireless MCU.
- **Local HTTP hardening:** Binds only to `127.0.0.1`, verifies `Host`, `Origin`, and constant-time `X-Hub-Token`, and sets `script-src 'self'` CSP.
- **Licensing:** `intent-OS` and `universal-brain` code are MIT-licensed. Pretrained Universal Brain Model weights on Hugging Face are CC BY-NC 4.0 (non-commercial use only).

## 6. Current verification status

Verified locally on December 28, 2026:
- **Python unit tests (`test_stream`, `test_personal`, `test_universal_brain`, `test_bioamp_noca`, `test_http`, `test_hub`):** 68 tests run, 64 passed, 4 env-gated tests skipped, 0 failed.
- **Playwright browser matrix (`make browser`):** 19/19 passed across 1350 px desktop and 390 px mobile, verifying exact 13 Hz and 15 Hz rendered stimulus frequencies at 60 Hz and 120 Hz, 27.2 ms p95 feedback latency (`intent`), 24.9 ms p95 (`samples`), concurrent 2-tab confirmation (`200` + `409`), and stale-menu resynchronization.
- **Lighthouse audit (`http://127.0.0.1:8765/`):** Accessibility 100, Best Practices 100, SEO 100, Agentic Browsing 100, 0 console errors.

**What is not proven yet:** Biological human EEG accuracy across separate days, 30-minute idle false-dispatch rates on real BioAmp EXG Pill hardware, and live physical-target NOCA runs. All current decoding scores validate software contracts on synthetic signals, not human biology.

## 7. Next milestones

1. **Biological bench test (Priority 1):** Connect a galvanically isolated BioAmp EXG Pill to `O1`/`O2` (`A1`/`A2` reference) on a real person across two separate days and measure >= 85% accuracy over >= 40 balanced trials with 0 false dispatches during 30 minutes of idle reading.
2. **Real-signal quality guards:** Add live electrode-off, 50/60 Hz mains hum, and blink/EMG artifact indicators plus local CSV recording for offline replay.
3. **Live NOCA and ImpactBench runs:** Install the `noca` CLI against an isolated VM, route NOCA tool approvals through the b'OS preview gate, and score candidate models with `bci_agent_impact`.
4. **Neuron Protocol prototype:** Implement an `x402` preview handler and PQ/STARK signing harness only after Stage 1 biological control is verified.

## References

1. Banville, H. et al. (2026). *Universal Brain Model: A unified architecture to scale with human brain activity*. Meta FAIR (`facebookresearch/universal-brain`).
2. NVIDIA Labs (2026). *NVIDIA-Labs Open Computer Agent (NOCA): Secure, Scalable Computer Use*. arXiv:2612.29645.
3. Upside Down Labs. *BioAmp EXG Pill v1.0* (`upsidedownlabs/BioAmp-EXG-Pill`).
4. Hossain, M. M., & Tawhid, M. N. A. (2026). *Exploring brain lobe-specific insights in an explainable framework for EEG-based schizophrenia detection*. PLOS ONE, 21(3), e0334389.
5. Pataranutaporn, P. et al. *Cyborg Psychology* and *ImpactBench* (`mit-cyborgpsychology/impactbench`), MIT Media Lab.
6. BrainAccess. *A Guide to EEG Electrode Placement: The 10-20 System Explained*.
7. Defossez, A. et al. (*Brain2Qwerty*, Nature Neuroscience), Jiang et al. (*FAST*), Namdari et al. (*Chisco*), and Jo et al. (noise-control EEG evaluation).
