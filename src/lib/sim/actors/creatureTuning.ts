import { containmentTier } from './creatureCareTuning.ts';

/** Chance of making a break for it each time its cell door swings fully open, by containment class. Mood scales it (ESCAPE_URGE). */
export const ESCAPE_CHANCE = { maximum: 0.4, containment: 0.06, safe: 0.03 };
/** Probability of breaking an escort's grasp over one second on open floor. Mood scales it (ESCAPE_URGE). */
export const RESIST_CHANCE = { maximum: 0.04, containment: 0.015, safe: 0.005 };
/** Probability of starting an attack over one second with an eligible target in the room. Mood scales it (ATTACK_URGE). */
export const ATTACK_CHANCE = { maximum: 0.08, containment: 0.025, safe: 0.005 };
export const CREATURE_TUNING = {
  paceSpeed: 22,
  dashSpeed: 60,
  attack: { damage: 10, reach: 14, cooldown: 5, pursuitSeconds: 10, rerouteSeconds: 0.5, recoverySeconds: 3 },
  /** Chance of going for each door seen swinging fully open while loose. */
  looseNoticeChance: 0.6,
  /** Chance of heading for a passable door when choosing a new plan while loose. */
  roamChance: 0.35,
  squeezeOpening: 0.5,
  doorWaitSeconds: 2,
};

/** How long a creature looks around after being put down or released, or once a chase, hunt or grasp is over. */
export const SETTLE_SECONDS = 2;
/** How long it looks around once a provision or remains disposal has ended or failed. */
export const ERRAND_PAUSE_SECONDS = 1;
/** Minimum gap between looks for something to eat or drink while idle. */
export const PROVISION_SEARCH_SECONDS = 2;
/** How close to its stand point a creature must be to use a provision. */
export const PROVISION_REACH = 4;

/** Maximum Containment (Class M) creatures try far more often than Containment (C) or Safe (S) ones. */
export function escapeChance(containmentClass: string): number {
  return ESCAPE_CHANCE[containmentTier(containmentClass)];
}
