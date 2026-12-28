export interface SessionItem {
  id: string;
  role: string;
  title: string;
  status: string;
  turn: string;
  revision: number;
  source?: string;
  source_revision?: number;
  worker?: string;
  test_result?: string;
  finding?: string;
  accepted?: boolean;
}

export interface MenuItem {
  id: string;
  label: string;
}

export interface PendingPreview {
  action: string;
  detail: string;
  target: string;
  revision: number;
  turn: string;
  request?: string | null;
  expires: number;
}

export interface CalibrationProfile {
  backend?: string;
  source?: string;
  correct: number;
  total: number;
  threshold: number;
  margin: number;
  idle: number;
}

export interface DecoderMeta {
  name: string;
  label: string;
  meta: string;
  calibrated: boolean;
}

export interface StreamStatus {
  samples: number;
  fill: number;
  dropped: number;
  scores: Record<string, number>;
  candidate: string | null;
  focus: string | null;
  trace: [number, number][];
  recording?: {
    trial: number;
    total: number;
    cue: string;
  };
}

export type NocaController = "computer" | "browser" | "terminal";

export interface BioAmpStatus {
  enabled: boolean;
  board: string;
  port?: string;
  baud?: number;
  connected: boolean;
  samples?: number;
  dropped?: number;
  error?: string | null;
  available_ports?: string[];
}

export interface NocaCursor {
  active: boolean;
  label: string;
  controller: string;
  target: string;
  action: string;
  x: number;
  y: number;
  task_id: string | null;
  updated: number;
}

export interface NocaInfo {
  installed: boolean;
  binary?: string | null;
  mode: string;
  target: string;
  sandbox: string;
  model: string;
  controllers: Record<string, string>;
  active_tasks: number;
  cursor: NocaCursor;
}

export interface HubState {
  sessions: SessionItem[];
  selected: string;
  cursor: number;
  pending: PendingPreview | null;
  armed: boolean;
  version: number;
  note: string;
  patch: boolean;
  history: string[];
  scores: Record<string, number>;
  menu: MenuItem[];
  diff: string;
  brief: string;
  ao_lab: boolean;
  codex?: boolean;
  inflight: boolean;
  offline?: boolean;
  unresolved?: string | null;
  ao_cursor?: number | null;
  picker?: boolean;
  calibration?: CalibrationProfile | null;
  decoder?: DecoderMeta;
  stream?: StreamStatus;
  bioamp?: BioAmpStatus;
  noca?: NocaInfo | null;
  noca_controller?: NocaController;
}

export type InputSource = "intent" | "samples" | "stream" | "bioamp";

export interface ControllerSnapshot {
  state: HubState | null;
  online: boolean;
  busy: boolean;
  paused: boolean;
  source: InputSource;
  visualOpen: boolean;
  timingText: string;
  noteOverride: string | null;
  troubleshootOpen: boolean;
}

type Listener = () => void;

const TOKEN =
  (document.querySelector('meta[name="hub-token"]') as HTMLMetaElement | null)
    ?.content || "";

class BrainHubController {
  state: HubState | null = null;
  busy = false;
  online = false;
  reconnectPending = false;
  polling = false;
  paused = false;
  focus = "neutral";
  generation = 0;
  source: InputSource = "intent";

  frame = 0;
  frameFault = false;
  epoch = 0;
  previous = 0;
  totalFrames = 0;
  misses = 0;

  visualOpen = false;
  timingText = "Stimulus mati";
  noteOverride: string | null = null;
  troubleshootOpen = false;

  private listeners = new Set<Listener>();
  private cachedSnapshot: ControllerSnapshot | null = null;
  private initialized = false;

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): ControllerSnapshot => {
    if (!this.cachedSnapshot) {
      this.cachedSnapshot = {
        state: this.state,
        online: this.online,
        busy: this.busy,
        paused: this.paused,
        source: this.source,
        visualOpen: this.visualOpen,
        timingText: this.timingText,
        noteOverride: this.noteOverride,
        troubleshootOpen: this.troubleshootOpen,
      };
    }
    return this.cachedSnapshot;
  };

  private emit() {
    this.cachedSnapshot = null;
    this.listeners.forEach((fn) => fn());
  }

  streaming = () => this.source === "stream" || this.source === "bioamp";

  request = async (path: string, body?: Record<string, unknown>) => {
    const opts: RequestInit = body
      ? {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Hub-Token": TOKEN,
          },
          body: JSON.stringify(body),
        }
      : {};
    const response = await fetch(path, {
      ...opts,
      signal: AbortSignal.timeout(45000),
    });
    if (!response.ok) {
      const error = new Error("HTTP " + response.status) as Error & {
        status?: number;
      };
      error.status = response.status;
      throw error;
    }
    return response.json() as Promise<HubState>;
  };

  update = async (path: string, payload?: Record<string, unknown>) => {
    if (this.busy) return;
    this.busy = true;
    if (payload && path === "/api/input") {
      this.noteOverride = "Input diterima, menunggu hasil…";
    }
    this.emit();
    try {
      const result = await this.request(path, payload);
      this.state = result;
      this.online = true;
      this.noteOverride = null;
      if (
        result.unresolved === "reconnect" ||
        result.offline ||
        (result.unresolved && !result.inflight)
      ) {
        this.troubleshootOpen = true;
      }
      this.drawOscilloscope(result.stream);
    } catch (err) {
      const error = err as Error & { status?: number };
      this.online = false;
      if (error.status === 409) {
        this.resetInput();
        this.reconnectPending = true;
      }
      this.noteOverride =
        "Kontrol terputus (" +
        error.message +
        "). Sambung ulang untuk membaca hasil terakhir.";
      this.troubleshootOpen = true;
    } finally {
      this.busy = false;
      this.emit();
      if (this.reconnectPending) {
        this.reconnectPending = false;
        this.reconnect();
      }
    }
  };

  reconnect = () => {
    if (this.busy) {
      this.reconnectPending = true;
      return;
    }
    return this.update("/api/reconnect", {});
  };

  input = (signal: string) => {
    if (this.busy || !this.online || !this.state) return;
    return this.update("/api/input", {
      id: crypto.randomUUID(),
      signal,
      source: this.source,
      version: this.state.version,
      session: this.state.selected,
    });
  };

  calibrate = (personal = false) => {
    this.resetInput();
    return this.update("/api/calibrate", personal ? { personal: true } : {});
  };

  setSource = (next: InputSource) => {
    this.source = next;
    this.resume();
  };

  setNocaController = (controller: NocaController) => {
    return this.update("/api/noca", { controller });
  };

  setFocus = (next: string) => {
    this.focus = next;
  };

  release = () => {
    this.focus = "neutral";
  };

  stopStimulus = () => {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.visualOpen = false;
    const visualEl = document.getElementById("visual");
    if (visualEl) visualEl.hidden = true;
    this.emit();
  };

  animate = (now: number) => {
    const dt = this.previous ? now - this.previous : 0;
    if (!this.previous) this.epoch = now;
    this.previous = now;
    const elapsed = now - this.epoch;
    if (dt > 35) {
      this.misses++;
      this.frameFault = true;
    }
    if (
      elapsed >= 15000 ||
      document.hidden ||
      this.paused ||
      !this.streaming() ||
      dt > 120
    ) {
      this.stopStimulus();
      this.timingText =
        "Selesai · " +
        this.totalFrames +
        " frame · " +
        this.misses +
        " terlambat";
      this.emit();
      return;
    }
    for (const [id, hz] of [
      ["left", 13],
      ["right", 15],
    ] as const) {
      const canvas = document.getElementById(id) as HTMLCanvasElement | null;
      const ctx = canvas?.getContext("2d");
      if (!ctx) continue;
      ctx.clearRect(0, 0, 54, 54);
      ctx.fillStyle =
        "rgba(166,213,190," +
        (0.5 + 0.13 * Math.sin((2 * Math.PI * hz * elapsed) / 1000)) +
        ")";
      ctx.beginPath();
      ctx.arc(27, 27, 21, 0, 2 * Math.PI);
      ctx.fill();
    }
    this.totalFrames++;
    if (this.totalFrames % 10 === 0 && elapsed > 0) {
      this.timingText =
        Math.round((1000 * (this.totalFrames - 1)) / elapsed) +
        " fps · " +
        this.misses +
        " terlambat · Esc berhenti";
      this.emit();
    }
    this.frame = requestAnimationFrame(this.animate);
  };

  toggleStimulus = () => {
    if (this.frame) {
      this.stopStimulus();
      this.timingText = "Stimulus mati";
      this.emit();
      return;
    }
    if (this.paused || document.hidden || !this.streaming()) return;
    this.totalFrames = 0;
    this.previous = 0;
    this.misses = 0;
    this.visualOpen = true;
    const visualEl = document.getElementById("visual");
    if (visualEl) visualEl.hidden = false;
    this.emit();
    this.frame = requestAnimationFrame(this.animate);
  };

  resetInput = () => {
    this.generation++;
    this.release();
    this.stopStimulus();
    this.frameFault = false;
    this.timingText = "Stimulus mati";
    const winEl = document.getElementById("window") as HTMLProgressElement | null;
    if (winEl) winEl.value = 0;
    this.emit();
  };

  resume = () => {
    this.resetInput();
    this.paused = false;
    this.emit();
    this.reconnect();
  };

  toggleRest = () => {
    if (this.paused) {
      this.resume();
      return;
    }
    this.resetInput();
    this.paused = true;
    this.emit();
    this.reconnect();
  };

  triggerFault = () => {
    if (this.streaming()) {
      this.frameFault = true;
      this.release();
      return;
    }
    this.input(this.source === "samples" ? "gap" : "bad");
  };

  setTroubleshootOpen = (open: boolean) => {
    this.troubleshootOpen = open;
    this.emit();
  };

  drawOscilloscope = (stream?: StreamStatus) => {
    if (!stream) return;
    const canvas = document.getElementById("scope") as HTMLCanvasElement | null;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    for (const y of [40, 80, 120]) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }
    for (let ch = 0; ch < 2; ch++) {
      ctx.strokeStyle = ch ? "#7db4e8" : "#86d39c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      stream.trace.forEach((point, i) => {
        const x = (i * canvas.width) / 125;
        const y = 40 + ch * 80 - point[ch] * 15;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
  };

  poll = async () => {
    if (document.hidden || !this.online || this.busy || this.polling || !this.state) {
      return;
    }
    const version = this.state.version;
    const current = this.generation;
    const isStream =
      this.streaming() &&
      !this.paused &&
      !this.state.offline &&
      !this.state.unresolved;
    this.polling = true;
    try {
      const payload = isStream
        ? {
            id: crypto.randomUUID(),
            version,
            session: this.state.selected,
            source: this.source,
            signal: this.frameFault ? "gap" : this.focus,
          }
        : undefined;
      if (isStream) this.frameFault = false;
      const result = await this.request(
        isStream ? "/api/stream" : "/api/state",
        payload,
      );
      if (
        current !== this.generation ||
        this.busy ||
        !this.state ||
        version !== this.state.version
      ) {
        return;
      }
      if (
        isStream ||
        result.version !== version ||
        result.inflight !== this.state.inflight ||
        result.ao_cursor !== this.state.ao_cursor ||
        result.noca_controller !== this.state.noca_controller ||
        result.noca?.cursor?.updated !== this.state.noca?.cursor?.updated ||
        result.noca?.cursor?.active !== this.state.noca?.cursor?.active ||
        result.bioamp?.connected !== this.state.bioamp?.connected ||
        result.bioamp?.samples !== this.state.bioamp?.samples
      ) {
        this.state = result;
        this.noteOverride = null;
        this.drawOscilloscope(result.stream);
        this.emit();
      }
    } catch {
      if (current === this.generation && !this.busy) {
        this.resetInput();
        this.online = false;
        this.troubleshootOpen = true;
        this.noteOverride =
          "Koneksi terputus. Sambung ulang untuk memeriksa sesi.";
        this.emit();
      }
    } finally {
      this.polling = false;
    }
  };

  init() {
    if (this.initialized) return;
    this.initialized = true;

    // Expose globals expected by Playwright test suites (browser.cjs / browser-stream.cjs).
    const props: PropertyDescriptorMap = {
      state: { get: () => this.state, set: (v) => { this.state = v; this.emit(); }, configurable: true },
      busy: { get: () => this.busy, set: (v) => { this.busy = v; this.emit(); }, configurable: true },
      online: { get: () => this.online, set: (v) => { this.online = v; this.emit(); }, configurable: true },
      polling: { get: () => this.polling, set: (v) => { this.polling = v; }, configurable: true },
      reconnectPending: { get: () => this.reconnectPending, set: (v) => { this.reconnectPending = v; }, configurable: true },
      paused: { get: () => this.paused, set: (v) => { this.paused = v; this.emit(); }, configurable: true },
      frame: { get: () => this.frame, set: (v) => { this.frame = v; }, configurable: true },
      frameFault: { get: () => this.frameFault, set: (v) => { this.frameFault = v; }, configurable: true },
      epoch: { get: () => this.epoch, set: (v) => { this.epoch = v; }, configurable: true },
      previous: { get: () => this.previous, set: (v) => { this.previous = v; }, configurable: true },
      totalFrames: { get: () => this.totalFrames, set: (v) => { this.totalFrames = v; }, configurable: true },
      misses: { get: () => this.misses, set: (v) => { this.misses = v; }, configurable: true },
      animate: { value: this.animate, configurable: true },
      resetInput: { value: this.resetInput, configurable: true },
      input: { value: this.input, configurable: true },
      update: { value: this.update, configurable: true },
      poll: { value: this.poll, configurable: true },
    };
    Object.defineProperties(window, props);

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        this.resetInput();
        this.reconnect();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        e.repeat ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        target?.matches("select,input,textarea")
      ) {
        return;
      }
      const signal = ({ a: "next", s: "neutral", d: "select" } as Record<string, string>)[
        e.key.toLowerCase()
      ];
      if (!signal || this.paused) return;
      e.preventDefault();
      if (this.streaming()) this.focus = signal;
      else this.input(signal);
    });

    window.addEventListener("keyup", (e) => {
      if (["a", "d", "s"].includes(e.key.toLowerCase())) this.release();
    });

    window.addEventListener("blur", () => {
      this.resetInput();
      this.reconnect();
    });

    window.addEventListener("online", () => {
      this.resetInput();
      this.reconnect();
    });

    document.addEventListener("visibilitychange", () => {
      this.resetInput();
      this.reconnect();
    });

    setInterval(() => {
      if (this.streaming() && !this.paused) this.poll();
    }, 100);
    setInterval(() => {
      if (!this.streaming() || this.paused) this.poll();
    }, 800);

    this.reconnect();
  }
}

export const controller = new BrainHubController();
