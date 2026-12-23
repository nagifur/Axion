// Whether a character may swallow, or be swallowed by, another right now: roles, sizes, staff rules, and who is free to act.
import { Agent } from '../actors/agent.ts';
import { urgentNeeds } from '../actors/needs.ts';
import { starvationEmergency } from '../actors/needsPlanning.ts';
import { isTrespassing, trespassResponseFor } from '../facility/trespass.ts';
import type { World } from '../world.ts';
import {
  VORE_STAFF_RULES, VORE_TUNING, fighterOf, hasVoreTypes, heightOf, huntRate,
  type HuntReason, type VoreActor, type VoreFighter,
} from './vore.ts';

export function isOnCamera(world: World, actor: VoreActor): boolean {
  return actor instanceof Agent ? world.agents.includes(actor) : actor.onCamera;
}

/** Standing on a room's floor, free to act there. */
export function isGrounded(world: World, actor: VoreActor): boolean {
  return actor instanceof Agent ? actor.exposed && world.agents.includes(actor) : actor.exposed;
}

/** Can be picked up and swallowed. Shapeshifters in disguise and ghosts can't; nor can anyone already inside or holding someone. */
function isCatchable(prey: VoreActor): boolean {
  const { vore } = prey;
  if (prey.dead || vore.inside || vore.full || vore.safeFor > 0) return false;
  return prey instanceof Agent ? prey.exposed && !prey.impostor && !prey.ghost : prey.exposed;
}

/** Whoever won't be around to look after prey: gone from the facility or dead. */
export function isGone(actor: VoreActor): boolean {
  return actor instanceof Agent ? actor.removed || actor.dead : actor.dead || actor.escaped || actor.consumed;
}

/** A predator with nothing else on its mind. */
export function isFreeToHunt(actor: VoreActor): boolean {
  if (actor instanceof Agent) {
    return actor.exposed && !actor.statuses.blocksActions && actor.interruptible && !actor.disposingRemains && !actor.conversation &&
      !actor.security && !actor.staffEscort && !actor.impostor && !actor.meetingNeeds && !actor.caringForCreatures &&
      !urgentNeeds(actor).length;
  }
  return actor.idle && !actor.disposingRemains && !actor.meetingNeeds;
}

/** At least `ratio` times as tall as the target, forgiving floating-point rounding. */
function tallEnough(hunter: VoreFighter, target: VoreFighter, ratio: number): boolean {
  const required = heightOf(target) * ratio;
  return heightOf(hunter) >= required - Number.EPSILON * Math.abs(required);
}

/** Starving staff may go after anyone they are big enough for, in or out of the usual roles. */
function starvingStaffMaySwallow(
  world: World, predator: VoreActor, prey: VoreActor, hunter: VoreFighter, target: VoreFighter,
): boolean {
  if (!(predator instanceof Agent) || predator.statuses.blocksActions || predator.vore.cooldown > 0 ||
    !starvationEmergency(predator, world)) return false;
  if (hunter.vore?.anySize) return true;
  return tallEnough(hunter, target, prey instanceof Agent ? VORE_TUNING.staffSizeRatio : VORE_TUNING.predatorSizeRatio);
}

/** Staff on staff: a guard's trespass response, or a predator-prey pair with a clear size edge and nobody watching. */
function staffMaySwallowStaff(
  world: World, predator: Agent, prey: Agent, hunter: VoreFighter, target: VoreFighter,
): boolean {
  const response = trespassResponseFor(predator);
  if (response && isTrespassing(prey)) {
    return response.swallowChance > 0 && heightOf(hunter) >= heightOf(target) * response.sizeRatio;
  }
  return VORE_STAFF_RULES.predatorRoles.includes(hunter.vore?.role ?? 'none') &&
    VORE_STAFF_RULES.preyRoles.includes(target.vore?.role ?? 'none') &&
    tallEnough(hunter, target, VORE_TUNING.staffSizeRatio) &&
    (!VORE_STAFF_RULES.requirePrivacy ||
      !world.agentsIn(predator.room).some((other) => other !== predator && other !== prey && !other.insideProp)) &&
    huntRate(hunter, target) > 0;
}

/**
 * Whether `predator` could swallow `prey` right now: roles, sizes, staff rules, both standing in
 * the same room and free to be caught, and room inside. Distance doesn't matter.
 */
export function maySwallow(world: World, predator: VoreActor, prey: VoreActor, reason: HuntReason): boolean {
  const hunter = fighterOf(predator);
  const target = fighterOf(prey);
  if (predator === prey || predator.room !== prey.room || predator.dead || !isGrounded(world, predator) ||
    predator.vore.contents.length >= (hunter.vore?.capacity ?? 0) ||
    !hasVoreTypes(hunter.vore) || !isCatchable(prey)) return false;
  if (reason === 'starvation') return starvingStaffMaySwallow(world, predator, prey, hunter, target);
  if (predator instanceof Agent && prey instanceof Agent) return staffMaySwallowStaff(world, predator, prey, hunter, target);
  return huntRate(hunter, target) > 0;
}
