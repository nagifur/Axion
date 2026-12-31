import type { Point, Rect } from '../rooms/navMap.ts';
import { isPassageDoorAsset } from '../facility/door.ts';
import type { Facing } from '../rendering/characterSprites.ts';
import { ELEVATOR_SPRITES, hasPropLook, type PropSheetImage } from './propSprites.ts';
import type { RoomType } from '../rooms/roomTypes.ts';
import type { Need } from '../actors/needs.ts';

export interface Seat {
  /** Where the feet go. */
  x: number;
  y: number;
  facing: Facing;
}

const PROP_SIDES = ['top', 'bottom', 'left', 'right'] as const;
export type PropSide = (typeof PROP_SIDES)[number];
export const isPropSide = (side: unknown): side is PropSide =>
  typeof side === 'string' && PROP_SIDES.some((value) => value === side);

export interface PropActivity {
  activity: string;
  seconds: { min: number; max: number };
  flushRemains?: boolean;
  /** Refreshed during use; duration overrides the effect's default drying time afterward. */
  statuses?: readonly { id: string; duration?: number }[];
  /** Fraction of satisfaction capacity gained by finishing the use. */
  satisfaction?: number;
}

export interface StandingUse extends PropActivity {
  /** Fractions along the interaction side; each is one reservable slot. */
  positions: readonly number[];
  /** Work uses are scheduled duties, not leisure interactions. */
  purpose?: 'work';
  /** This job may also use the station outside its usual work floor, within clearance. */
  visitingRole?: string;
  /**
   * Work only: seconds spent at one station before the worker looks for a different one.
   * If omitted, workers stay at the station for as long as it remains available.
   */
  stint?: { min: number; max: number };
}

/** A standing use that assigns a vacant personal room of `roomType` (see `PropType.checkIn`). */
export interface CheckInUse extends StandingUse {
  roomType: RoomType;
  /** Seconds the sheet's fourth row shows after a successful check-in. */
  confirmSeconds: number;
}

export interface StaffedPosition {
  /** Side of the unflipped prop used to establish the interaction point. */
  side: PropSide;
  /** Fraction along that side; horizontal sides use the prop width. */
  position: number;
  /** Clear space between the artwork bounds and the interaction point. */
  gap?: number;
  /** Pixel adjustment in prop-local coordinates, applied after the side gap. */
  offset?: Point;
  facing: Facing;
}

export interface StaffedUse {
  /** Independently reserved positions, e.g. an operator and a customer. */
  positions: Readonly<Record<string, StaffedPosition>>;
  /** Number of seconds the customer interaction takes. */
  seconds: { min: number; max: number };
  /** Queue points relative to the customer's configured position, in arrival order. */
  queueOffsets?: readonly Point[];
}

export interface PropType {
  /** File name in src/sim_assets/props/ without ".png". */
  asset: string;
  /** Places someone can go to and rest. */
  seats?: Seat[];
  /** Side used for standing interactions, relative to the unflipped artwork. Defaults to bottom. */
  interactionSide?: PropSide;
  /** Sloped floor edge, in unflipped frame coordinates, for depth-sorting angled artwork. */
  depthLine?: { from: Point; to: Point };
  /** Can be switched on and off. */
  switchable?: boolean;
  /** Electrical equipment emits sparks while broken, independently of its power switch. */
  electric?: boolean;
  /** Lights the room: keeps working on backup power as emergency lighting, and flickers while lit on mains. */
  lighting?: boolean;
  /** Supply-side equipment, not a load on the room's circuit. */
  gridRole?: 'breaker' | 'transformer';
  /** Contributes one unit of character-data capacity to monitoring while operating. */
  characterDataServer?: boolean;
  /** Occupancy turns power on when someone enters and off after the room has been empty. */
  automaticPowerOff?: boolean;
  /** Can break. Nobody sits on a broken prop. */
  breakable?: boolean;
  /** Frame-relative area that can be struck by a tripping agent; defaults to visible artwork. */
  impactArea?: Rect;
  /** Item type (src/sim_assets/items/) agents can get from it while it is working and on. */
  dispenses?: string;
  /** A direct-serving station for creatures; does not spawn a staff item. `satisfaction` is gained per serving. */
  creatureProvision?: { need: Need; fraction: number; seconds: number; satisfaction?: number };
  /** Servings per refill for either kind of dispenser. Defaults to 12. */
  stockCapacity?: number;
  /** One actor can enter this prop at a time; the actor is hidden until they leave. */
  occupancy?: PropActivity;
  /** Visible standing use; each fraction along the interaction side is one reservable slot. */
  standingUse?: StandingUse;
  /**
   * A standing use that assigns the user a vacant personal room of `roomType` (one room per
   * character). Needs the prop to be working; a successful check-in shows the sheet's fourth row
   * for `confirmSeconds`.
   */
  checkIn?: CheckInUse;
  /** A shared prop with independent reservations for simultaneous staff/customer roles. */
  staffedUse?: StaffedUse;
  /** This staffed prop provides employee facility check-in. */
  receptionDesk?: boolean;
  /** Particles thrown when it breaks at runtime. */
  breakParticles?: BreakParticles;
}

interface BreakParticles {
  /** One or more names in PARTICLE_SETS (particles.ts); each set emits its own burst. */
  set: string | readonly string[];
  /** Frame-relative particle area. Defaults to the visible artwork. */
  area?: Rect;
}

// Glass panes share one particle set and use their visible pane as the impact area.
const glassPane = (area: Rect): Pick<PropType, 'impactArea' | 'breakParticles'> => ({
  impactArea: area,
  breakParticles: { set: 'glass', area },
});

/** Shared pacing for workstations: 30–60 s sessions, moving on after 1–3 minutes at one station. */
const workstation = (activity: string): StandingUse => ({
  purpose: 'work',
  activity,
  seconds: { min: 30, max: 60 },
  stint: { min: 60, max: 180 },
  positions: [0.5],
});

const bath = (): PropActivity => ({
  activity: 'Taking a bath',
  seconds: { min: 20, max: 40 },
  statuses: [{ id: 'wet', duration: 60 }],
  satisfaction: 0.15,
});

/** Prop types that rooms can place in their room.json. */
export const PROP_TYPES: Record<string, PropType> = {
  light: { asset: 'light', electric: true, switchable: true, automaticPowerOff: true, breakable: true, lighting: true },
  circuit_breaker: { asset: 'circuit_breaker', gridRole: 'breaker', electric: true, switchable: true, breakable: true },
  electrical_transformer: { asset: 'electrical_transformer', gridRole: 'transformer', electric: true, switchable: true, breakable: true },
  bench: {
    asset: 'bench',
    breakable: true,
    seats: [
      { x: 16, y: 40, facing: 'front' },
      { x: 36, y: 40, facing: 'front' },
      { x: 56, y: 40, facing: 'front' },
    ],
  },
  table: { asset: 'table', breakable: true },
  chair: {
    asset: 'chair',
    breakable: true,
    impactArea: { x: 20, y: 0, w: 34, h: 55 },
    seats: [{ x: 30, y: 52, facing: 'right' }],
  },
  // Its power switch comes from the sheet's off row; it keeps its power state when the room empties.
  vending_machine: {
    asset: 'vending_machine', electric: true, breakable: true, dispenses: 'can',
    impactArea: { x: 14, y: 5, w: 68, h: 90 },
    breakParticles: { set: 'glass' },
  },
  big_lunch_deposit: {
    asset: 'big_lunch_deposit',
    dispenses: 'lunch',
    interactionSide: 'bottom',
  },
  creature_feeder: {
    asset: 'creature_feeder',
    interactionSide: 'bottom',
    creatureProvision: { need: 'hunger', fraction: 1, seconds: 5, satisfaction: 0.08 },
    stockCapacity: 6,
  },
  creature_drinker: {
    asset: 'creature_drinker',
    interactionSide: 'bottom',
    creatureProvision: { need: 'thirst', fraction: 1, seconds: 3, satisfaction: 0.05 },
    stockCapacity: 6,
  },
  stall: {
    asset: 'stall',
    interactionSide: 'bottom',
    occupancy: { activity: 'Using the bathroom', seconds: { min: 8, max: 18 }, flushRemains: true, satisfaction: 0.02 },
  },
  big_sink_f: {
    asset: 'big_sink_f',
    interactionSide: 'bottom',
    standingUse: {
      activity: 'Washing hands',
      seconds: { min: 3, max: 5 },
      positions: [0.2, 0.5, 0.8],
      statuses: [{ id: 'wet' }],
    },
  },
  // Power switch and broken look come from its sheet; row four is the check-in confirmation.
  check_in: {
    asset: 'check_in',
    electric: true,
    interactionSide: 'bottom',
    checkIn: {
      activity: 'Checking in',
      seconds: { min: 2, max: 4 },
      positions: [0.5],
      roomType: 'dorm',
      confirmSeconds: 3,
    },
  },
  reception_pc: {
    asset: 'reception_pc',
    electric: true,
    switchable: true,
    breakable: true,
    receptionDesk: true,
    staffedUse: {
      positions: {
        // The background counter extends below the PC's visible 48px artwork frame.
        operator: { side: 'top', position: 0.5, offset: { x: 0, y: 10 }, facing: 'front' },
        customer: { side: 'bottom', position: 0.5, offset: { x: 0, y: 45 }, facing: 'back' },
      },
      seconds: { min: 3, max: 6 },
      queueOffsets: [
        { x: 112, y: 0 }, { x: -112, y: 0 }, { x: 148, y: 4 }, { x: -148, y: 4 },
        { x: 184, y: -4 }, { x: -184, y: -4 }, { x: 220, y: 4 }, { x: -220, y: 4 },
      ],
    },
  },
  work_desk: { asset: 'work_desk', electric: true, standingUse: workstation('Working at a desk') },
  work_panel: { asset: 'work_panel', electric: true, standingUse: workstation('Working at a panel') },
  server_rack: {
    asset: 'server_rack',
    electric: true,
    characterDataServer: true,
    breakable: true,
    interactionSide: 'bottom',
    standingUse: { ...workstation('Checking a server rack'), visitingRole: 'Technician' },
  },
  // Breakable through the broken row of their sheets.
  glass: { asset: 'glass', ...glassPane({ x: 3, y: 30, w: 91, h: 37 }) },
  glass_half: { asset: 'glass_half', ...glassPane({ x: 25, y: 30, w: 46, h: 37 }) },
  glass_angle: { asset: 'glass_angle', ...glassPane({ x: 28, y: 12, w: 40, h: 74 }) },
  big_bathtub: {
    asset: 'big_bathtub',
    interactionSide: 'right',
    depthLine: { from: { x: 94, y: 136 }, to: { x: 146, y: 84 } },
    occupancy: bath(),
  },
  big_bathtub_front: {
    asset: 'big_bathtub_front',
    interactionSide: 'bottom',
    occupancy: bath(),
  },
};

/**
 * Prop types that can be placed in a room: the ones listed in PROP_TYPES, plus any other image in
 * src/sim_assets/props/ as plain decoration (no seats, nothing blocked). `files` are the image names
 * without ".png".
 */
export function placeablePropTypes(files: Iterable<string>): string[] {
  const reserved = new Set([ELEVATOR_SPRITES.door, ELEVATOR_SPRITES.bigDoor, ELEVATOR_SPRITES.lights]);
  const types = new Set(Object.keys(PROP_TYPES));
  for (const file of files) if (!reserved.has(file) && !isPassageDoorAsset(file)) types.add(file);
  return [...types].sort();
}

/** The type's details, including capabilities provided by its sprite sheet. */
export function propTypeOf(type: string, image?: PropSheetImage): PropType {
  const kind = PROP_TYPES[type] ?? { asset: type };
  const switchable = hasPropLook(kind.asset, 'off', image);
  const breakable = hasPropLook(kind.asset, 'broken', image);
  return (switchable && !kind.switchable) || (breakable && !kind.breakable)
    ? { ...kind, ...(switchable ? { switchable: true } : {}), ...(breakable ? { breakable: true } : {}) }
    : kind;
}

/** Sheet-derived details that placed props need after the image is no longer available. */
export function propSheetFeatures(type: string, image: PropSheetImage): { switchable?: boolean; brokenLook?: boolean; artBounds?: Rect } {
  const kind = propTypeOf(type);
  return {
    ...(hasPropLook(kind.asset, 'off', image) && !kind.switchable ? { switchable: true } : {}),
    ...(hasPropLook(kind.asset, 'broken', image) && !hasPropLook(kind.asset, 'broken') ? { brokenLook: true } : {}),
    ...(image.propBounds ? { artBounds: image.propBounds } : {}),
  };
}
