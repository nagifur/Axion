import type { ContainmentTier } from './creatureCareTuning.ts';
import type { Exertion } from './needs.ts';
import type { LiveStats } from './stats.ts';

// How content staff and creatures are. All amounts are fractions of the actor's own capacity.
// Sources that belong to one thing live with its data instead: item actions, prop uses, creature
// servings, care visits (creatureCareTuning.ts) and status effects each have a `satisfaction` field.

export type Mood = 'satisfied' | 'content' | 'unhappy';

export const MOOD_LABELS: Record<Mood, string> = { satisfied: 'Satisfied', content: 'Content', unhappy: 'Unhappy' };

export const SATISFACTION = {
  satisfiedFrom: 0.7,
  /** The `unhappy` status starts at or below `unhappyAt` and lasts until `recoverAt`, so it never flickers. */
  unhappyAt: 0.3,
  recoverAt: 0.45,
  /** Steady change per simulated minute, before active status effects. */
  perMinute: {
    agent: { idle: -0.01, walking: -0.015, working: -0.045, running: -0.03 } satisfies Record<Exertion, number>,
    /** Posted guards are always working, so their long watch wears on them more slowly. */
    guard: -0.01,
    creature: -0.03,
    /** Added for a creature with both needs at or above `providedFrom`. */
    creatureProvided: 0.012,
  },
  providedFrom: 0.6,
};

/** One-off changes from things that happen to someone. */
export const SATISFACTION_EVENTS = {
  chat: 0.1,
  workSession: 0.02,
  repair: 0.1,
  refill: 0.05,
  creatureCare: 0.06,
  capture: 0.15,
  roomAssigned: 0.15,
  rest: 0.04,
  petting: 0.12,
  trip: -0.03,
  attacked: -0.2,
};

/**
 * How mood scales a creature's urge to break out, by containment class. It multiplies the hazard, not the
 * probability: 1 keeps the base chance, and chances of 0 and 1 are never changed.
 */
export const ESCAPE_URGE: Record<ContainmentTier, Record<Mood, number>> = {
  maximum: { satisfied: 0.08, content: 1, unhappy: 2.5 },
  containment: { satisfied: 0.05, content: 1, unhappy: 4 },
  safe: { satisfied: 0.02, content: 1, unhappy: 3 },
};

/** The same for a creature's urge to attack someone in its room. Unhappiness makes it flee, not fight. */
export const ATTACK_URGE: Record<ContainmentTier, Record<Mood, number>> = {
  maximum: { satisfied: 0.15, content: 1, unhappy: 1 },
  containment: { satisfied: 0.1, content: 1, unhappy: 1 },
  safe: { satisfied: 0.05, content: 1, unhappy: 1 },
};

/** Unhappy staff alternate between skipping desk work to cheer up and grudgingly doing it. */
export const MORALE_BREAK = {
  breakSeconds: 120,
  workSeconds: 60,
  /** Multiplies these activities' weights while someone unhappy is off duty or on a morale break. */
  activityWeights: {
    chat: 3, 'get-from-dispenser': 3, 'use-item': 2, 'rest-on-bench': 2, 'rest-on-chair': 2, 'use-occupiable-prop': 2,
  } as Readonly<Record<string, number>>,
};

export interface SatisfactionUser {
  readonly stats: LiveStats;
  readonly dead: boolean;
  readonly statuses: {
    readonly satisfactionPerMinute: number;
    has(id: string): boolean;
    apply(id: string): boolean;
    remove(id: string): boolean;
  };
}

export const satisfactionFraction = ({ stats: { satisfaction } }: Pick<SatisfactionUser, 'stats'>): number =>
  satisfaction.current / satisfaction.max;

export function moodOf(actor: SatisfactionUser): Mood {
  if (actor.statuses.has('unhappy')) return 'unhappy';
  return satisfactionFraction(actor) >= SATISFACTION.satisfiedFrom ? 'satisfied' : 'content';
}

/** Adds a fraction of capacity (or removes, when negative). The mood follows on the next world update. */
export function changeSatisfaction(actor: Pick<SatisfactionUser, 'stats' | 'dead'>, fraction = 0) {
  if (!Number.isFinite(fraction)) throw new Error('Satisfaction change must be finite.');
  if (actor.dead) return;
  const pool = actor.stats.satisfaction;
  pool.current = Math.min(pool.max, Math.max(0, pool.current + pool.max * fraction));
}

export const recordSatisfaction = (actor: Pick<SatisfactionUser, 'stats' | 'dead'>, event: keyof typeof SATISFACTION_EVENTS, scale = 1) =>
  changeSatisfaction(actor, SATISFACTION_EVENTS[event] * scale);

/** Ticks the pool and returns the mood change, if this update started or ended the `unhappy` status. */
export function updateSatisfaction(actor: SatisfactionUser, dt: number, perMinute: number): 'unhappy' | 'recovered' | undefined {
  if (!Number.isFinite(dt) || dt < 0) throw new Error('Satisfaction update needs a finite, non-negative timestep.');
  if (actor.dead) return undefined;
  changeSatisfaction(actor, (perMinute + actor.statuses.satisfactionPerMinute) * dt / 60);
  const fraction = satisfactionFraction(actor);
  if (actor.statuses.has('unhappy')) return fraction >= SATISFACTION.recoverAt && actor.statuses.remove('unhappy') ? 'recovered' : undefined;
  return fraction <= SATISFACTION.unhappyAt && actor.statuses.apply('unhappy') ? 'unhappy' : undefined;
}

export function creatureSatisfactionRate({ stats: { hunger, thirst } }: Pick<SatisfactionUser, 'stats'>): number {
  const { perMinute, providedFrom } = SATISFACTION;
  const provided = [hunger, thirst].every(({ current, max }) => current >= max * providedFrom);
  return perMinute.creature + (provided ? perMinute.creatureProvided : 0);
}

/** `probability` over one second (or one opportunity), scaled by an urge and compounded over `seconds`. */
export const urgeOdds = (probability: number, urge: number, seconds = 1): number =>
  1 - (1 - probability) ** (urge * seconds);

const unhappySince = new WeakMap<SatisfactionUser, number>();

/** Whether someone unhappy is currently skipping routine work. Repairs, care and security duties never wait for this. */
export function onMoraleBreak(agent: SatisfactionUser & { impostor?: unknown }, time: number): boolean {
  if (agent.impostor || !agent.statuses.has('unhappy')) {
    unhappySince.delete(agent);
    return false;
  }
  const since = unhappySince.get(agent) ?? time;
  unhappySince.set(agent, since);
  return (time - since) % (MORALE_BREAK.breakSeconds + MORALE_BREAK.workSeconds) < MORALE_BREAK.breakSeconds;
}
