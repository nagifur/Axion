// What the vore system keeps per character: its VoreState, and the Ingestion record of prey being digested inside a predator.
import { range, weightedPick } from '../random.ts';
import type { Remains } from './remains.ts';
import type { VoreActor, VoreType } from './vore.ts';
import type { VoreOutcome } from './voreTypes.ts';

export interface InsideAction {
  id: string;
  /** Shown as the prey's activity while it lasts. */
  label: string;
  weight: number;
  /** Seconds one go takes. */
  duration: { min: number; max: number };
  /** Chance, when it finishes, that the predator spits the prey back out. */
  escapeChance?: number;
}

/** What prey can plan to do while inside; add entries for new options. */
export const INSIDE_ACTIONS: InsideAction[] = [
  { id: 'struggle', label: 'Struggling', weight: 1, duration: { min: 3, max: 6 }, escapeChance: 0.04 },
];

/** What prey fall back to when INSIDE_ACTIONS has nothing to offer. */
const IDLE_ACTION: InsideAction = { id: 'idle', label: 'Waiting', weight: 1, duration: { min: 3, max: 6 } };

export function pickInsideAction(): InsideAction {
  return weightedPick(INSIDE_ACTIONS) ?? IDLE_ACTION;
}

/** A fresh run of one of the things prey do inside. */
export function startInsideAction(action: InsideAction = pickInsideAction()) {
  return {
    id: action.id, label: action.label, escapeChance: action.escapeChance ?? 0,
    remaining: range(action.duration.min, action.duration.max),
  };
}

/** A prey who is currently being digested or absorbed by its predator. */
export interface Ingestion {
  readonly predator: VoreActor;
  readonly prey: VoreActor;
  readonly type: VoreType;
  /** While absorbing, the prey's `absorbing` status times the stage; `left` is its remaining time when last seen. */
  phase:
    | { kind: 'digesting'; action: ReturnType<typeof startInsideAction> }
    | { kind: 'absorbing'; total: number; left: number; outcome: VoreOutcome };
}

/** The prey's activity line while inside. */
export function insideActivity({ predator, phase }: Ingestion): string {
  const { name } = predator.character;
  return phase.kind === 'absorbing' ? `Being absorbed by ${name}` : `${phase.action.label} inside ${name}`;
}

export interface AbsorptionEvent {
  readonly predator: VoreActor;
  readonly prey: VoreActor;
  readonly type: VoreType;
}

/** Called once prey has been fully absorbed; push listeners here for bonus effects (a slime growing, new statuses, ...). */
export const ABSORPTION_HOOKS: Array<(event: AbsorptionEvent) => void> = [];

/** Vore state that every agent and creature owns, like LiveStats. */
export class VoreState {
  /** Set while this character is inside a predator. */
  inside: Ingestion | null = null;
  /** Prey inside this character, being digested or absorbed. */
  readonly contents: Ingestion[] = [];
  /** Fully absorbed prey this character hasn't gotten rid of yet. */
  readonly remains: Remains[] = [];
  /** This character's own remains once absorption is complete. */
  ownRemains: Remains | null = null;
  /** Seconds until this character may swallow again. */
  cooldown = 0;
  /** Seconds this character can't be swallowed, after being spat out. */
  safeFor = 0;

  get full(): boolean {
    return this.contents.length > 0;
  }
}
