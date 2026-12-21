import type { DoorSide, Point, Rect } from '../rooms/navMap.ts';
import { PROP_BREAK_CHANCE } from '../props/propBreakage.ts';
import { chance } from '../random.ts';
import type { PropSheetImage } from '../props/propSprites.ts';
import { StatusEffects } from '../actors/statusEffects.ts';

/** An optional physical door attached to a painted passage. */
export interface DoorConfig {
  clearance: number;
  big?: boolean;
  style?: DoorStyle;
  cell?: boolean;
  artSide?: 'west' | 'east';
  offset?: Point;
  panelOffset?: Point;
}

export const DOOR_STYLES = {
  heavy_containment: {
    asset: 'door_heavy_containment',
    sides: ['north'],
    crop: { x: 18, y: 20, w: 60, h: 61 },
    slide: 'up',
    panel: {
      asset: 'door_panel_small', integrated: false,
      crop: { x: 43, y: 36, w: 11, h: 17 }, unlockedY: 38,
      indicator: { x: 5.5, y: 5 },
    },
  },
  public_restroom: {
    asset: 'door_public_restroom',
    sides: ['north', 'south'],
    crop: { x: 26, y: 14, w: 46, h: 69 },
    slide: 'left',
    panel: {
      asset: 'door_public_restroom', integrated: true,
      crop: { x: 51, y: 40, w: 11, h: 17 }, unlockedY: 42,
      indicator: { x: 5.5, y: 5 },
    },
  },
} as const;

export type DoorStyle = keyof typeof DOOR_STYLES;

export function isDoorStyle(value: unknown): value is DoorStyle {
  return typeof value === 'string' && Object.hasOwn(DOOR_STYLES, value);
}

export interface DoorAppearance {
  clearance: number;
  big: boolean;
  style?: DoorStyle;
  /** Wall whose slope the artwork is drawn for; differs from the door's side on mirrored walls. */
  artSide: DoorSide;
  asset: string;
  panelAsset: string;
  x: number;
  y: number;
  panel: Point;
  panelFlip: boolean;
}

export const PASSAGE_DOOR_SECONDS = 0.7;
export const BIG_PASSAGE_DOOR_SECONDS = 2;
export const PASSAGE_DOOR_HOLD_SECONDS = 1.5;
export const PASSAGE_DOOR_RANGE = 40;
export const DOOR_PANEL_FRAME_SECONDS = 0.6;

const angled = (side: DoorSide) => side === 'west' || side === 'east';

const DOOR_LAYOUTS = {
  normal: {
    cellSize: 96,
    straight: { x: 26, y: 14, w: 46, h: 69 },
    angled: { x: 35, y: 0, w: 26, h: 96 },
  },
  big: {
    cellSize: 192,
    straight: { x: 52, y: 28, w: 92, h: 138 },
    angled: { x: 53, y: 22, w: 86, h: 160 },
  },
} as const;

export function passageDoorLayout(side: DoorSide, big = false, style?: DoorStyle): { cellSize: number; crop: Rect } {
  if (style) return { cellSize: 96, crop: DOOR_STYLES[style].crop };
  const layout = big ? DOOR_LAYOUTS.big : DOOR_LAYOUTS.normal;
  return { cellSize: layout.cellSize, crop: angled(side) ? layout.angled : layout.straight };
}

export const passageDoorAsset = (clearance: number, side: DoorSide, big = false, style?: DoorStyle) =>
  style ? DOOR_STYLES[style].asset
    : `${big ? 'big_' : ''}door_${angled(side) ? 'angle_' : ''}level${clearance}${side === 'east' ? '_east' : ''}`;
export const passagePanelAsset = (side: DoorSide, style?: DoorStyle) =>
  style ? DOOR_STYLES[style].panel.asset : `door_panel${angled(side) ? '_angle' : ''}`;

export function passageDoorSlide(open: number, frame: Rect, style?: DoorStyle): Point {
  return style && DOOR_STYLES[style].slide === 'left'
    ? { x: -Math.round(open * frame.w), y: 0 }
    : { x: 0, y: -Math.round(open * frame.h) };
}

export function passageDoorFrame(side: DoorSide, broken = false, big = false, style?: DoorStyle): Rect {
  const { cellSize, crop } = passageDoorLayout(side, big, style);
  return { ...crop, y: crop.y + (broken ? 2 * cellSize : 0) };
}

export function passagePanelFrame(side: DoorSide, unlocked: boolean, time: number, broken = false, image?: PropSheetImage, style?: DoorStyle): Rect {
  const columns = broken ? image?.propCells?.[2]?.flatMap((populated, column) => populated ? [column] : []) ?? [0] : [0, 1];
  if (!columns.length) throw new Error('Passage panel is missing broken artwork.');
  const column = columns[Math.floor(time / DOOR_PANEL_FRAME_SECONDS) % columns.length];
  const row = broken ? 2 : unlocked ? 3 : 0;
  if (style) {
    const { crop, unlockedY } = DOOR_STYLES[style].panel;
    return { ...crop, x: crop.x + column * 96, y: row * 96 + (row === 3 ? unlockedY : crop.y) };
  }
  return angled(side)
    ? { x: 39 + column * 96, y: row * 96, w: 17, h: 84 }
    : { x: 39 + column * 96, y: row * 96 + 14, w: 20, h: 69 };
}

export function isPassageDoorAsset(asset: string): boolean {
  return /^(?:big_)?door_(?:level\d+|angle_level\d+(?:_east)?)$/.test(asset) ||
    Object.values(DOOR_STYLES).some((style) => asset === style.asset || asset === style.panel.asset) ||
    asset === 'door_panel' || asset === 'door_panel_angle';
}

/** Align the assembly with the nav opening, including built-in or wall-mounted panels. */
export function doorAppearance(side: DoorSide, bounds: Rect, config: DoorConfig): DoorAppearance {
  const artSide = config.artSide ?? side;
  const door = passageDoorFrame(artSide, false, config.big, config.style);
  const panel = passagePanelFrame(artSide, false, 0, false, undefined, config.style);
  const x = Math.round(bounds.x + (bounds.w - door.w) / 2) + (config.offset?.x ?? 0);
  const y = bounds.y + bounds.h - door.h + (config.offset?.y ?? 0);
  const gap = 3;
  const styledPanel = config.style && DOOR_STYLES[config.style].panel;
  const integrated = styledPanel && styledPanel.integrated;
  const panelX = integrated ? x + panel.x - door.x : artSide === 'south' ? x - panel.w - gap : x + door.w + gap;
  // The side walls slope in opposite directions, one pixel per horizontal pixel.
  const wallOffsetY = artSide === 'west' ? -door.w - gap - 1 : artSide === 'east' ? panel.w + gap - 1 : 0;
  const panelY = integrated ? y + panel.y - door.y : config.style
    ? y + Math.round((door.h - panel.h) / 2)
    : y + door.h - panel.h + wallOffsetY;
  return {
    clearance: config.clearance,
    big: config.big ?? false,
    ...(config.style ? { style: config.style } : {}),
    artSide,
    asset: passageDoorAsset(config.clearance, artSide, config.big, config.style),
    panelAsset: passagePanelAsset(artSide, config.style),
    x, y,
    panel: { x: panelX + (config.panelOffset?.x ?? 0), y: panelY + (config.panelOffset?.y ?? 0) },
    panelFlip: !integrated && artSide === 'east',
  };
}

export type PassagePart = 'door' | 'panel';

/** Room-pixel boxes of a passage's door and panel artwork. */
export function passagePartBounds(side: DoorSide, art: DoorAppearance, open = 0): Record<PassagePart, Rect> {
  const door = passageDoorFrame(side, false, art.big, art.style);
  const panel = passagePanelFrame(side, false, 0, false, undefined, art.style);
  const integrated = art.style && DOOR_STYLES[art.style].panel.integrated;
  const slide = integrated ? passageDoorSlide(open, door, art.style) : { x: 0, y: 0 };
  const panelX = art.panel.x + slide.x;
  const visibleX = integrated ? Math.max(art.x, panelX) : panelX;
  return {
    door: { x: art.x, y: art.y, w: door.w, h: door.h },
    panel: { x: visibleX, y: art.panel.y + slide.y, w: Math.max(0, panel.w - (visibleX - panelX)), h: panel.h },
  };
}

/** Shared by both camera views of the same physical door. */
export class PassageDoor {
  readonly clearance: number;
  readonly motionSeconds: number;
  /** 0 = closed, 1 = fully open. */
  open = 0;
  unlocked = false;
  readonly statuses = new StatusEffects({ kind: 'door', entity: this }, (id, active) => {
    if (id !== 'broken' || !active) return;
    this.open = 0;
    this.unlocked = false;
    this.hold = 0;
  });
  readonly panelStatuses = new StatusEffects({ kind: 'panel', entity: this }, (id, active) => {
    if (id !== 'broken') return;
    if (active) this.unlocked = false;
    else this.hold = 0;
  });
  private hold = 0;
  private powerSource: () => boolean = () => true;
  private readonly openOverrides = new Set<object>();

  get forcedOpen(): boolean {
    return this.openOverrides.size > 0;
  }

  forceOpen(owner: object) {
    this.openOverrides.add(owner);
    this.unlocked = true;
  }

  releaseOpen(owner: object) {
    this.openOverrides.delete(owner);
    if (this.forcedOpen) return;
    this.hold = 0;
    this.unlocked = false;
    if (this.broken) this.open = 0;
  }

  setPowerSource(source: () => boolean) {
    this.powerSource = source;
  }

  get powered(): boolean {
    return this.powerSource();
  }

  constructor(clearance: number, big = false) {
    this.clearance = clearance;
    this.motionSeconds = big ? BIG_PASSAGE_DOOR_SECONDS : PASSAGE_DOOR_SECONDS;
  }

  get broken(): boolean {
    return this.statuses.has('broken');
  }

  set broken(broken: boolean) {
    if (broken) this.break();
    else this.repair();
  }

  get panelBroken(): boolean {
    return this.panelStatuses.has('broken');
  }

  set panelBroken(broken: boolean) {
    if (broken) this.breakPanel();
    else this.repairPanel();
  }

  get passable(): boolean {
    return this.passableAt(0.5);
  }

  passableAt(opening: number): boolean {
    return (!this.broken || this.forcedOpen) && this.open >= opening;
  }

  get blocked(): boolean {
    return (this.broken && !this.forcedOpen) || ((this.panelBroken || !this.powered) && !this.passable);
  }

  get stuckOpen(): boolean {
    return (this.forcedOpen || this.panelBroken || !this.powered) && this.passable;
  }

  /** The leaf is intact but its controls are dead, so it stays wherever it is pushed. */
  get jammed(): boolean {
    return !this.broken && !this.forcedOpen && (this.panelBroken || !this.powered);
  }

  /** Manually hauls a jammed door further open; it then stays stuck open until repaired or powered. */
  pry(amount: number): boolean {
    if (!this.jammed || this.open >= 1) return false;
    this.open = Math.min(1, this.open + Math.max(0, amount));
    return true;
  }

  break(): boolean {
    return !this.broken && this.statuses.apply('broken');
  }

  breakPanel(): boolean {
    return !this.panelBroken && this.panelStatuses.apply('broken');
  }

  repair(): boolean {
    return this.statuses.remove('broken');
  }

  repairPanel(): boolean {
    return this.panelStatuses.remove('broken');
  }

  isBroken(part: PassagePart): boolean {
    return part === 'door' ? this.broken : this.panelBroken;
  }

  /** Breaks or repairs one component, e.g. from the debug editor. */
  setBroken(part: PassagePart, broken: boolean): boolean {
    if (part === 'door') return broken ? this.break() : this.repair();
    return broken ? this.breakPanel() : this.repairPanel();
  }

  /** One roll per working component when an authorized agent approaches. */
  breakOnUse(): ('door' | 'panel')[] {
    if (this.forcedOpen || !this.powered || this.broken || this.panelBroken) return [];
    const broken: ('door' | 'panel')[] = [];
    if (chance(PROP_BREAK_CHANCE) && this.breakPanel()) broken.push('panel');
    if (chance(PROP_BREAK_CHANCE) && this.break()) broken.push('door');
    return broken;
  }

  /** `occupied`: someone is in the doorway, so it must not close on them (but they don't open it). */
  update(authorizedNearby: boolean, dt: number, occupied = false) {
    // Overrides hold even damaged doors open; the damage remains once released.
    if (this.forcedOpen) {
      this.open = Math.min(1, this.open + Math.max(0, dt) / this.motionSeconds);
      this.unlocked = true;
      return;
    }
    if (!this.powered) {
      this.unlocked = false;
      this.hold = 0;
      return;
    }
    if (this.broken || this.panelBroken) return;
    const elapsed = Math.max(0, dt);
    if (authorizedNearby) {
      this.hold = PASSAGE_DOOR_HOLD_SECONDS;
      this.unlocked = true;
      this.open = Math.min(1, this.open + elapsed / this.motionSeconds);
      return;
    }
    const held = Math.min(this.hold, elapsed);
    this.hold -= held;
    this.open = Math.min(1, this.open + held / this.motionSeconds);
    this.unlocked = this.hold > 0;
    if (!occupied) this.open = Math.max(0, this.open - (elapsed - held) / this.motionSeconds);
  }
}
