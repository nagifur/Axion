import type { Item } from '../items/item.ts';
import { GRAVITY } from '../rooms/particles.ts';
import type { Room } from '../rooms/room.ts';
import { DEFAULT_SCALE } from '../actors/roster.ts';
import { STATUS_EFFECTS } from '../actors/statusEffects.ts';
import type { VoreActor, VoreType } from './vore.ts';
import type { VoreDisposal } from './voreTypes.ts';

interface RemainsData {
  /** Who this was; clicking the pile pulls up their file. */
  actor: VoreActor;
  /** How they were swallowed; null when they turned into remains without a predator. */
  type: VoreType | null;
  /** Their remains status (a STATUS_EFFECTS entry with `remains`), which gives the pile its artwork and name. */
  form: string;
  disposal: VoreDisposal;
  items: Item[];
  /** Seconds before the predator prioritizes getting rid of them. */
  wait: number;
}

/** Landing bounces slower than this (pixels per second) settle the pile. */
const REMAINS_SETTLE_SPEED = 20;
/** Share of sideways speed a pile keeps after each landing. */
const REMAINS_LANDING_FRICTION = 0.5;

/**
 * What is left of someone once they've been absorbed, or given a remains status directly. No longer an agent
 * or creature, but still the same character profile (id, name, traits). A predator keeps it until it disposes
 * of it, which drops the pile on the floor with everything the prey was holding beside it.
 */
export class Remains {
  readonly actor: VoreActor;
  readonly type: VoreType | null;
  readonly form: string;
  /** Artwork name: src/sim_assets/remains/<look>.png */
  readonly look: string;
  readonly label: string;
  readonly disposal: VoreDisposal;
  /** Everything they were carrying or had stored; dropped next to the pile. */
  readonly items: Item[];
  /** The owning system installs this when the actor becomes a pile. */
  restore?: () => void;
  wait: number;
  /** Where the pile lies (feet position) once disposed of. */
  x = 0;
  y = 0;
  /** While tossed: height above the floor line `y`, its velocities, and its draw depth (beside the thrower) until it lands. */
  flight: { lift: number; vx: number; vlift: number; bounce: number; depth: number } | null = null;

  constructor(data: RemainsData) {
    const definition = Object.hasOwn(STATUS_EFFECTS, data.form) ? STATUS_EFFECTS[data.form] : undefined;
    if (!definition?.remains) throw new Error(`"${data.form}" is not a remains status. Give its STATUS_EFFECTS entry a "remains" look.`);
    this.actor = data.actor;
    this.type = data.type;
    this.form = data.form;
    this.look = definition.remains.look;
    this.label = definition.label;
    this.disposal = data.disposal;
    this.items = data.items;
    this.wait = data.wait;
  }

  /** Throws the pile from `lift` pixels above its floor point; it slides only across walkable floor. */
  toss(lift: number, vx: number, vlift: number, bounce: number, depth: number) {
    this.flight = { lift: Math.max(0, lift), vx, vlift, bounce, depth };
  }

  step(room: Room, dt: number) {
    const flight = this.flight;
    if (!flight || dt <= 0) return;
    const x = this.x + flight.vx * dt;
    if (room.isWalkable({ x, y: this.y })) this.x = x;
    else flight.vx = 0;
    flight.vlift -= GRAVITY * dt;
    flight.lift += flight.vlift * dt;
    if (flight.lift > 0) return;
    flight.lift = 0;
    flight.vx *= REMAINS_LANDING_FRICTION;
    flight.vlift = -flight.vlift * flight.bounce;
    if (flight.vlift < REMAINS_SETTLE_SPEED) this.flight = null;
  }

  get character() {
    return this.actor.character;
  }

  get id() {
    return this.character.id;
  }

  get name() {
    return this.character.name;
  }

  /** Larger prey leave larger piles: artwork is authored for an average-height character. */
  get scale() {
    return (this.character.scale ?? DEFAULT_SCALE) / DEFAULT_SCALE;
  }

  get asset() {
    return `remains:${this.look}`;
  }
}
