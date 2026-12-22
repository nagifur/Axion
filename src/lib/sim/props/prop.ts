// A prop placed in a room, with state that can change while the simulation runs
// (lights switching on and off, furniture breaking). room.json only stores how it starts.

import type { Facing } from '../rendering/characterSprites.ts';
import { propTypeOf, type PropSide, type PropType, type Seat } from './propTypes.ts';
import type { PropLook } from './propSprites.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { Rect } from '../rooms/navMap.ts';
import { chance, range } from '../random.ts';
import { StatusEffects } from '../actors/statusEffects.ts';
import type { LevelPower } from '../events/levelState.ts';
import type { VoreActor } from '../vore/vore.ts';
import { CREATURE_CARE } from '../actors/creatureCareTuning.ts';
import { mirrorArea, PROP_COLLISIONS } from './propCollisions.ts';
import { Item } from '../items/item.ts';

export interface PropState {
  /** Switched on. Only used by switchable props. */
  on: boolean;
  broken: boolean;
}

/** How a prop starts unless room.json says otherwise. */
export const DEFAULT_PROP_STATE: Readonly<PropState> = { on: true, broken: false };
export type PropLayer = 'scene' | 'foreground';

export function isPropLayer(value: unknown): value is PropLayer {
  return value === 'scene' || value === 'foreground';
}

const DEFAULT_STOCK_CAPACITY = 12;
const INTERACTION_GAP = 4;
const INTERACTION_SNAP_DISTANCE = 16;
const FLIPPED_FACING: Record<Facing, Facing> = { left: 'right', right: 'left', front: 'front', back: 'back' };

/**
 * Old-fluorescent flicker: every working light has a small chance per second to strobe
 * on and off for a short burst, in irregular phases. Visual only (see Prop.flickerOff).
 */
export const LIGHT_FLICKER = {
  /** Chance per second that a lit light starts a flicker burst. */
  chance: 1 / 120,
  /** How long one burst lasts, in seconds. */
  duration: { min: 0.5, max: 2 },
  /** How long each dark or bright phase within a burst lasts, in seconds. */
  phase: { min: 0.04, max: 0.16 },
} as const;

/** A prop as room.json places it. */
export interface PlacedProp {
  type: string;
  asset: string;
  x: number;
  y: number;
  w: number;
  h: number;
  flip: boolean;
  /** Scene depth sorting by default; foreground props draw above all room foregrounds. */
  layer?: PropLayer;
  /** Optional interaction-side override, relative to the unflipped artwork. */
  interactionSide?: PropSide;
  /** Visible artwork relative to the unflipped frame. Not written to room.json. */
  artBounds?: Rect;
  /** Asset-derived power switch for sheets with an off row. Not written to room.json. */
  switchable?: boolean;
  /** Asset-derived broken artwork, including for types without their own entry. */
  brokenLook?: boolean;
  /** Starting state, only where it differs from DEFAULT_PROP_STATE. */
  start?: Partial<PropState>;
}

/** A frame-relative area (authored on the unflipped artwork) in room coordinates. */
export function placeFrameArea(prop: PlacedProp, area: Rect): Rect {
  const placed = prop.flip ? mirrorArea(area, prop.w) : area;
  return { x: prop.x + placed.x, y: prop.y + placed.y, w: placed.w, h: placed.h };
}

/** Inverse of placeFrameArea: a room area as frame-relative, unflipped coordinates. */
export function frameAreaOf(prop: PlacedProp, area: Rect): Rect {
  const local = { x: area.x - prop.x, y: area.y - prop.y, w: area.w, h: area.h };
  return prop.flip ? mirrorArea(local, prop.w) : local;
}

/** Visible bounds in room coordinates, with frame padding and mirroring accounted for. */
export function propBounds(prop: PlacedProp): Rect {
  return placeFrameArea(prop, prop.artBounds ?? { x: 0, y: 0, w: prop.w, h: prop.h });
}

function depthLine(prop: PlacedProp): PropType['depthLine'] {
  const line = propTypeOf(prop.type).depthLine;
  if (line && ![line.from.x, line.from.y, line.to.x, line.to.y].every(Number.isFinite)) {
    throw new Error(`${prop.type}: depthLine endpoints must have finite coordinates.`);
  }
  if (line && line.from.x === line.to.x) {
    throw new Error(`${prop.type}: depthLine endpoints must have different x coordinates.`);
  }
  return line;
}

/** Frontmost depth used for seated occupants and emitted particles. */
export function propDepth(prop: PlacedProp): number {
  const bounds = propBounds(prop);
  const line = depthLine(prop);
  return line
    ? Math.max(bounds.y + bounds.h, prop.y + line.from.y, prop.y + line.to.y)
    : bounds.y + bounds.h;
}

/** Floor depth at a screen x coordinate; an angled edge is clamped at its endpoints. */
export function propDepthAt(prop: PlacedProp, x: number): number {
  const line = depthLine(prop);
  if (!line) return propDepth(prop);
  const fromX = prop.x + (prop.flip ? prop.w - line.from.x : line.from.x);
  const toX = prop.x + (prop.flip ? prop.w - line.to.x : line.to.x);
  const t = Math.max(0, Math.min(1, (x - fromX) / (toX - fromX)));
  return prop.y + line.from.y + (line.to.y - line.from.y) * t;
}

export function mirrorPropSide(side: PropSide): PropSide {
  return side === 'left' ? 'right' : side === 'right' ? 'left' : side;
}

export class Prop implements PlacedProp {
  readonly type: string;
  readonly asset: string;
  x: number;
  y: number;
  readonly w: number;
  readonly h: number;
  readonly artBounds?: Rect;
  flip: boolean;
  layer: PropLayer;
  interactionSide?: PropSide;
  start?: Partial<PropState>;
  on: boolean;
  onGridChange?: () => void;
  occupant?: VoreActor;
  readonly statuses = new StatusEffects({ kind: 'prop', entity: this }, (id, active) => {
    if (id !== 'broken') return;
    if (active) this.pendingBreaks++;
    this.onGridChange?.();
  });
  readonly brokenLook?: boolean;
  private readonly sheetSwitchable: boolean;
  private pendingBreaks = 0;
  private powerSource: () => LevelPower = () => 'normal';
  private flickerLeft = 0;
  private flickerPhaseLeft = 0;
  private flickerDark = false;
  private confirmationLeft = 0;
  private readonly users = new Set<VoreActor>();
  readonly stockCapacity: number;
  private remainingStock: number;

  constructor(data: PlacedProp) {
    this.type = data.type;
    this.asset = data.asset;
    this.x = data.x;
    this.y = data.y;
    this.w = data.w;
    this.h = data.h;
    if (data.artBounds) this.artBounds = { ...data.artBounds };
    this.flip = data.flip;
    this.layer = data.layer ?? 'scene';
    this.interactionSide = data.interactionSide;
    this.sheetSwitchable = data.switchable === true && !propTypeOf(data.type).switchable;
    if (data.brokenLook === true) this.brokenLook = true;
    if (data.start && Object.keys(data.start).length) this.start = { ...data.start };
    this.on = this.switchable ? data.start?.on ?? DEFAULT_PROP_STATE.on : DEFAULT_PROP_STATE.on;
    const { dispenses, creatureProvision, stockCapacity } = this.kind;
    if (creatureProvision && (dispenses || !Number.isFinite(creatureProvision.seconds) || creatureProvision.seconds <= 0 ||
      !Number.isFinite(creatureProvision.fraction) || creatureProvision.fraction <= 0 || creatureProvision.fraction > 1)) {
      throw new Error(`${this.type}: a creature provision needs a positive duration, a fraction in (0, 1], and no item dispenser.`);
    }
    const stocked = dispenses || creatureProvision;
    this.stockCapacity = stocked ? stockCapacity ?? DEFAULT_STOCK_CAPACITY : 0;
    if (stocked && (!Number.isSafeInteger(this.stockCapacity) || this.stockCapacity <= 0)) {
      throw new Error(`${this.type}: stock capacity must be a positive integer.`);
    }
    this.remainingStock = this.stockCapacity;
    if (data.start?.broken) this.statuses.apply('broken');
    this.pendingBreaks = 0;
  }

  get broken(): boolean {
    return this.statuses.has('broken');
  }

  set broken(broken: boolean) {
    if (broken) this.break();
    else this.repair();
  }

  get kind(): PropType {
    return propTypeOf(this.type);
  }

  /** Claims the prop only after reaching its entrance. */
  enter(actor: VoreActor): boolean {
    if (!this.kind.occupancy || this.broken || this.occupant || actor.insideProp ||
      !actor.room.props.includes(this)) return false;
    this.occupant = actor;
    actor.insideProp = this;
    return true;
  }

  leave(actor: VoreActor) {
    if (this.occupant === actor) this.occupant = undefined;
    if (actor.insideProp === this) actor.insideProp = undefined;
  }

  /** Drives in-use artwork without hiding the actor or reserving an interaction slot. */
  setUser(actor: VoreActor, active: boolean) {
    if (active) this.users.add(actor);
    else this.users.delete(actor);
  }

  get switchable() {
    return !!this.kind.switchable || this.sheetSwitchable;
  }

  get electric() {
    return this.kind.electric === true;
  }

  get automaticPowerOff() {
    return this.switchable && this.kind.automaticPowerOff === true;
  }

  setPowerSource(source: () => LevelPower) {
    this.powerSource = source;
  }

  get powered(): boolean {
    return !this.electric || this.powerSource() === 'normal'
      || (this.type === 'light' && this.powerSource() === 'backup');
  }

  get emergency(): boolean {
    return this.type === 'light' && this.powerSource() === 'backup' && !this.broken;
  }

  get breakable() {
    return !!this.kind.breakable || this.brokenLook === true;
  }

  /** Switched on and working. */
  get lit() {
    return this.switchable && this.powered && (this.on || this.emergency) && !this.broken;
  }

  /** Mid-flicker right now. */
  get flickering(): boolean {
    return this.flickerLeft > 0;
  }

  /**
   * Momentarily dark during a flicker burst. Visual only: `lit` and gameplay darkness
   * are unchanged, like emergency lighting (see Room.visualDarkness).
   */
  get flickerOff(): boolean {
    return this.flickering && this.flickerDark;
  }

  /** Rolls for, and advances, an old-fluorescent flicker. Only lit lights on mains power flicker. */
  updateFlicker(dt: number) {
    if (this.type !== 'light' || !this.lit || this.emergency) {
      this.flickerLeft = 0;
      this.flickerDark = false;
      return;
    }
    if (!this.flickering) {
      if (!chance(Math.min(1, LIGHT_FLICKER.chance * dt))) return;
      this.flickerLeft = range(LIGHT_FLICKER.duration.min, LIGHT_FLICKER.duration.max);
      this.flickerPhaseLeft = range(LIGHT_FLICKER.phase.min, LIGHT_FLICKER.phase.max);
      this.flickerDark = true;
      return;
    }
    this.flickerLeft -= dt;
    if (!this.flickering) {
      this.flickerDark = false;
      return;
    }
    this.flickerPhaseLeft -= dt;
    if (this.flickerPhaseLeft <= 0) {
      this.flickerDark = !this.flickerDark;
      this.flickerPhaseLeft = range(LIGHT_FLICKER.phase.min, LIGHT_FLICKER.phase.max);
    }
  }

  /** Powered, unbroken, and switched on if it has a switch. */
  get operating(): boolean {
    return this.powered && !this.broken && (!this.switchable || this.on);
  }

  get stock(): number {
    return this.remainingStock;
  }

  get empty(): boolean {
    return this.stockCapacity > 0 && this.stock === 0;
  }

  /** Item type currently available, without drawing from stock. */
  get dispensing(): string | null {
    const type = this.kind.dispenses;
    return type && this.operating && !this.empty ? type : null;
  }

  /** Creates one item from available stock, rechecking availability at handoff. */
  dispense(): Item | null {
    const type = this.dispensing;
    if (!type) return null;
    const item = Item.create(type);
    this.remainingStock--;
    return item;
  }

  /** Available creature serving, without drawing from stock. */
  get creatureServing(): PropType['creatureProvision'] {
    return this.operating && !this.empty ? this.kind.creatureProvision : undefined;
  }

  takeCreatureServing(): PropType['creatureProvision'] {
    const serving = this.creatureServing;
    if (serving) this.remainingStock--;
    return serving;
  }

  get needsRefill(): boolean {
    return !this.broken && (this.kind.creatureProvision
      ? this.stock <= this.stockCapacity * CREATURE_CARE.refillAt : this.empty);
  }

  /** Restocks an intact dispenser due for service without changing its power setting. */
  refill(): boolean {
    if (!this.needsRefill) return false;
    this.remainingStock = this.stockCapacity;
    return true;
  }

  /** Shows the sheet's fourth row (its in-use look) for a while, e.g. after a successful check-in. */
  showConfirmation(seconds: number) {
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`${this.type}: confirmation time must be positive.`);
    this.confirmationLeft = seconds;
  }

  /** Displaying a confirmation; a prop that stops working stops confirming. */
  get confirming(): boolean {
    return this.confirmationLeft > 0 && this.operating;
  }

  updateConfirmation(dt: number) {
    this.confirmationLeft = this.operating ? Math.max(0, this.confirmationLeft - dt) : 0;
  }

  private placeArea(area: Rect): Rect {
    return placeFrameArea(this, area);
  }

  get bounds(): Rect {
    return propBounds(this);
  }

  get depth(): number {
    return propDepth(this);
  }

  /** Authored seats in room coordinates, including their mirrored facing. */
  get seats(): Seat[] {
    return (this.kind.seats ?? []).map((seat) => ({
      x: this.x + (this.flip ? this.w - 1 - seat.x : seat.x),
      y: this.y + seat.y,
      facing: this.flip ? FLIPPED_FACING[seat.facing] : seat.facing,
    }));
  }

  /** Floor collision in room coordinates, from the type's collision; independent of the visible-art box. */
  get blockedAreas(): Rect[] {
    return PROP_COLLISIONS.of(this.type).map((area) => this.placeArea(area));
  }

  /** Area a tripping agent can hit, in room coordinates. */
  get impactBounds(): Rect {
    return this.kind.impactArea ? this.placeArea(this.kind.impactArea) : this.bounds;
  }

  /** Particle sets thrown when it breaks, and the room area they come from (null if none). */
  get breakParticles(): { set: string | readonly string[]; area: Rect; depth: number } | null {
    const debris = this.kind.breakParticles;
    if (!debris) return null;
    const area = debris.area ? this.placeArea(debris.area) : this.bounds;
    return { set: debris.set, area, depth: this.depth };
  }

  /** Broken electrical equipment sparks from its particle area, or its whole artwork by default. */
  get sparkArea(): Rect | null {
    if (!this.electric || !this.powered || !this.broken) return null;
    const area = this.kind.breakParticles?.area;
    return area ? this.placeArea(area) : this.bounds;
  }

  /** Interaction side in room coordinates, including mirroring. */
  get side(): PropSide {
    const side = this.interactionSide ?? this.kind.interactionSide ?? 'bottom';
    return this.flip ? mirrorPropSide(side) : side;
  }

  /** Preferred standing point before snapping to the walkable floor. */
  get interactionPoint(): Point {
    return this.interactionPointAt(0.5);
  }

  private interactionPointAt(position: number): Point {
    if (!Number.isFinite(position) || position < 0 || position > 1) {
      throw new Error(`${this.type}: interaction position must be between 0 and 1.`);
    }
    const bounds = this.bounds;
    const center = {
      x: bounds.x + bounds.w * (this.flip ? 1 - position : position),
      y: bounds.y + bounds.h * position,
    };
    switch (this.side) {
      case 'top': return { x: center.x, y: bounds.y - INTERACTION_GAP };
      case 'bottom': return { x: center.x, y: bounds.y + bounds.h + INTERACTION_GAP };
      case 'left': return { x: bounds.x - INTERACTION_GAP, y: center.y };
      case 'right': return { x: bounds.x + bounds.w + INTERACTION_GAP, y: center.y };
    }
  }

  get interactionFacing(): 'front' | 'back' | 'left' | 'right' {
    const facing = { top: 'front', bottom: 'back', left: 'right', right: 'left' } as const;
    return facing[this.side];
  }

  /** Where someone stands to use or repair the prop, or null if its configured side is inaccessible. */
  standPoint(room: Room, position = 0.5): Point | null {
    const point = this.interactionPointAt(position);
    if (!this.interactionSide && !this.kind.interactionSide) return room.nearestWalkable(point);
    const bounds = this.bounds;
    const onSide = (candidate: Point) => {
      switch (this.side) {
        case 'top': return candidate.y <= bounds.y;
        case 'bottom': return candidate.y >= bounds.y + bounds.h;
        case 'left': return candidate.x <= bounds.x;
        case 'right': return candidate.x >= bounds.x + bounds.w;
      }
    };
    return room.nearbyWalkable(point, INTERACTION_SNAP_DISTANCE, onSide);
  }

  /** Returns whether anything changed. */
  setOn(on: boolean): boolean {
    if (!this.switchable || this.on === on) return false;
    this.on = on;
    this.onGridChange?.();
    return true;
  }

  /** Returns whether anything changed. Anyone using a broken prop gets up (see World.update). */
  break(): boolean {
    return !this.broken && this.statuses.apply('broken');
  }

  /** Runtime break events since the last simulation update. */
  takeBreaks(): number {
    const count = this.pendingBreaks;
    this.pendingBreaks = 0;
    return count;
  }

  breakOnUse(multiplier = 1): boolean {
    return this.breakable && this.statuses.breakOnUse(multiplier);
  }

  /** Returns whether anything changed. */
  repair(): boolean {
    return this.statuses.remove('broken');
  }

  /** Which state to draw, including states whose artwork has not been made yet. */
  get look(): PropLook | undefined {
    if (this.broken) return 'broken';
    if (!this.powered || (this.switchable && !this.lit) || this.flickerOff) return 'off';
    if (this.empty) return 'empty';
    if (this.occupant || this.confirming || this.users.size > 0) return 'occupied';
    return undefined;
  }

  /** Changes how the prop starts (used by the editor) and applies it straight away. */
  setStart(state: Partial<PropState>) {
    const start = { ...this.start, ...state };
    for (const key of Object.keys(start) as (keyof PropState)[]) {
      if (start[key] === DEFAULT_PROP_STATE[key]) delete start[key];
    }
    this.start = Object.keys(start).length ? start : undefined;
    if (state.on !== undefined) this.setOn(state.on);
    if (state.broken === true) this.break();
    if (state.broken === false) this.repair();
  }

  /** Placement and starting state, as room.json stores it. */
  toData(): PlacedProp {
    const { type, asset, x, y, w, h, flip } = this;
    return {
      type, asset, x, y, w, h, flip,
      ...(this.layer !== 'scene' ? { layer: this.layer } : {}),
      ...(this.interactionSide ? { interactionSide: this.interactionSide } : {}),
      ...(this.artBounds ? { artBounds: { ...this.artBounds } } : {}),
      ...(this.sheetSwitchable ? { switchable: true } : {}),
      ...(this.brokenLook ? { brokenLook: true } : {}),
      ...(this.start ? { start: { ...this.start } } : {}),
    };
  }
}
