// Floor collision ("footprints") for prop types. Authored visually with the debug editor's
// collision mode and saved in src/sim_assets/props/footprints.json; a type without an entry blocks
// nothing. Areas are whole pixels relative to the unflipped displayed frame, like seats.

import authored from '../../sim_assets/props/footprints.json' with { type: 'json' };
import type { Rect } from './navMap.ts';

export type Footprint = readonly Readonly<Rect>[];

export const FOOTPRINTS_FILE = 'src/sim_assets/props/footprints.json';
/** Dev-server endpoint that writes FOOTPRINTS_FILE; see propFootprintsDevSave.ts. */
export const FOOTPRINTS_SAVE_PATH = '/__axion/prop-footprints';

const NONE: Footprint = Object.freeze([]);

function checkedArea(area: unknown, where: string): Readonly<Rect> {
  const { x, y, w, h } = (area && typeof area === 'object' ? area : {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) ||
    (x as number) < 0 || (y as number) < 0 || (w as number) <= 0 || (h as number) <= 0) {
    throw new Error(`${where}: footprint areas need whole-pixel x and y of at least 0 and a positive w and h.`);
  }
  return Object.freeze({ x: x as number, y: y as number, w: w as number, h: h as number });
}

const checkedFootprint = (areas: readonly unknown[], where: string): Footprint =>
  Object.freeze(areas.map((area, index) => checkedArea(area, `${where}[${index}]`)));

/** Validates footprints.json data: an object of prop types, each with a list of areas. */
export function parseFootprints(data: unknown): Map<string, Footprint> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${FOOTPRINTS_FILE} must be an object keyed by prop type.`);
  }
  const footprints = new Map<string, Footprint>();
  for (const [type, areas] of Object.entries(data)) {
    if (!Array.isArray(areas)) throw new Error(`${FOOTPRINTS_FILE}: "${type}" must be a list of areas.`);
    if (areas.length) footprints.set(type, checkedFootprint(areas, `${FOOTPRINTS_FILE}: "${type}"`));
  }
  return footprints;
}

/** The file's layout: types in alphabetical order, one area per line, types without areas left out. */
export function formatFootprints(footprints: ReadonlyMap<string, Footprint>): string {
  const types = [...footprints.keys()].filter((type) => footprints.get(type)?.length).sort();
  if (!types.length) return '{}\n';
  const entries = types.map((type) => {
    const areas = footprints.get(type)!.map(({ x, y, w, h }) => `    { "x": ${x}, "y": ${y}, "w": ${w}, "h": ${h} }`);
    return `  ${JSON.stringify(type)}: [\n${areas.join(',\n')}\n  ]`;
  });
  return `{\n${entries.join(',\n')}\n}\n`;
}

/** The same area on the mirrored frame. Mirroring twice gives back the original area. */
export function mirrorArea(area: Rect, frameWidth: number): Rect {
  return { x: frameWidth - area.x - area.w, y: area.y, w: area.w, h: area.h };
}

export function sameFootprint(a: Footprint, b: Footprint): boolean {
  return a.length === b.length &&
    a.every((area, index) => area.x === b[index].x && area.y === b[index].y && area.w === b[index].w && area.h === b[index].h);
}

/**
 * The footprint of every prop type: what the file says, plus live editor changes. Props read it on
 * demand, so an edit applies to every prop of that type at once; rooms pick it up when their
 * layout is rebuilt (Room.setProps).
 */
export class FootprintRegistry {
  private saved: Map<string, Footprint>;
  private readonly current: Map<string, Footprint>;

  constructor(saved: ReadonlyMap<string, Footprint> = new Map()) {
    this.saved = new Map(saved);
    this.current = new Map(saved);
  }

  of(type: string): Footprint {
    return this.current.get(type) ?? NONE;
  }

  /** Replaces a type's footprint. Throws, changing nothing, if any area is invalid. */
  set(type: string, areas: readonly Rect[]) {
    const footprint = checkedFootprint(areas, `Footprint of "${type}"`);
    if (footprint.length) this.current.set(type, footprint);
    else this.current.delete(type);
  }

  /** Back to the footprint in the file. */
  revert(type: string) {
    this.set(type, this.savedOf(type));
  }

  /** The footprint as footprints.json has it (or had it when last saved). */
  savedOf(type: string): Footprint {
    return this.saved.get(type) ?? NONE;
  }

  isEdited(type?: string): boolean {
    if (type !== undefined) return !sameFootprint(this.of(type), this.savedOf(type));
    return formatFootprints(this.current) !== formatFootprints(this.saved);
  }

  /** The whole footprints.json, including unsaved changes. */
  serialize(): string {
    return formatFootprints(this.current);
  }

  /**
   * footprints.json now holds `saved` (by default, the live footprints). Pass what was actually
   * written, so edits made while a save was in flight stay marked as unsaved.
   */
  markSaved(saved: ReadonlyMap<string, Footprint> = this.current) {
    this.saved = new Map(saved);
  }
}

export const PROP_FOOTPRINTS = new FootprintRegistry(parseFootprints(authored));
