import { range } from '../random.ts';
import type { LiveStats } from './stats.ts';

export type Need = 'hunger' | 'thirst';
export type Exertion = 'idle' | 'walking' | 'working' | 'running';

export interface NeedsUser {
  readonly stats: LiveStats;
  readonly dead: boolean;
  readonly statuses: {
    has(id: string): boolean;
    apply(id: string): boolean;
    remove(id: string): boolean;
  };
}

export interface NeedDefinition {
  /** Seconds to empty a full pool while idle, before individual variation. */
  drainSeconds: number;
  /** Describes the pool's zero and maximum values in the selected-actor file. */
  emptyLabel: string;
  fullLabel: string;
  seekBelow: number;
  /** Already out provisioning, staff also refill this need below this fraction before returning. */
  topUpBelow: number;
  seekStatus: string;
  depletionStatus: string;
  damageFractionPerSecond: number;
  speedMultiplier: number;
  exertion: Record<Exertion, number>;
}

export const NEEDS: Record<Need, NeedDefinition> = {
  hunger: {
    drainSeconds: 1800, emptyLabel: 'starving', fullLabel: 'satisfied',
    seekBelow: 0.3, topUpBelow: 0.6, seekStatus: 'hungry', depletionStatus: 'starving',
    damageFractionPerSecond: 0.001, speedMultiplier: 0.75,
    exertion: { idle: 1, walking: 1.2, working: 1.4, running: 2 },
  },
  thirst: {
    drainSeconds: 1200, emptyLabel: 'dehydrated', fullLabel: 'hydrated',
    seekBelow: 0.3, topUpBelow: 0.6, seekStatus: 'thirsty', depletionStatus: 'dehydrated',
    damageFractionPerSecond: 0.002, speedMultiplier: 0.7,
    exertion: { idle: 1, walking: 1.3, working: 1.5, running: 2.5 },
  },
};
export const NEED_IDS: readonly Need[] = ['hunger', 'thirst'];
export const METABOLISM_VARIATION = { min: 0.85, max: 1.15 };

const metabolism = new WeakMap<NeedsUser, Record<Need, number>>();

const fraction = (actor: NeedsUser, need: Need): number => actor.stats[need].current / actor.stats[need].max;
const prioritize = (actor: NeedsUser, needs: Need[]): Need[] =>
  needs.sort((a, b) => fraction(actor, a) - fraction(actor, b));

export const urgentNeeds = (actor: NeedsUser): Need[] => prioritize(actor, NEED_IDS.filter((need) => {
  const { seekStatus, depletionStatus } = NEEDS[need];
  return actor.statuses.has(seekStatus) || actor.statuses.has(depletionStatus);
}));

export const topUpNeeds = (actor: NeedsUser): Need[] => prioritize(actor,
  NEED_IDS.filter((need) => fraction(actor, need) <= NEEDS[need].topUpBelow));

/** Depleted staff are desperate: they will pry jammed doors and, for hunger, hunt. */
export const depleted = (actor: NeedsUser, need: Need): boolean => actor.stats[need].current <= 0;

/** Keep only the current severity for this pool, including after a partial refill. */
export function syncNeedStatus(actor: NeedsUser, need: Need) {
  const { seekBelow, seekStatus, depletionStatus } = NEEDS[need];
  const empty = depleted(actor, need);
  if (empty) actor.statuses.apply(depletionStatus);
  else actor.statuses.remove(depletionStatus);
  if (!empty && fraction(actor, need) <= seekBelow) actor.statuses.apply(seekStatus);
  else actor.statuses.remove(seekStatus);
}

/** Shared metabolism; the world currently opts staff in, not contained creatures. */
export function updateNeeds(actor: NeedsUser, dt: number, exertion: Exertion = 'idle') {
  if (!Number.isFinite(dt) || dt < 0) throw new Error('Needs update needs a finite, non-negative timestep.');
  if (actor.dead || dt === 0) return;
  let variation = metabolism.get(actor);
  if (!variation) {
    variation = {
      hunger: range(METABOLISM_VARIATION.min, METABOLISM_VARIATION.max),
      thirst: range(METABOLISM_VARIATION.min, METABOLISM_VARIATION.max),
    };
    metabolism.set(actor, variation);
  }
  let damage = 0;
  for (const need of NEED_IDS) {
    const pool = actor.stats[need];
    const definition = NEEDS[need];
    const rate = pool.max / definition.drainSeconds * variation[need] * definition.exertion[exertion];
    const before = Math.max(0, pool.current);
    pool.current = Math.max(0, before - rate * dt);
    syncNeedStatus(actor, need);
    if (pool.current === 0) {
      // Only the part of this frame spent empty hurts, even with a large timestep.
      damage += actor.stats.hp.max * definition.damageFractionPerSecond * Math.max(0, dt - before / rate);
    }
  }
  if (damage > 0) actor.stats.hp.current = Math.max(0, actor.stats.hp.current - damage);
}

/** Restoring a pool also updates its status immediately. */
export function replenishNeed(actor: NeedsUser, need: Need, amount: number) {
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Need replenishment must be finite and non-negative.');
  if (actor.dead) return;
  const pool = actor.stats[need];
  pool.current = Math.min(pool.max, pool.current + amount);
  syncNeedStatus(actor, need);
}
