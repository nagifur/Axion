// Interaction feedback tuning: every reticle, carry feel and one-shot cue the player sees when they
// click, follow, pick up or drop someone on the camera feed. This file is data only; tweak numbers
// here and the runtime (feedback.ts) picks them up. Distances are in room pixels (the pixel-art grid)
// unless marked "screen px"; times are in seconds.
//
// Adding a cue: add an entry to FEEDBACK_CUES, then emit it with `feedback.cue(id, actor)`.
// Every part of a cue is optional, so a cue can be as small as a single popup.

/** Named colours. They mirror the fixed --feed-* tokens in public/style.css so canvas and CSS agree. */
export const FEEDBACK_PALETTE = {
  info: '#09ffe8',
  ok: '#5fe3a1',
  warn: '#ffb300',
  danger: '#ff5959',
  white: '#edf8ff',
  ink: '#05080d',
} as const;

/** A palette name, or `tint` for the actor's own name-tag colour. */
export type FeedbackColor = keyof typeof FEEDBACK_PALETTE | 'tint';

/** Easing curves by name, so tables can say `ease: 'outBack'`. Each maps 0..1 to 0..1 (outBack overshoots). */
export const EASINGS = {
  linear: (t: number) => t,
  outCubic: (t: number) => 1 - (1 - t) ** 3,
  outQuart: (t: number) => 1 - (1 - t) ** 4,
  outBack: (t: number) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
  inOutSine: (t: number) => -(Math.cos(Math.PI * t) - 1) / 2,
} as const;

export type EasingName = keyof typeof EASINGS;

// --- Cue parts ---------------------------------------------------------------

/** A flat ring that spreads across the floor around the anchor's feet. */
interface RingSpec {
  color: FeedbackColor;
  /** Radius at the start and end of the ring's life (a shrinking ring reads as a lock-on). */
  radius: readonly [number, number];
  /** Height-to-width ratio; below 1 lays the ring flat on the floor in perspective. */
  squash: number;
  duration: number;
  delay?: number;
  ease: EasingName;
  /** Peak opacity, fading to 0 over the ring's life. Defaults to 1. */
  alpha?: number;
}

/** Pixel debris thrown from the anchor's feet that bounces once and fades. */
export interface SparkSpec {
  count: readonly [number, number];
  colors: readonly FeedbackColor[];
  /** Sideways speed range (either direction), room px/s. */
  speed: readonly [number, number];
  /** Upward launch speed range, room px/s. */
  up: readonly [number, number];
  gravity: number;
  life: readonly [number, number];
  /** Share of vertical speed kept when a spark hits the floor. */
  bounce: number;
}

/** Squash-and-stretch on the actor's sprite. Positive stretch starts wide and short (a landing). */
interface WobbleSpec {
  stretch: number;
  /** Wobbles per second while it settles. */
  frequency: number;
  duration: number;
}

/** A little hop straight up. */
interface HopSpec {
  height: number;
  duration: number;
}

/** A sideways head-shake ("no"). */
interface ShakeSpec {
  /** Sideways travel in room px. */
  amount: number;
  frequency: number;
  duration: number;
}

/** Overrides the actor's outline colour, blinking `blinks` times. */
interface FlashSpec {
  color: FeedbackColor;
  duration: number;
  blinks: number;
}

/** Floating text above the anchor. `{name}`-style placeholders are filled from the cue's variables. */
export interface PopupSpec {
  text: string;
  color: FeedbackColor;
  size: 'small' | 'normal' | 'big';
  duration: number;
  /** How far it floats up, screen px. */
  rise: number;
}

/** A pixel glyph stamped at the anchor's feet. */
interface MarkSpec {
  shape: 'cross' | 'check';
  color: FeedbackColor;
  /** Glyph width and height in room px. */
  size: number;
  duration: number;
}

/** A marching dotted line between the actor and a partner (such as a chat drop). */
interface TetherSpec {
  color: FeedbackColor;
  duration: number;
}

export interface FeedbackCue {
  /** The same cue on the same actor is ignored within this many seconds (stops double-click spam). */
  cooldown?: number;
  rings?: readonly RingSpec[];
  sparks?: SparkSpec;
  wobble?: WobbleSpec;
  hop?: HopSpec;
  shake?: ShakeSpec;
  flash?: FlashSpec;
  popup?: PopupSpec;
  mark?: MarkSpec;
  tether?: TetherSpec;
}

// --- Shared building blocks ----------------------------------------------------

const DUST: SparkSpec = {
  count: [4, 7], colors: ['white'], speed: [8, 26], up: [8, 22], gravity: 180, life: [0.25, 0.45], bounce: 0.2,
};
const LANDING: WobbleSpec = { stretch: 0.26, frequency: 3.4, duration: 0.45 };
const LANDING_RING: RingSpec = { color: 'white', radius: [3, 14], squash: 0.35, duration: 0.32, ease: 'outCubic', alpha: 0.7 };
const CONFIRM_RING = (color: FeedbackColor): RingSpec => ({ color, radius: [4, 18], squash: 0.35, duration: 0.4, ease: 'outCubic' });

// --- Cues --------------------------------------------------------------------

/** One-shot reactions, keyed by what just happened. */
export const FEEDBACK_CUES = {
  /** Clicked someone. Kept light: it is the most frequent action. */
  select: {
    cooldown: 0.45,
    hop: { height: 3, duration: 0.22 },
    rings: [{ color: 'tint', radius: [4, 16], squash: 0.35, duration: 0.34, ease: 'outCubic' }],
    flash: { color: 'white', duration: 0.1, blinks: 1 },
  },
  /** Started following: rings converge onto the target like a lock-on. */
  follow: {
    cooldown: 0.3,
    rings: [
      { color: 'tint', radius: [28, 6], squash: 0.35, duration: 0.38, ease: 'outCubic' },
      { color: 'info', radius: [34, 8], squash: 0.35, duration: 0.38, delay: 0.07, ease: 'outCubic', alpha: 0.7 },
    ],
    popup: { text: 'Tracking', color: 'info', size: 'small', duration: 1.1, rise: 12 },
  },
  unfollow: {
    cooldown: 0.3,
    rings: [{ color: 'white', radius: [6, 20], squash: 0.35, duration: 0.3, ease: 'outCubic', alpha: 0.6 }],
    popup: { text: 'Track released', color: 'white', size: 'small', duration: 0.9, rise: 10 },
  },
  /** The followed actor left every camera for good (left the facility, absorbed without remains...). */
  'follow-lost': {
    popup: { text: 'Signal lost', color: 'warn', size: 'small', duration: 1.4, rise: 10 },
  },
  pickup: {
    sparks: DUST,
    rings: [{ color: 'white', radius: [2, 10], squash: 0.35, duration: 0.24, ease: 'outCubic', alpha: 0.6 }],
  },
  /** Tried to pick up someone who is busy (inside a prop, mid-activity...). */
  refused: {
    cooldown: 0.4,
    shake: { amount: 2, frequency: 14, duration: 0.32 },
    flash: { color: 'warn', duration: 0.32, blinks: 2 },
    popup: { text: 'Busy', color: 'warn', size: 'small', duration: 0.9, rise: 8 },
  },
  'drop:floor': {
    wobble: LANDING,
    rings: [LANDING_RING],
    sparks: { ...DUST, count: [3, 5] },
  },
  'drop:fall': {
    popup: { text: 'Falling!', color: 'warn', size: 'small', duration: 1, rise: 10 },
  },
  'drop:seat': {
    wobble: { ...LANDING, stretch: 0.18 },
    rings: [CONFIRM_RING('ok')],
    popup: { text: 'Seated', color: 'ok', size: 'small', duration: 1, rise: 12 },
  },
  'drop:agent': {
    wobble: LANDING,
    rings: [CONFIRM_RING('ok')],
    tether: { color: 'ok', duration: 1.2 },
    popup: { text: 'Chatting with {partner}', color: 'ok', size: 'small', duration: 1.2, rise: 12 },
  },
  'drop:door': {
    wobble: LANDING,
    rings: [CONFIRM_RING('warn')],
    popup: { text: 'Opening cell', color: 'warn', size: 'normal', duration: 1.2, rise: 12 },
  },
  'drop:prop-switch': {
    wobble: LANDING,
    rings: [CONFIRM_RING('info')],
    popup: { text: '{prop} {state}', color: 'info', size: 'small', duration: 1, rise: 12 },
  },
  'drop:prop-dispense': {
    wobble: LANDING,
    rings: [CONFIRM_RING('ok')],
    sparks: { ...DUST, count: [5, 8], colors: ['ok', 'warn', 'white'] },
    popup: { text: '+1 {item}', color: 'ok', size: 'normal', duration: 1.1, rise: 14 },
  },
  'drop:prop-use': {
    wobble: LANDING,
    rings: [CONFIRM_RING('ok')],
    popup: { text: 'Using {prop}', color: 'ok', size: 'small', duration: 1, rise: 12 },
  },
  'drop:prop-inspect': {
    wobble: LANDING,
    rings: [CONFIRM_RING('info')],
    popup: { text: 'Inspecting {prop}', color: 'info', size: 'small', duration: 1, rise: 12 },
  },
  'drop:prop-hazard': {
    wobble: LANDING,
    rings: [CONFIRM_RING('warn')],
    flash: { color: 'warn', duration: 0.5, blinks: 3 },
    popup: { text: 'Shock risk', color: 'warn', size: 'normal', duration: 1.2, rise: 12 },
  },
  /** Released somewhere that doesn't work: stamped where the player let go. */
  'drop:invalid': {
    mark: { shape: 'cross', color: 'danger', size: 7, duration: 0.6 },
    rings: [{ color: 'danger', radius: [3, 11], squash: 0.35, duration: 0.3, ease: 'outCubic' }],
    popup: { text: '{reason}', color: 'danger', size: 'small', duration: 1.3, rise: 8 },
  },
  /** ...and the actor springs back to where they were picked up. */
  'snap-back': {
    wobble: { stretch: -0.2, frequency: 4, duration: 0.4 },
    shake: { amount: 1.5, frequency: 16, duration: 0.25 },
    flash: { color: 'danger', duration: 0.3, blinks: 2 },
  },
  'drop:escaped': {
    wobble: LANDING,
    shake: { amount: 2, frequency: 12, duration: 0.4 },
    rings: [
      { color: 'danger', radius: [4, 26], squash: 0.35, duration: 0.5, ease: 'outCubic' },
      { color: 'danger', radius: [4, 18], squash: 0.35, duration: 0.5, delay: 0.12, ease: 'outCubic', alpha: 0.6 },
    ],
    sparks: { ...DUST, count: [6, 10], colors: ['danger', 'warn'] },
    popup: { text: 'Containment breach', color: 'danger', size: 'big', duration: 1.6, rise: 16 },
  },
  'drop:recontained': {
    wobble: LANDING,
    mark: { shape: 'check', color: 'ok', size: 9, duration: 0.9 },
    rings: [
      { color: 'ok', radius: [4, 28], squash: 0.35, duration: 0.55, ease: 'outCubic' },
      { color: 'white', radius: [4, 18], squash: 0.35, duration: 0.5, delay: 0.1, ease: 'outCubic', alpha: 0.7 },
    ],
    sparks: {
      count: [12, 18], colors: ['ok', 'info', 'white'], speed: [12, 46], up: [30, 80], gravity: 260, life: [0.5, 0.9], bounce: 0.35,
    },
    popup: { text: 'Contained', color: 'ok', size: 'big', duration: 1.6, rise: 16 },
  },
} satisfies Record<string, FeedbackCue>;

export type FeedbackCueId = keyof typeof FEEDBACK_CUES;

// --- Effect feel ---------------------------------------------------------------

/** Last share of a ring, mark or popup's life spent fading out. */
export const FADE_TAIL = 0.35;

/** Debris: how a burst scatters around the feet and what a floor bounce costs. */
export const SPARK_FEEL = {
  /** Spawn jitter either side of the feet, room px. */
  scatter: { x: 3, y: 1 },
  /** Share of sideways speed kept when a spark bounces. */
  bounceFriction: 0.6,
};

/** Floating text. Distances are screen px, times are seconds. */
export const POPUP_FEEL = {
  /** Gap between popups stacked on one actor, so simultaneous ones never overlap. */
  stack: 14,
  /** Margin kept between a popup and the edge of the visible camera. */
  edge: 2,
  /** Gap between the actor's head and the popup before it floats up. */
  baseLift: 6,
  /** Pop-in (scale) and fade-in (opacity) times. */
  popIn: 0.18,
  fadeIn: 0.06,
};

/** Marks pop in past their size (clamped to `maxScale` times it) over `popIn` seconds. */
export const MARK_FEEL = { popIn: 0.16, maxScale: 1.2 };

/** A tether's marching dots: gap between dots (room px), march speed (room px/s) and opacity. */
export const TETHER_FEEL = { spacing: 3, speed: 12, alpha: 0.9 };

// --- Reticles ------------------------------------------------------------------

/** Corner brackets drawn around actors. Padding is the gap between the sprite and the brackets. */
export interface ReticleSpec {
  color: FeedbackColor;
  alpha: number;
  /** Length of each bracket arm. */
  arm: number;
  padding: number;
  /** How quickly the brackets catch up with a moving target (higher is snappier). */
  glide: number;
  /** Acquiring a target: brackets start this far out and close in. */
  snap?: { from: number; duration: number; ease: EasingName };
  /** Seconds held at full opacity, then seconds spent fading out. Omit for persistent hover. */
  linger?: { hold: number; fade: number };
  /** Losing a target: brackets spread out to this padding and fade. */
  release?: { to: number; duration: number };
  /** Idle in-and-out pulse of the padding. */
  breathe?: { amount: number; period: number };
  /** Short ticks pointing in from the middle of each side (a crosshair). */
  ticks?: number;
  /** A faint line sweeping down the box, like a tracking scanner. */
  scan?: { period: number; alpha: number };
}

/** A new lock's brackets reach full opacity this many times faster than they close in. */
export const RETICLE_FADE_IN = 3;

export const RETICLES = {
  /** Under the pointer: thin, quiet, and it glides from person to person. */
  hover: { color: 'white', alpha: 0.55, arm: 2, padding: 2, glide: 22 },
  selected: {
    color: 'tint', alpha: 1, arm: 4, padding: 3, glide: 30,
    snap: { from: 12, duration: 0.3, ease: 'outBack' },
    linger: { hold: 0.35, fade: 0.3 },
    release: { to: 9, duration: 0.18 },
    breathe: { amount: 1, period: 1.4 },
  },
  /** Followed (whether or not also selected): a heavier lock with a crosshair and a scanner. */
  followed: {
    color: 'tint', alpha: 1, arm: 6, padding: 5, glide: 30,
    snap: { from: 24, duration: 0.42, ease: 'outCubic' },
    linger: { hold: 0.45, fade: 0.35 },
    release: { to: 14, duration: 0.24 },
    ticks: 3,
    scan: { period: 0.8, alpha: 0.3 },
  },
} satisfies Record<string, ReticleSpec>;

// --- Carrying ------------------------------------------------------------------

/** How a picked-up actor hangs from the pointer, and the preview of where they will land. */
export const CARRY_FEEL = {
  /** Height the sprite floats above its shadow while held. */
  lift: 4,
  liftIn: { duration: 0.16, ease: 'outBack' as EasingName },
  /** Stretch tall and thin when plucked off the floor, settling over liftIn. */
  stretch: 0.14,
  /** Share of that stretch taken off the sprite's width. */
  thinning: 0.6,
  /** Gentle idle hover bob. */
  bob: { amount: 1, period: 0.9 },
  /** Pendulum swing from the grab point: radians per (room px/s) of pointer speed, a spring settles it. */
  sway: {
    perSpeed: 0.0018, max: 0.24, stiffness: 240, damping: 15,
    /** How quickly the measured pointer speed catches up with each frame's raw speed, per second. */
    catchUp: 20,
    /** Fixed spring step in seconds, so uneven frames cannot destabilise the swing. */
    step: 1 / 240,
  },
  /** Landing preview at the resolved drop point. */
  preview: {
    radius: 6, squash: 0.4, pulse: { amount: 2, period: 0.8 },
    /** A smaller second ring inside the first: its radius is the first's over `divisor`, at `alpha` of its opacity. */
    inner: { divisor: 3, alpha: 0.6 },
    valid: 'ok' as FeedbackColor, invalid: 'danger' as FeedbackColor, alpha: 0.85,
    /** Dotted guide from the held actor to where they will actually go (a seat, a prop, a partner). */
    guide: { color: 'white' as FeedbackColor, alpha: 0.5, spacing: 3, speed: 10, minDistance: 4 },
    crossSize: 5,
  },
};

/** Safety limits. `maxStep` caps one frame's seconds so a stalled tab does not fast-forward every effect. */
export const FEEDBACK_LIMITS = { cues: 48, sparks: 240, popups: 8, maxStep: 0.1 };
