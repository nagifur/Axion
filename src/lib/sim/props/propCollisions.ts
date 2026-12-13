// Floor collision areas for prop types. Authored visually with the debug editor's
// collision mode and saved in src/sim_assets/props/collisions.json; a type without an entry blocks
// nothing. Areas are whole pixels relative to the unflipped displayed frame, like seats.

import authored from '../../../sim_assets/props/collisions.json' with { type: 'json' };
import type { Rect } from '../rooms/navMap.ts';

export type CollisionAreas = readonly Readonly<Rect>[];

export const COLLISIONS_FILE = 'src/sim_assets/props/collisions.json';
/** Dev-server endpoint that writes COLLISIONS_FILE; see propCollisionsDevSave.ts. */
export const COLLISIONS_SAVE_PATH = '/__axion/prop-collisions';

const NONE: CollisionAreas = Object.freeze([]);

function checkedArea(area: unknown, where: string): Readonly<Rect> {
  const { x, y, w, h } = (area && typeof area === 'object' ? area : {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(w) || !Number.isSafeInteger(h) ||
    (x as number) < 0 || (y as number) < 0 || (w as number) <= 0 || (h as number) <= 0) {
    throw new Error(`${where}: collision areas need whole-pixel x and y of at least 0 and a positive w and h.`);
  }
  return Object.freeze({ x: x as number, y: y as number, w: w as number, h: h as number });
}

const checkedCollisionAreas = (areas: readonly unknown[], where: string): CollisionAreas =>
  Object.freeze(areas.map((area, index) => checkedArea(area, `${where}[${index}]`)));

/** Validates collisions.json data: an object of prop types, each with a list of areas. */
export function parseCollisions(data: unknown): Map<string, CollisionAreas> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${COLLISIONS_FILE} must be an object keyed by prop type.`);
  }
  const collisions = new Map<string, CollisionAreas>();
  for (const [type, areas] of Object.entries(data)) {
    if (!Array.isArray(areas)) throw new Error(`${COLLISIONS_FILE}: "${type}" must be a list of areas.`);
    if (areas.length) collisions.set(type, checkedCollisionAreas(areas, `${COLLISIONS_FILE}: "${type}"`));
  }
  return collisions;
}

/** The file's layout: types in alphabetical order, one area per line, types without areas left out. */
export function formatCollisions(collisions: ReadonlyMap<string, CollisionAreas>): string {
  const types = [...collisions.keys()].filter((type) => collisions.get(type)?.length).sort();
  if (!types.length) return '{}\n';
  const entries = types.map((type) => {
    const areas = collisions.get(type)!.map(({ x, y, w, h }) => `    { "x": ${x}, "y": ${y}, "w": ${w}, "h": ${h} }`);
    return `  ${JSON.stringify(type)}: [\n${areas.join(',\n')}\n  ]`;
  });
  return `{\n${entries.join(',\n')}\n}\n`;
}

/** The same area on the mirrored frame. Mirroring twice gives back the original area. */
export function mirrorArea(area: Rect, frameWidth: number): Rect {
  return { x: frameWidth - area.x - area.w, y: area.y, w: area.w, h: area.h };
}

export function sameCollisionAreas(a: CollisionAreas, b: CollisionAreas): boolean {
  return a.length === b.length &&
    a.every((area, index) => area.x === b[index].x && area.y === b[index].y && area.w === b[index].w && area.h === b[index].h);
}

/**
 * The collision of every prop type: what the file says, plus live editor changes. Props read it on
 * demand, so an edit applies to every prop of that type at once; rooms pick it up when their
 * layout is rebuilt (Room.setProps).
 */
export class PropCollisionRegistry {
  private saved: Map<string, CollisionAreas>;
  private readonly current: Map<string, CollisionAreas>;

  constructor(saved: ReadonlyMap<string, CollisionAreas> = new Map()) {
    this.saved = new Map(saved);
    this.current = new Map(saved);
  }

  of(type: string): CollisionAreas {
    return this.current.get(type) ?? NONE;
  }

  /** Replaces a type's collision. Throws, changing nothing, if any area is invalid. */
  set(type: string, areas: readonly Rect[]) {
    const collision = checkedCollisionAreas(areas, `Collision of "${type}"`);
    if (collision.length) this.current.set(type, collision);
    else this.current.delete(type);
  }

  /** Back to the collision in the file. */
  revert(type: string) {
    this.set(type, this.savedOf(type));
  }

  /** The collision as collisions.json has it (or had it when last saved). */
  savedOf(type: string): CollisionAreas {
    return this.saved.get(type) ?? NONE;
  }

  isEdited(type?: string): boolean {
    if (type !== undefined) return !sameCollisionAreas(this.of(type), this.savedOf(type));
    return formatCollisions(this.current) !== formatCollisions(this.saved);
  }

  /** The whole collisions.json, including unsaved changes. */
  serialize(): string {
    return formatCollisions(this.current);
  }

  /**
   * collisions.json now holds `saved` (by default, the live collisions). Pass what was actually
   * written, so edits made while a save was in flight stay marked as unsaved.
   */
  markSaved(saved: ReadonlyMap<string, CollisionAreas> = this.current) {
    this.saved = new Map(saved);
  }
}

export const PROP_COLLISIONS = new PropCollisionRegistry(parseCollisions(authored));
