"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

import { cn } from "@/lib/utils";

export type UserCursorTrigger = "always" | "hover" | "press";
export type UserCursorTheme = "auto" | "light" | "dark";
export type UserCursorLabelShape = "pill" | "tag";

export interface UserCursorSpring {
  stiffness?: number;
  damping?: number;
  mass?: number;
}

export interface UserCursorClassNames {
  root?: string;
  cursor?: string;
  arrow?: string;
  label?: string;
  labelText?: string;
}

export interface UserCursorProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  children?: ReactNode;
  name?: string;
  arrow?: ReactNode | ((color: string) => ReactNode);
  label?: ReactNode;
  color?: string;
  textColor?: string;
  size?: number;
  tilt?: number;
  directionAwareTilt?: boolean;
  labelTiltStrength?: number;
  trigger?: UserCursorTrigger;
  showLabel?: boolean;
  labelShape?: UserCursorLabelShape;
  hideNativeCursor?: boolean;
  fullScreen?: boolean;
  spring?: UserCursorSpring;
  labelSpring?: UserCursorSpring;
  labelLeash?: number;
  offset?: { x?: number; y?: number };
  labelOffset?: { x?: number; y?: number };
  flipLabel?: boolean;
  initialPosition?: { x?: number; y?: number };
  pressScale?: number;
  pressRipple?: boolean;
  theme?: UserCursorTheme;
  outlineColor?: string;
  outlineWidth?: number;
  classNames?: UserCursorClassNames;
  hideOnTouch?: boolean;
  zIndex?: number;
}

interface Motion {
  stiffness: number;
  damping: number;
  mass: number;
}

interface Settings {
  trigger: UserCursorTrigger;
  fullScreen: boolean;
  size: number;
  tilt: number;
  tipX: number;
  tipY: number;
  directionAwareTilt: boolean;
  labelTiltStrength: number;
  spring: Motion;
  labelSpring: Motion;
  labelLeash: number;
  offsetX: number;
  offsetY: number;
  labelOffsetX: number;
  labelOffsetY: number;
  flipLabel: boolean;
  initialX: number;
  initialY: number;
  pressScale: number;
  pressRipple: boolean;
  theme: UserCursorTheme;
  outlineColor?: string;
  outlineWidth: number;
  customArrow: boolean;
  labelShape: UserCursorLabelShape;
  hideOnTouch: boolean;
  reduced: boolean;
}

interface Controller {
  sync: () => void;
  destroy: () => void;
}

interface Axis {
  value: number;
  velocity: number;
}

type Rgb = [number, number, number];

const DEFAULT_SPRING: Motion = { stiffness: 380, damping: 32, mass: 0.6 };
const DEFAULT_LABEL_SPRING: Motion = { stiffness: 220, damping: 26, mass: 0.7 };
const TURN_SPRING: Motion = { stiffness: 200, damping: 26, mass: 1 };
const LEAN_SPRING: Motion = { stiffness: 160, damping: 22, mass: 0.6 };
const PUSH_SPRING: Motion = { stiffness: 1600, damping: 80, mass: 1 };
const FADE_SPRING: Motion = { stiffness: 520, damping: 46, mass: 1 };
const PRESS_SPRING: Motion = { stiffness: 900, damping: 60, mass: 1 };
const SWAP_TIME = 0.22;
const GLYPH: Array<[number, number]> = [
  [5.2, 3.4],
  [4, 4.5],
  [9.7, 19.3],
  [10.6, 20],
  [11.5, 19.3],
  [13.9, 13.3],
  [19.9, 10.9],
  [20.6, 10],
  [19.9, 9.1],
];
const TIP_X = 4 / 24;
const TIP_Y = 3.5 / 24;
const ARROW_HEADING = -138;
const AIM_ON = 320;
const AIM_OFF = 140;

const subscribeToMedia = (query: string) => (notify: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
};

const subscribeToMotion = subscribeToMedia("(prefers-reduced-motion: reduce)");
const subscribeToCoarse = subscribeToMedia("(pointer: coarse)");
const readMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const readCoarse = () => window.matchMedia("(pointer: coarse)").matches;
const readNever = () => false;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const wrap = (degrees: number) => ((((degrees + 180) % 360) + 360) % 360) - 180;

let colorContext: CanvasRenderingContext2D | null = null;

const parseColor = (value: string, fallback: Rgb): Rgb => {
  const direct = value.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
  if (direct) return [Number(direct[1]) / 255, Number(direct[2]) / 255, Number(direct[3]) / 255];
  if (!colorContext) colorContext = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!colorContext) return fallback;
  colorContext.clearRect(0, 0, 1, 1);
  colorContext.fillStyle = "#010203";
  colorContext.fillStyle = value;
  colorContext.fillRect(0, 0, 1, 1);
  const pixel = colorContext.getImageData(0, 0, 1, 1).data;
  return [pixel[0] / 255, pixel[1] / 255, pixel[2] / 255];
};

const settle = (axis: Axis, goal: number, motion: Motion, dt: number, tolerance: number) => {
  const steps = Math.max(1, Math.ceil(dt * 240));
  const h = dt / steps;
  const mass = Math.max(0.01, motion.mass);
  const stiffness = Math.max(0, motion.stiffness);
  const damping = Math.max(0, motion.damping);
  for (let i = 0; i < steps; i += 1) {
    axis.velocity = (axis.velocity - (h * stiffness * (axis.value - goal)) / mass) / (1 + (h * damping) / mass);
    axis.value += axis.velocity * h;
  }
  if (Math.abs(axis.value - goal) < tolerance && Math.abs(axis.velocity) < tolerance * 4) {
    axis.value = goal;
    axis.velocity = 0;
    return false;
  }
  return true;
};

const place = (axis: Axis, value: number) => {
  axis.value = value;
  axis.velocity = 0;
};

const createCursor = (
  root: HTMLDivElement,
  layer: HTMLDivElement,
  arrowRef: RefObject<HTMLDivElement | null>,
  labelRef: RefObject<HTMLDivElement | null>,
  rippleRef: RefObject<HTMLDivElement | null>,
  settingsRef: { current: Settings },
): Controller => {
  const doc = root.ownerDocument;
  const win = doc.defaultView ?? window;
  const pointer = { x: 0, y: 0, clientX: 0, clientY: 0, seen: false };
  const frame = { left: 0, top: 0, width: 0, height: 0 };
  const arrowX: Axis = { value: 0, velocity: 0 };
  const arrowY: Axis = { value: 0, velocity: 0 };
  const driftX: Axis = { value: 0, velocity: 0 };
  const driftY: Axis = { value: 0, velocity: 0 };
  const push: Axis = { value: 0, velocity: 0 };
  const turn: Axis = { value: settingsRef.current.tilt, velocity: 0 };
  const lean: Axis = { value: 0, velocity: 0 };
  const fade: Axis = { value: 0, velocity: 0 };
  const squeeze: Axis = { value: 1, velocity: 0 };
  const flow = { x: 0, y: 0 };
  const label = { width: 0, height: 0 };
  const glyph = { width: 0, height: 0 };
  const ripple = { x: 0, y: 0, age: -1 };
  let hovering = false;
  let pressed = false;
  let shown = false;
  let aiming = false;
  let raf = 0;
  let last = 0;
  let destroyed = false;
  let corner = "";
  let side = 0;
  let bandTop = 0;
  let sideGoal = 0;
  let swap = -1;

  const measure = () => {
    if (settingsRef.current.fullScreen) {
      frame.left = 0;
      frame.top = 0;
      frame.width = win.innerWidth;
      frame.height = win.innerHeight;
      return;
    }
    const rect = layer.getBoundingClientRect();
    frame.left = rect.left;
    frame.top = rect.top;
    frame.width = rect.width;
    frame.height = rect.height;
  };

  const measureLabel = () => {
    const node = labelRef.current;
    label.width = node?.offsetWidth ?? 0;
    label.height = node?.offsetHeight ?? 0;
    glyph.width = arrowRef.current?.offsetWidth ?? 0;
    glyph.height = arrowRef.current?.offsetHeight ?? 0;
  };

  const reachOf = (angle: number, scale: number, top = -Infinity, bottom = Infinity) => {
    const s = settingsRef.current;
    const radians = (angle * Math.PI) / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const unit = s.size / 24;
    const source: Array<[number, number]> = s.customArrow
      ? [
          [0, 0],
          [glyph.width, 0],
          [glyph.width, glyph.height],
          [0, glyph.height],
        ]
      : GLYPH.map(([x, y]) => [x * unit - s.tipX, y * unit - s.tipY]);
    const points = source.map(([x, y]) => [(x * cos - y * sin) * scale, (x * sin + y * cos) * scale]);
    const pad = s.customArrow ? 0 : Math.max(0, s.outlineWidth) + 0.6 * unit;
    const low = top - pad;
    const high = bottom + pad;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      if ((ay < low && by < low) || (ay > high && by > high)) continue;
      const span = by - ay;
      const enter = span === 0 ? 0 : clamp((low - ay) / span, 0, 1);
      const leave = span === 0 ? 1 : clamp((high - ay) / span, 0, 1);
      const from = Math.min(enter, leave);
      const to = Math.max(enter, leave);
      const x0 = ax + (bx - ax) * (span === 0 ? 0 : from);
      const x1 = ax + (bx - ax) * (span === 0 ? 1 : to);
      min = Math.min(min, x0, x1);
      max = Math.max(max, x0, x1);
    }
    return { min: min - pad, max: max + pad };
  };

  const readTheme = () => {
    const s = settingsRef.current;
    let dark = s.theme === "dark";
    if (s.theme === "auto") {
      const text = parseColor(win.getComputedStyle(root).color, [0, 0, 0]);
      dark = 0.2126 * text[0] + 0.7152 * text[1] + 0.0722 * text[2] > 0.5;
    }
    layer.style.setProperty("--user-cursor-ring", s.outlineColor ?? (dark ? "#0A0A0A" : "#FFFFFF"));
    layer.style.setProperty("--user-cursor-drop", dark ? "none" : "drop-shadow(0 1px 1.25px rgba(0, 0, 0, 0.2))");
    layer.style.setProperty(
      "--user-cursor-lift",
      dark ? "0 0 0 0 transparent" : "0 1px 2px rgba(0, 0, 0, 0.1), 0 3px 10px -2px rgba(0, 0, 0, 0.14)",
    );
  };

  const goal = () => {
    const s = settingsRef.current;
    if (pointer.seen) return { x: pointer.x, y: pointer.y };
    return { x: frame.width * s.initialX + s.offsetX, y: frame.height * s.initialY + s.offsetY };
  };

  const bounds = () => {
    if (settingsRef.current.fullScreen) return { left: 0, top: 0, right: frame.width, bottom: frame.height };
    return {
      left: Math.max(0, -frame.left),
      top: Math.max(0, -frame.top),
      right: Math.min(frame.width, win.innerWidth - frame.left),
      bottom: Math.min(frame.height, win.innerHeight - frame.top),
    };
  };

  const chooseSide = (instant: boolean) => {
    const s = settingsRef.current;
    if (!s.flipLabel || !label.width) sideGoal = 0;
    else {
      const b = bounds();
      const margin = 6;
      const target = instant ? goal() : { x: arrowX.value, y: arrowY.value };
      const offset = s.labelOffsetX - s.tipX;
      const band = s.labelOffsetY - s.tipY;
      const rest = reachOf(s.tilt, 1, band, band + label.height);
      const right = target.x + offset + label.width;
      const left = target.x + Math.min(0, rest.min) - 3 - label.width;
      if (sideGoal === 0) {
        if (right > b.right - margin && left > b.left + margin) sideGoal = 1;
      } else if (right < b.right - margin - 24 || left < b.left + margin) sideGoal = 0;
    }
    if (instant || s.reduced) {
      side = sideGoal;
      swap = -1;
    }
  };

  const teleport = () => {
    const s = settingsRef.current;
    const target = goal();
    place(arrowX, target.x);
    place(arrowY, target.y);
    place(driftX, 0);
    place(driftY, 0);
    place(turn, s.tilt);
    place(push, 0);
    bandTop = s.labelOffsetY - s.tipY;
    swap = -1;
    place(lean, 0);
    flow.x = 0;
    flow.y = 0;
    aiming = false;
    measureLabel();
    chooseSide(true);
  };

  const render = () => {
    const s = settingsRef.current;
    const opacity = clamp(fade.value, 0, 1);
    const grow = s.reduced ? 1 : opacity;
    const hidden = opacity < 0.002 && !shown;
    const arrow = arrowRef.current;
    if (arrow) {
      const scale = (0.6 + 0.4 * grow) * squeeze.value;
      arrow.style.transform = `translate(${arrowX.value - s.tipX}px, ${arrowY.value - s.tipY}px) rotate(${turn.value}deg) scale(${scale})`;
      arrow.style.opacity = String(opacity);
      arrow.style.visibility = hidden ? "hidden" : "visible";
    }
    const tag = labelRef.current;
    if (tag) {
      const b = bounds();
      const offset = s.labelOffsetX - s.tipX;
      const x = arrowX.value + (side === 0 ? offset + push.value : -3 - push.value - label.width) + driftX.value;
      let y = arrowY.value - s.tipY + s.labelOffsetY + driftY.value;
      if (label.height && label.height < b.bottom - b.top - 12) y = clamp(y, b.top + 6, b.bottom - 6 - label.height);
      let left = x;
      if (s.flipLabel && label.width && label.width < b.right - b.left - 12) left = clamp(x, b.left + 6, b.right - 6 - label.width);
      if (side === 0) left = Math.max(left, arrowX.value + offset + push.value);
      else left = Math.min(left, arrowX.value - 3 - push.value - label.width);
      bandTop = y - arrowY.value;
      let presence = 1;
      if (swap >= 0) {
        const half = swap < 0.5 ? 1 - swap * 2 : swap * 2 - 1;
        presence = half * half * (3 - 2 * half);
      }
      const reveal = clamp((opacity - 0.3) / 0.7, 0, 1) * presence;
      const scale = (0.7 + 0.3 * (s.reduced ? 1 : clamp((opacity - 0.3) / 0.7, 0, 1))) * (0.86 + 0.14 * presence) * squeeze.value;
      tag.style.transformOrigin = `${side * 100}% 0%`;
      tag.style.transform = `translate(${left}px, ${y}px) rotate(${lean.value}deg) scale(${scale})`;
      tag.style.opacity = String(reveal);
      tag.style.visibility = reveal < 0.002 ? "hidden" : "visible";
      const nextCorner = side === 1 ? "tr" : "tl";
      if (nextCorner !== corner) {
        corner = nextCorner;
        const tight = s.labelShape === "tag" ? `${Math.max(2, s.size * 0.08)}px` : "9999px";
        const round = s.labelShape === "tag" ? `${Math.max(4, s.size * 0.24)}px` : "9999px";
        const order = ["tl", "tr", "br", "bl"].map((name) => (name === corner ? tight : round));
        tag.style.setProperty("--user-cursor-radius", order.join(" "));
      }
    }
  };

  const renderRipple = () => {
    const node = rippleRef.current;
    if (!node) return;
    if (ripple.age < 0) {
      node.style.visibility = "hidden";
      return;
    }
    const s = settingsRef.current;
    const progress = clamp(ripple.age / 0.55, 0, 1);
    const spread = 1 - Math.pow(1 - progress, 3);
    const radius = s.size * 0.75;
    node.style.visibility = "visible";
    node.style.transform = `translate(${ripple.x - radius}px, ${ripple.y - radius}px) scale(${0.2 + 0.8 * spread})`;
    node.style.opacity = String(0.75 * Math.pow(1 - progress, 1.5));
  };

  const tick = (now: number) => {
    raf = 0;
    if (destroyed) return;
    const s = settingsRef.current;
    const dt = last ? clamp((now - last) / 1000, 0, 0.05) : 1 / 60;
    last = now;
    const target = goal();
    let moving = false;

    if (s.reduced) {
      place(arrowX, target.x);
      place(arrowY, target.y);
      place(driftX, 0);
      place(driftY, 0);
      place(turn, s.tilt);
      place(lean, 0);
    } else {
      if (settle(arrowX, target.x, s.spring, dt, 0.02)) moving = true;
      if (settle(arrowY, target.y, s.spring, dt, 0.02)) moving = true;
      const leash = Math.max(0, s.labelLeash);
      const arrowRate = Math.sqrt(Math.max(1, s.spring.stiffness) / Math.max(0.01, s.spring.mass));
      const labelRate = Math.sqrt(Math.max(1, s.labelSpring.stiffness) / Math.max(0.01, s.labelSpring.mass));
      const delay = clamp(2 / labelRate - 2 / arrowRate, 0, 0.4);
      let wantX = -arrowX.velocity * delay;
      let wantY = -arrowY.velocity * delay;
      const sway = s.directionAwareTilt && leash > 0 ? clamp(wantX / leash, -1, 1) * -Math.max(0, s.labelTiltStrength) : 0;
      const reach = Math.hypot(wantX, wantY);
      if (reach > leash) {
        wantX *= leash / reach;
        wantY *= leash / reach;
      }
      const lower = side === 1 ? -leash : 0;
      const upper = side === 1 ? 0 : leash;
      wantX = clamp(wantX, lower, upper);
      if (settle(driftX, wantX, s.labelSpring, dt, 0.02)) moving = true;
      if (settle(driftY, wantY, s.labelSpring, dt, 0.02)) moving = true;
      if (driftX.value < lower || driftX.value > upper) {
        driftX.value = clamp(driftX.value, lower, upper);
        driftX.velocity = 0;
      }

      const smooth = 1 - Math.exp(-dt / 0.07);
      flow.x += (arrowX.velocity - flow.x) * smooth;
      flow.y += (arrowY.velocity - flow.y) * smooth;
      const speed = Math.hypot(flow.x, flow.y);
      if (!s.directionAwareTilt) aiming = false;
      else if (!aiming && speed > AIM_ON) aiming = true;
      else if (aiming && speed < AIM_OFF) aiming = false;
      let heading = s.tilt;
      if (aiming) heading = (Math.atan2(flow.y, flow.x) * 180) / Math.PI - ARROW_HEADING;
      if (settle(turn, turn.value + wrap(heading - turn.value), TURN_SPRING, dt, 0.02)) moving = true;
      if (Math.abs(flow.x) + Math.abs(flow.y) > 0.5) moving = true;

      if (settle(lean, sway, LEAN_SPRING, dt, 0.01)) moving = true;
    }

    chooseSide(false);
    let switched = false;
    if (swap < 0 && sideGoal !== side) swap = 0;
    if (swap >= 0) {
      const before = swap;
      swap += dt / SWAP_TIME;
      if (before < 0.5 && swap >= 0.5) {
        side = sideGoal;
        switched = true;
        place(driftX, 0);
      }
      if (swap >= 1) swap = -1;
      moving = true;
    }
    if (settle(fade, shown ? 1 : 0, FADE_SPRING, dt, 0.001)) moving = true;
    if (settle(squeeze, pressed && shown ? s.pressScale : 1, s.reduced ? FADE_SPRING : PRESS_SPRING, dt, 0.001)) moving = true;

    if (ripple.age >= 0) {
      ripple.age += dt;
      if (ripple.age > 0.55) ripple.age = -1;
      else moving = true;
    }

    const grown = s.reduced ? 1 : clamp(fade.value, 0, 1);
    const reach = reachOf(turn.value, (0.6 + 0.4 * grown) * squeeze.value, bandTop, bandTop + label.height);
    const restBand = s.labelOffsetY - s.tipY;
    const restRight = reachOf(s.tilt, 1, restBand, restBand + label.height).max;
    const swing = label.height * Math.sin((lean.value * Math.PI) / 180);
    const margin = 2 * clamp(Math.abs(wrap(turn.value - s.tilt)) / 20, 0, 1);
    const needed =
      side === 0
        ? Math.max(reach.max, 3) - restRight + Math.max(0, swing) + margin
        : Math.max(0, -reach.min) + Math.max(0, -swing) + margin;
    if (s.reduced || switched) place(push, needed);
    else {
      if (settle(push, needed, PUSH_SPRING, dt, 0.01)) moving = true;
      if (push.value < needed) place(push, needed);
    }

    render();
    renderRipple();
    if (moving) raf = win.requestAnimationFrame(tick);
    else last = 0;
  };

  const wake = () => {
    if (!raf && !destroyed) raf = win.requestAnimationFrame(tick);
  };

  const refresh = () => {
    const s = settingsRef.current;
    const next = s.trigger === "always" || (s.trigger === "hover" ? hovering : pressed && (hovering || s.fullScreen));
    if (next && !shown && fade.value < 0.02) {
      readTheme();
      teleport();
    }
    shown = next;
    wake();
  };

  const ignored = (event: PointerEvent) => settingsRef.current.hideOnTouch && event.pointerType === "touch";

  const locate = (event: PointerEvent) => {
    const s = settingsRef.current;
    measure();
    pointer.clientX = event.clientX;
    pointer.clientY = event.clientY;
    pointer.x = event.clientX - frame.left + s.offsetX;
    pointer.y = event.clientY - frame.top + s.offsetY;
    pointer.seen = true;
  };

  const onEnter = (event: PointerEvent) => {
    if (ignored(event)) return;
    hovering = true;
    locate(event);
    refresh();
  };
  const onMove = (event: PointerEvent) => {
    if (ignored(event)) {
      hovering = false;
      refresh();
      return;
    }
    hovering = true;
    locate(event);
    refresh();
  };
  const onLeave = () => {
    hovering = false;
    pressed = false;
    const s = settingsRef.current;
    if (s.trigger === "always" && !s.fullScreen) pointer.seen = false;
    refresh();
  };
  const onDown = (event: PointerEvent) => {
    if (ignored(event)) return;
    pressed = true;
    hovering = true;
    locate(event);
    refresh();
    const s = settingsRef.current;
    if (s.pressRipple && shown && !s.reduced) {
      ripple.x = arrowX.value;
      ripple.y = arrowY.value;
      ripple.age = 0;
    }
  };
  const onUp = () => {
    pressed = false;
    refresh();
  };
  const onOut = (event: PointerEvent) => {
    if (!event.relatedTarget) onLeave();
  };
  const onScroll = () => {
    if (settingsRef.current.fullScreen || !pointer.seen) return;
    const s = settingsRef.current;
    measure();
    pointer.x = pointer.clientX - frame.left + s.offsetX;
    pointer.y = pointer.clientY - frame.top + s.offsetY;
    wake();
  };
  const onResize = () => {
    measure();
    measureLabel();
    wake();
  };

  const full = settingsRef.current.fullScreen;
  const target: Document | HTMLDivElement = full ? doc : root;
  if (full) {
    doc.addEventListener("pointermove", onMove);
    doc.addEventListener("pointerdown", onDown);
    doc.addEventListener("pointerup", onUp);
    doc.addEventListener("pointercancel", onUp);
    doc.addEventListener("pointerout", onOut);
    win.addEventListener("blur", onLeave);
  } else {
    root.addEventListener("pointerenter", onEnter);
    root.addEventListener("pointermove", onMove);
    root.addEventListener("pointerleave", onLeave);
    root.addEventListener("pointerdown", onDown);
    root.addEventListener("pointerup", onUp);
    root.addEventListener("pointercancel", onUp);
  }
  win.addEventListener("scroll", onScroll, { capture: true, passive: true });
  win.addEventListener("resize", onResize);
  const resizeObserver = new ResizeObserver(onResize);
  resizeObserver.observe(layer);
  const themeObserver = new MutationObserver(readTheme);
  themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme"] });

  measure();
  measureLabel();
  readTheme();
  refresh();

  return {
    sync: () => {
      corner = "";
      measure();
      measureLabel();
      readTheme();
      refresh();
    },
    destroy: () => {
      destroyed = true;
      win.cancelAnimationFrame(raf);
      if (target === doc) {
        doc.removeEventListener("pointermove", onMove);
        doc.removeEventListener("pointerdown", onDown);
        doc.removeEventListener("pointerup", onUp);
        doc.removeEventListener("pointercancel", onUp);
        doc.removeEventListener("pointerout", onOut);
        win.removeEventListener("blur", onLeave);
      } else {
        root.removeEventListener("pointerenter", onEnter);
        root.removeEventListener("pointermove", onMove);
        root.removeEventListener("pointerleave", onLeave);
        root.removeEventListener("pointerdown", onDown);
        root.removeEventListener("pointerup", onUp);
        root.removeEventListener("pointercancel", onUp);
      }
      win.removeEventListener("scroll", onScroll, { capture: true });
      win.removeEventListener("resize", onResize);
      resizeObserver.disconnect();
      themeObserver.disconnect();
    },
  };
};

const concealCursor = (root: HTMLElement) => {
  const html = root.ownerDocument.documentElement;
  const previous = html.style.cursor;
  html.style.cursor = "none";
  return () => {
    html.style.cursor = previous;
  };
};

interface ArrowGlyphProps {
  color: string;
  size: number;
  outlineWidth: number;
}

const ARROW_PATH = "M5.2 3.4c-.7-.3-1.5.4-1.2 1.1l5.7 14.8c.3.8 1.5.8 1.8 0l2.4-6 6-2.4c.8-.3.8-1.5 0-1.8L5.2 3.4Z";

const ArrowGlyph = ({ color, size, outlineWidth }: ArrowGlyphProps) => {
  const unit = 24 / Math.max(1, size);
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" overflow="visible" aria-hidden className="block">
      {outlineWidth > 0 ? (
        <path
          d={ARROW_PATH}
          style={{ stroke: "var(--user-cursor-ring, transparent)" }}
          strokeWidth={outlineWidth * 2 * unit}
          strokeLinejoin="round"
        />
      ) : null}
      <path d={ARROW_PATH} fill={color} stroke="rgba(0,0,0,0.18)" strokeWidth={1.2} strokeLinejoin="round" />
    </svg>
  );
};

export const UserCursor = forwardRef<HTMLDivElement, UserCursorProps>(function UserCursor(
  {
    children,
    name = "Sophie",
    arrow,
    label,
    color = "#F39C2A",
    textColor = "#ffffff",
    size = 28,
    tilt = -14,
    directionAwareTilt = false,
    labelTiltStrength = 8,
    trigger = "hover",
    showLabel = true,
    labelShape = "pill",
    hideNativeCursor = true,
    fullScreen = false,
    spring,
    labelSpring,
    labelLeash,
    offset,
    labelOffset,
    flipLabel = true,
    initialPosition,
    pressScale = 0.92,
    pressRipple = false,
    theme = "auto",
    outlineColor,
    outlineWidth = 1.5,
    classNames,
    hideOnTouch = true,
    zIndex = 50,
    className,
    style,
    ...rest
  },
  ref,
) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const arrowRef = useRef<HTMLDivElement | null>(null);
  const labelRef = useRef<HTMLDivElement | null>(null);
  const rippleRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<Controller | null>(null);
  const reduced = useSyncExternalStore(subscribeToMotion, readMotion, readNever);
  const coarse = useSyncExternalStore(subscribeToCoarse, readCoarse, readNever);
  const disabled = hideOnTouch && coarse;
  const custom = arrow !== undefined && arrow !== null;

  const settings: Settings = {
    trigger,
    fullScreen,
    size,
    tilt,
    tipX: custom ? 0 : size * TIP_X,
    tipY: custom ? 0 : size * TIP_Y,
    directionAwareTilt,
    labelTiltStrength,
    spring: { ...DEFAULT_SPRING, ...spring },
    labelSpring: { ...DEFAULT_LABEL_SPRING, ...labelSpring },
    labelLeash: labelLeash ?? size * 0.5,
    offsetX: offset?.x ?? 0,
    offsetY: offset?.y ?? 0,
    labelOffsetX: labelOffset?.x ?? size * 0.9,
    labelOffsetY: labelOffset?.y ?? size * 0.2 + 6,
    flipLabel,
    initialX: initialPosition?.x ?? 0.6,
    initialY: initialPosition?.y ?? 0.62,
    pressScale,
    pressRipple,
    theme,
    outlineColor,
    outlineWidth,
    customArrow: custom,
    labelShape,
    hideOnTouch,
    reduced,
  };
  const settingsRef = useRef(settings);

  useEffect(() => {
    settingsRef.current = settings;
    controllerRef.current?.sync();
  });

  useEffect(() => {
    const root = rootRef.current;
    const layer = layerRef.current;
    if (!root || !layer || disabled) return;
    const controller = createCursor(root, layer, arrowRef, labelRef, rippleRef, settingsRef);
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [disabled, fullScreen]);

  useEffect(() => {
    if (!fullScreen || disabled || !hideNativeCursor) return;
    const root = rootRef.current;
    return root ? concealCursor(root) : undefined;
  }, [fullScreen, disabled, hideNativeCursor]);

  const setRefs = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as RefObject<HTMLDivElement | null>).current = node;
    },
    [ref],
  );

  const renderedArrow =
    typeof arrow === "function" ? arrow(color) : (arrow ?? <ArrowGlyph color={color} size={size} outlineWidth={outlineWidth} />);
  const hidden = { opacity: 0, visibility: "hidden" } as const;

  return (
    <div
      ref={setRefs}
      className={cn(
        "relative",
        fullScreen && "contents",
        hideNativeCursor && !disabled && "cursor-none [&_*]:cursor-none!",
        classNames?.root,
        className,
      )}
      style={style}
      {...rest}
    >
      {children}
      {disabled ? null : (
        <div
          ref={layerRef}
          aria-hidden="true"
          className={cn("pointer-events-none overflow-hidden", fullScreen ? "fixed inset-0" : "absolute inset-0 rounded-[inherit]")}
          style={{ zIndex }}
        >
          {pressRipple ? (
            <div
              ref={rippleRef}
              className="absolute left-0 top-0 rounded-full"
              style={{
                ...hidden,
                width: size * 1.5,
                height: size * 1.5,
                border: `${Math.max(1, size * 0.05)}px solid ${color}`,
              }}
            />
          ) : null}
          {showLabel ? (
            <div ref={labelRef} className={cn("absolute left-0 top-0 select-none", classNames?.label)} style={hidden}>
              {label ?? (
                <div
                  className={cn(
                    "inline-flex items-center whitespace-nowrap font-medium leading-none tracking-[-0.005em] transition-[border-radius] duration-200",
                    classNames?.labelText,
                  )}
                  style={
                    {
                      background: color,
                      color: textColor,
                      fontSize: `${size * 0.5}px`,
                      paddingInline: `${size * 0.43}px`,
                      paddingBlock: `${size * 0.2}px`,
                      borderRadius: "var(--user-cursor-radius, 9999px)",
                      boxShadow: `0 0 0 ${outlineWidth}px var(--user-cursor-ring, transparent), var(--user-cursor-lift, 0 0 0 0 transparent)`,
                    } as CSSProperties
                  }
                >
                  {name}
                </div>
              )}
            </div>
          ) : null}
          <div
            ref={arrowRef}
            className={cn("absolute left-0 top-0 select-none", classNames?.cursor)}
            style={{ ...hidden, transformOrigin: `${settings.tipX}px ${settings.tipY}px` }}
          >
            <div className={cn("block [filter:var(--user-cursor-drop,none)]", classNames?.arrow)}>{renderedArrow}</div>
          </div>
        </div>
      )}
    </div>
  );
});

export default UserCursor;
