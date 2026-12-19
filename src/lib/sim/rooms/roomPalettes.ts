// Level palettes for room art. Artists paint the parts of a room that should follow its
// floor's colour scheme in a few fixed "key colours" (greys plus a magenta glow); the build
// swaps every key-coloured pixel for the matching colour of the room's palette. Any other
// colour (outlines, glass, screens, hand-painted rooms) is left exactly as painted.
// Key colours and palettes live in src/sim_assets/rooms/palettes.json; see
// docs/simulation/facility.md ("Level Palettes"). Browser-safe: no Node or DOM APIs.

import authored from '../../../sim_assets/rooms/palettes.json' with { type: 'json' };

export const PALETTES_FILE = 'src/sim_assets/rooms/palettes.json';

/** One tone ramp, lightest to darkest, plus a saturated accent for lit strips and screens. */
export const PALETTE_SLOTS = ['highlight', 'light', 'base', 'shade', 'dark', 'glow'] as const;
export type PaletteSlot = typeof PALETTE_SLOTS[number];

/** A colour as 0xRRGGBB. */
export type Rgb = number;
export type RoomPalette = Readonly<Record<PaletteSlot, Rgb>>;

/** `"palette": "own"` in room.json: the art is hand-coloured and never repainted. */
export const OWN_PALETTE = 'own';

/**
 * Pixels whose largest channel difference from a key colour is at most this, without
 * matching it exactly, are reported as mistakes: they look like keys but would not be swapped
 * (usually anti-aliasing, a colour profile, or a slip of the colour picker).
 */
export const NEAR_KEY_TOLERANCE = 8;

/**
 * How each missing slot is derived from "base", in OKLCH. Lighter tones drift toward warm
 * light and darker tones toward cool shadow (pixel-art hue shifting), so a palette needs only
 * one colour to look hand-picked. Shade and dark match the steps in the original level art
 * (about −0.12 and −0.25 lightness, losing some saturation); light tones mirror them.
 * lightness: added to OKLab L (0–1); chroma: multiplier; hueDrift: degrees toward warm (+) or cool (−).
 */
export const DERIVED_TONES = {
  highlight: { lightness: 0.14, chroma: 0.75, hueDrift: 8 },
  light: { lightness: 0.07, chroma: 0.9, hueDrift: 4 },
  shade: { lightness: -0.12, chroma: 0.85, hueDrift: -4 },
  dark: { lightness: -0.25, chroma: 0.65, hueDrift: -8 },
} as const satisfies Record<Exclude<PaletteSlot, 'base' | 'glow'>, { lightness: number; chroma: number; hueDrift: number }>;

/** Derived glow: lifted and saturated on base's hue (white for grey bases); vivid beats pale. */
export const DERIVED_GLOW = { lift: 0.15, minLightness: 0.78, minChroma: 0.15, chromaScale: 1.5 } as const;

const WARM_HUE = 85;
const COOL_HUE = 265;
/** Below this OKLCH chroma a colour reads as grey, so it has no meaningful hue to shift. */
const GREY_CHROMA = 0.02;

// ---- Colour helpers ----------------------------------------------------------------------

export const rgbOf = (r: number, g: number, b: number): Rgb => (r << 16) | (g << 8) | b;
export const channels = (rgb: Rgb): [number, number, number] => [(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255];
export const hex = (rgb: Rgb) => `#${rgb.toString(16).padStart(6, '0')}`;

export function parseHex(value: unknown, where: string): Rgb {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) {
    throw new Error(`${where} must be a colour like "#3a6252".`);
  }
  return Number.parseInt(value.slice(1), 16);
}

export interface Oklab { L: number; a: number; b: number }

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const toByte = (linear: number) => {
  const v = linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
};

export function toOklab(rgb: Rgb): Oklab {
  const [r, g, b] = channels(rgb).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

/** Linear sRGB, unclamped, so callers can tell whether a colour is displayable. */
function oklabToLinear({ L, a, b }: Oklab): [number, number, number] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (linear: number[]) => linear.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** OKLCH (hue in degrees) to sRGB, keeping lightness and hue and giving up chroma until it fits. */
export function fromOklch(L: number, C: number, h: number): Rgb {
  L = Math.min(1, Math.max(0, L));
  const at = (chroma: number) => oklabToLinear({
    L, a: chroma * Math.cos((h * Math.PI) / 180), b: chroma * Math.sin((h * Math.PI) / 180),
  });
  let linear = at(C);
  if (!inGamut(linear)) {
    let low = 0;
    let high = C;
    for (let step = 0; step < 24; step++) {
      const mid = (low + high) / 2;
      if (inGamut(at(mid))) low = mid;
      else high = mid;
    }
    linear = at(low);
  }
  const [r, g, b] = linear.map(toByte);
  return rgbOf(r, g, b);
}

export function toOklch(rgb: Rgb) {
  const { L, a, b } = toOklab(rgb);
  return { L, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}

/** Perceptual distance (OKLab ΔE). About 0.02 is barely visible on flat pixel art; 0.1 is obvious. */
export function colorDistance(a: Rgb, b: Rgb): number {
  const p = toOklab(a);
  const q = toOklab(b);
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
}

/** Rotates `hue` toward `target` by up to `degrees`, never past it. */
function driftHue(hue: number, target: number, degrees: number) {
  const gap = ((target - hue + 540) % 360) - 180;
  return (hue + Math.sign(gap) * Math.min(Math.abs(gap), degrees) + 360) % 360;
}

/** The colour of a missing slot, derived from a palette's base colour (see DERIVED_TONES). */
export function deriveTone(base: Rgb, slot: Exclude<PaletteSlot, 'base'>): Rgb {
  const { L, C, h } = toOklch(base);
  const grey = C < GREY_CHROMA;
  if (slot === 'glow') {
    const chroma = grey ? 0 : Math.max(C * DERIVED_GLOW.chromaScale, DERIVED_GLOW.minChroma);
    return fromOklch(Math.max(L + DERIVED_GLOW.lift, DERIVED_GLOW.minLightness), chroma, h);
  }
  const tone = DERIVED_TONES[slot];
  const hue = grey ? h : driftHue(h, tone.hueDrift > 0 ? WARM_HUE : COOL_HUE, Math.abs(tone.hueDrift));
  return fromOklch(L + tone.lightness, C * tone.chroma, hue);
}

// ---- palettes.json -------------------------------------------------------------------------

export interface PaletteBook {
  /** The exact colours artists paint with; each is swapped for the same slot of a palette. */
  keys: RoomPalette;
  /** Palettes by name. Rooms use "level-<n>" for their level unless room.json names another. */
  palettes: ReadonlyMap<string, RoomPalette>;
}

/** Largest per-channel difference between two colours. */
export function channelDistance(a: Rgb, b: Rgb) {
  const p = channels(a);
  const q = channels(b);
  return Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2]));
}

function readSlots(raw: unknown, where: string, complete: boolean): Partial<Record<PaletteSlot, Rgb>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${where} must be an object of slot colours (${PALETTE_SLOTS.join(', ')}).`);
  }
  const slots: Partial<Record<PaletteSlot, Rgb>> = {};
  for (const [slot, value] of Object.entries(raw)) {
    if (!(PALETTE_SLOTS as readonly string[]).includes(slot)) {
      throw new Error(`${where}: unknown slot "${slot}". Slots are: ${PALETTE_SLOTS.join(', ')}.`);
    }
    slots[slot as PaletteSlot] = parseHex(value, `${where}.${slot}`);
  }
  const missing = PALETTE_SLOTS.filter((slot) => slots[slot] === undefined);
  if (complete && missing.length) throw new Error(`${where} is missing: ${missing.join(', ')}.`);
  if (slots.base === undefined) throw new Error(`${where} needs at least "base"; other slots are derived from it.`);
  return slots;
}

/** Validates palettes.json and fills every palette's missing slots from its base colour. */
export function parsePalettes(data: unknown): PaletteBook {
  const where = PALETTES_FILE;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${where} must be an object with "keys" and "palettes".`);
  }
  const { keys: rawKeys, palettes: rawPalettes, ...extra } = data as Record<string, unknown>;
  const unknown = Object.keys(extra).filter((key) => !key.startsWith('$'));
  if (unknown.length) throw new Error(`${where}: unknown top-level ${unknown.map((key) => `"${key}"`).join(', ')}; use "keys" and "palettes".`);

  const keys = readSlots(rawKeys, `${where}: "keys"`, true) as RoomPalette;
  for (const [i, a] of PALETTE_SLOTS.entries()) {
    for (const b of PALETTE_SLOTS.slice(i + 1)) {
      if (channelDistance(keys[a], keys[b]) <= NEAR_KEY_TOLERANCE * 2) {
        throw new Error(`${where}: key colours "${a}" and "${b}" are too similar to tell apart reliably.`);
      }
    }
  }

  if (!rawPalettes || typeof rawPalettes !== 'object' || Array.isArray(rawPalettes)) {
    throw new Error(`${where}: "palettes" must be an object of named palettes, e.g. { "level-1": { "base": "#717d86" } }.`);
  }
  const palettes = new Map<string, RoomPalette>();
  for (const [name, raw] of Object.entries(rawPalettes)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name === OWN_PALETTE) {
      throw new Error(`${where}: palette name "${name}" must be kebab-case and not "${OWN_PALETTE}".`);
    }
    const given = readSlots(raw, `${where}: palette "${name}"`, false);
    const base = given.base!;
    const palette = Object.fromEntries(PALETTE_SLOTS.map((slot) =>
      [slot, given[slot] ?? (slot === 'base' ? base : deriveTone(base, slot))])) as Record<PaletteSlot, Rgb>;
    palettes.set(name, Object.freeze(palette));
  }
  return { keys: Object.freeze({ ...keys }), palettes };
}

export const PALETTE_BOOK: PaletteBook = parsePalettes(authored);
export const KEY_COLORS = PALETTE_BOOK.keys;
export const ROOM_PALETTES = PALETTE_BOOK.palettes;

/** The palette a room uses when room.json does not name one. */
export const levelPaletteName = (level: number) => `level-${level}`;

/**
 * Reads room.json's optional "palette": omitted means the room's level palette, "own" means
 * hand-coloured (null), anything else must name a palette in palettes.json.
 */
export function roomPaletteChoice(raw: unknown, level: number, where: string, book = PALETTE_BOOK): string | null {
  if (raw === undefined) return levelPaletteName(level);
  if (raw === OWN_PALETTE) return null;
  if (typeof raw !== 'string' || !book.palettes.has(raw)) {
    const names = [...book.palettes.keys(), OWN_PALETTE].map((name) => `"${name}"`).join(', ');
    throw new Error(`${where}: "palette" must be one of ${names} (palettes live in ${PALETTES_FILE}).`);
  }
  return raw;
}

// ---- Pixels --------------------------------------------------------------------------------

type Pixels = { length: number; [index: number]: number };

/** Key colour → palette colour. */
export function paletteSwap(palette: RoomPalette, keys = KEY_COLORS): ReadonlyMap<Rgb, Rgb> {
  return new Map(PALETTE_SLOTS.map((slot) => [keys[slot], palette[slot]]));
}

/** Repaints key-coloured RGBA pixels in place, keeping their alpha. Returns how many changed. */
export function paintPixels(rgba: Pixels, swap: ReadonlyMap<Rgb, Rgb>): number {
  let painted = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    const to = swap.get(rgbOf(rgba[i], rgba[i + 1], rgba[i + 2]));
    if (to === undefined) continue;
    rgba[i] = (to >> 16) & 255;
    rgba[i + 1] = (to >> 8) & 255;
    rgba[i + 2] = to & 255;
    painted++;
  }
  return painted;
}

export interface NearKeyColor {
  /** The key colour it is mistaken for. */
  slot: PaletteSlot;
  color: Rgb;
  /** First pixel with this colour, reading rows top to bottom. */
  x: number;
  y: number;
  count: number;
}

export interface KeyColorScan {
  /** Visible pixels painted in each key colour. */
  keyed: Record<PaletteSlot, number>;
  /** Visible pixels that are almost, but not exactly, a key colour. */
  nearMisses: NearKeyColor[];
}

/** Counts key-coloured pixels and finds near-misses in RGBA pixels `width` wide. */
export function scanKeyColors(rgba: Pixels, width: number, keys = KEY_COLORS): KeyColorScan {
  const keyed = Object.fromEntries(PALETTE_SLOTS.map((slot) => [slot, 0])) as Record<PaletteSlot, number>;
  // Room art has a handful of colours, so classify each distinct colour once.
  const verdicts = new Map<Rgb, { slot: PaletteSlot; exact: boolean } | null>();
  const nearMisses = new Map<Rgb, NearKeyColor>();
  for (let i = 0; i < rgba.length; i += 4) {
    if (!rgba[i + 3]) continue;
    const color = rgbOf(rgba[i], rgba[i + 1], rgba[i + 2]);
    let verdict = verdicts.get(color);
    if (verdict === undefined) {
      const slot = PALETTE_SLOTS.find((candidate) => channelDistance(color, keys[candidate]) <= NEAR_KEY_TOLERANCE);
      verdict = slot ? { slot, exact: keys[slot] === color } : null;
      verdicts.set(color, verdict);
    }
    if (!verdict) continue;
    if (verdict.exact) {
      keyed[verdict.slot]++;
      continue;
    }
    const miss = nearMisses.get(color);
    if (miss) miss.count++;
    else {
      const pixel = i / 4;
      nearMisses.set(color, { slot: verdict.slot, color, x: pixel % width, y: Math.floor(pixel / width), count: 1 });
    }
  }
  return { keyed, nearMisses: [...nearMisses.values()] };
}

/** The slot whose palette colour is closest to `color`, with its OKLab distance. */
export function nearestSlot(color: Rgb, palette: RoomPalette): { slot: PaletteSlot; distance: number } {
  let best = { slot: PALETTE_SLOTS[0] as PaletteSlot, distance: Infinity };
  for (const slot of PALETTE_SLOTS) {
    const distance = colorDistance(color, palette[slot]);
    if (distance < best.distance) best = { slot, distance };
  }
  return best;
}
