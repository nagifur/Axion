import type { Agent, Task } from '../actors/agent.ts';
import { passagePartBounds, type PassageDoor, type PassagePart } from './door.ts';
import { itemTypeRestores } from '../items/item.ts';
import { NEED_IDS, type Need } from '../actors/needs.ts';
import { findNeedSource, type NeedSearch } from '../actors/needsPlanning.ts';
import type { Prop } from '../props/prop.ts';
import type { Door, Point, Room } from '../rooms/room.ts';
import { canVisitLevel } from '../actors/roster.ts';
import { stepTowardRoom, stepTowardWork } from './routing.ts';
import { walkTo } from '../actors/tasks.ts';
import { headToNextRoom, rideElevatorOut } from './transport.ts';
import type { World } from '../world.ts';
import { tryElectricalShock } from '../props/electrical.ts';
import { recordSatisfaction } from '../actors/satisfaction.ts';

export const REPAIR_SECONDS = 12;
export const REFILL_SECONDS = 8;
export const BREAKER_RESET_SECONDS = 2;
/** Simulation seconds between fruitless facility-wide maintenance searches. */
const REPAIR_DISPATCH_SECONDS = 5;

export type RepairTarget =
  | { kind: 'prop' | 'refill' | 'reset'; room: Room; prop: Prop }
  | { kind: 'passage'; room: Room; door: Door; state: PassageDoor; part: PassagePart };

const role = (agent: Agent) => agent.character.position?.trim().toLowerCase();
const isMaintenance = (agent: Agent) => !agent.impostor && role(agent) === 'maintenance';

export function canResetBreaker(agent: Agent): boolean {
  return !agent.impostor && (isMaintenance(agent) || !!agent.security ||
    role(agent) === 'security' || role(agent) === 'security guard');
}

function sameTarget(a: RepairTarget, b: RepairTarget): boolean {
  return a.kind !== 'passage' ? b.kind !== 'passage' && a.prop === b.prop
    : b.kind === 'passage' && a.state === b.state && a.part === b.part;
}

function needsService(target: RepairTarget): boolean {
  if (target.kind === 'passage') return target.room.doors.includes(target.door) && target.state.isBroken(target.part);
  if (!target.room.props.includes(target.prop)) return false;
  if (target.kind === 'reset') return !target.prop.broken && !target.prop.on;
  return target.kind === 'refill' ? target.prop.needsRefill : target.prop.broken;
}

function standPoint(target: RepairTarget): Point | null {
  if (target.kind !== 'passage') return target.prop.standPoint(target.room);
  if (target.part === 'door') return target.door.inside;
  const { panel } = passagePartBounds(target.door.side, target.door.appearance!);
  return target.room.nearestWalkable({ x: panel.x + panel.w / 2, y: panel.y + panel.h + 4 });
}

function targetName(target: RepairTarget): string {
  return target.kind !== 'passage' ? target.prop.type.replaceAll('_', ' ')
    : `${target.door.id} door${target.part === 'panel' ? ' panel' : ''}`;
}

interface ServiceKind {
  /** For "Going to {verb} the ..." and "Heading to {verb} ...". */
  verb: string;
  /** For the activity and the log line when work starts. */
  action: string;
  seconds: number;
  /** For the log line when the work is done. */
  past: string;
}

const REPAIR_SERVICE: ServiceKind = { verb: 'repair', action: 'Repairing', seconds: REPAIR_SECONDS, past: 'repaired' };
const SERVICES: Record<RepairTarget['kind'], ServiceKind> = {
  reset: { verb: 'reset', action: 'Resetting', seconds: BREAKER_RESET_SECONDS, past: 'reset' },
  refill: { verb: 'refill', action: 'Refilling', seconds: REFILL_SECONDS, past: 'refilled' },
  prop: REPAIR_SERVICE,
  passage: REPAIR_SERVICE,
};

/** Carries out the fix; false if it did not take effect. */
function completeService(target: RepairTarget): boolean {
  if (target.kind === 'passage') return target.state.setBroken(target.part, false);
  if (target.kind === 'reset') return target.prop.setOn(true);
  return target.kind === 'refill' ? target.prop.refill() : target.prop.repair();
}

function service(target: RepairTarget): Task {
  const { action, seconds, past } = SERVICES[target.kind];
  const name = targetName(target);
  let left = seconds;
  let started = false;
  let checkedShock = false;
  return {
    activity: `${action} the ${name}`,
    interruptible: false,
    exertion: 'working',
    repairTarget: target,
    update(agent, world, dt) {
      if (agent.room !== target.room || !needsService(target)) return true;
      const stand = standPoint(target);
      if (!stand || Math.hypot(agent.x - stand.x, agent.y - stand.y) > 4) return true;
      if (!started) {
        started = true;
        if (target.kind !== 'passage') {
          agent.facing = target.prop.interactionFacing;
        } else {
          agent.facing = 'back';
          agent.face(target.door.outside);
        }
        world.log(`${agent.character.name} started ${action.toLowerCase()} the ${name} in the ${target.room.name}.`, 'muted');
      }
      if (dt > 0 && !checkedShock) {
        checkedShock = true;
        if (target.kind === 'prop' && tryElectricalShock(agent, world, target.prop)) return false;
      }
      left -= Math.max(0, dt) * agent.statuses.workSpeedMultiplier;
      if (left > 0) return false;
      if (completeService(target)) {
        recordSatisfaction(agent, target.kind === 'refill' ? 'refill' : 'repair');
        world.log(`${agent.character.name} ${past} the ${name} in the ${target.room.name}.`, 'ok');
      }
      return true;
    },
  };
}

export function planLocalService(target: RepairTarget, stand: Point): Task[] {
  return [
    { ...walkTo(stand, `Going to ${SERVICES[target.kind].verb} the ${targetName(target)}`), repairTarget: target },
    service(target),
  ];
}

/** A switched-off breaker is always a reset job, whether a blackout tripped it or someone flipped it by hand. */
function jobsIn(room: Room, world: World, maintenance: boolean): RepairTarget[] {
  const targets: RepairTarget[] = [];
  for (const prop of room.props) {
    if (prop.kind.gridRole === 'breaker' && !prop.on && !prop.broken) {
      targets.push({ kind: 'reset', room, prop });
    } else if (maintenance && (prop.broken || (prop.empty && !prop.kind.creatureProvision))) {
      targets.push({ kind: prop.broken ? 'prop' : 'refill', room, prop });
    }
  }
  if (!maintenance) return targets;
  for (const door of room.doors) {
    const state = world.passageDoorFor(door);
    if (!state || !door.appearance) continue;
    for (const part of ['door', 'panel'] as const) {
      if (state.isBroken(part)) targets.push({ kind: 'passage', room, door, state, part });
    }
  }
  return targets;
}

function powerPriority(target: RepairTarget): number {
  if (target.kind === 'passage') return 0;
  const role = target.prop.kind.gridRole;
  return role === 'breaker' ? 2 : role === 'transformer' ? 1 : 0;
}

const receptionTerminal = (target: RepairTarget) => target.kind === 'prop' && !!target.prop.kind.receptionDesk;
const dataServer = (target: RepairTarget) => target.kind === 'prop' && !!target.prop.kind.characterDataServer;

/** Jobs that may restore a route, reception, or a source of food and drink. */
function critical(target: RepairTarget): boolean {
  return receptionTerminal(target) ||
    (target.kind !== 'passage' ? itemTypeRestores(target.prop.kind.dispenses) : target.state.blocked);
}

function restoresReception(world: World, target: RepairTarget): boolean {
  return receptionTerminal(target) || (target.kind !== 'passage' && powerPriority(target) > 0 &&
    world.reception.needsPowerFrom(target.room, target.prop));
}

type CutOff = { agent: Agent; need: Need };

/** Staff with no way to restore a need, even by prying jammed doors. */
function cutOffFromProvisions(world: World): CutOff[] {
  return world.agents.filter((agent) => !agent.dead && !agent.removed && !agent.held && !world.isRiding(agent))
    .flatMap((agent) => NEED_IDS.filter((need) => !findNeedSource(agent, world, need, { forcing: true }))
      .map((need) => ({ agent, need })));
}

/** Whether fixing the target would give someone cut off a way to their missing provision. */
function reconnects(target: RepairTarget, cutOff: CutOff[], world: World): boolean {
  const search: NeedSearch = target.kind === 'passage'
    ? { forcing: true, repaired: { state: target.state, part: target.part } }
    : target.kind === 'refill' ? { forcing: true, refilledProp: target.prop } : { forcing: true, repairedProp: target.prop };
  return cutOff.some(({ agent, need }) => !!findNeedSource(agent, world, need, search));
}

const nextDispatch = new WeakMap<Agent, number>();

/** A work order clears maintenance for the target's floor and, for doors, the door's own clearance. */
function orderClearance(target: RepairTarget): number {
  return Math.max(target.room.level, target.kind === 'passage' ? target.state.clearance : -1);
}

/**
 * One hop toward an unclaimed work order outside cells. Server repairs come after power,
 * reception, critical repairs, and refills.
 * Only fruitless searches are throttled, so multi-room trips continue without pauses.
 */
function dispatchRepair(agent: Agent, world: World, maintenance: boolean,
  accepts: (target: RepairTarget) => boolean, terminalOnly = false): Task[] | undefined {
  if (world.time < (nextDispatch.get(agent) ?? -Infinity)) return undefined;
  const reachable = world.rooms.filter((room) => room !== agent.room && !room.cell)
    .sort((a, b) => Math.abs(a.level - agent.room.level) - Math.abs(b.level - agent.room.level))
    .flatMap((room) => jobsIn(room, world, maintenance).map((target) => {
      const eligible = terminalOnly ? receptionTerminal(target)
        : powerPriority(target) > 0 || target.kind === 'refill' || critical(target) || dataServer(target);
      const stand = eligible && accepts(target) && standPoint(target);
      const step = stand ? stepTowardRoom(world, agent, room, stand, { clearance: orderClearance(target) }) : undefined;
      return step && { target, step };
    }))
    .filter((found) => found !== undefined);
  const power = reachable.find(({ target }) => powerPriority(target) === 2) ??
    reachable.find(({ target }) => powerPriority(target) === 1);
  const terminal = reachable.find(({ target }) => receptionTerminal(target));
  const criticalJobs = power || terminal ? [] : reachable.filter(({ target }) => critical(target));
  const cutOff = criticalJobs.length ? cutOffFromProvisions(world) : [];
  const found = power || terminal || (cutOff.length && criticalJobs.find(({ target }) => reconnects(target, cutOff, world))) ||
    criticalJobs[0] || reachable.find(({ target }) => target.kind === 'refill') || reachable[0];
  if (!found) {
    nextDispatch.set(agent, world.time + REPAIR_DISPATCH_SECONDS);
    return undefined;
  }
  const { target, step } = found;
  agent.workOrderClearance = Math.max(agent.workOrderClearance ?? -1, orderClearance(target));
  // Object.assign keeps transport getters (e.g. draggable) live.
  return [Object.assign('inside' in step ? headToNextRoom(world, step) : rideElevatorOut(step),
    { repairTarget: target, activity: `Heading to ${SERVICES[target.kind].verb} the ${targetName(target)} in the ${target.room.name}` })];
}

/** With the work order done, head back to a cleared floor; the order's clearance lapses on arrival. */
function returnFromWorkOrder(agent: Agent, world: World): Task[] | undefined {
  if (agent.workOrderClearance === undefined) return undefined;
  if (canVisitLevel(agent.character, agent.room.level)) {
    agent.workOrderClearance = undefined;
    return undefined;
  }
  const step = stepTowardWork(world, agent.character, agent.room, agent);
  return step && [Object.assign('inside' in step ? headToNextRoom(world, step) : rideElevatorOut(step),
    { activity: 'Returning from a work order' })];
}

/** Maintenance repairs and refills equipment; security can take breaker reset orders only. */
export function planRepair(agent: Agent, world: World): Task[] | undefined {
  if (!canResetBreaker(agent)
    || agent.statuses.blocksActions || agent.held || agent.removed || agent.leaving || agent.conversation
    || agent.layer !== 'room' || agent.alpha < 1) return undefined;
  const { room } = agent;
  const maintenance = isMaintenance(agent);
  const pending = agent.receptionCheckIn === 'pending';
  if (pending && (!maintenance || !world.reception.needsMaintenanceRecovery() || agent.transporting)) return undefined;
  const claims = world.agents.filter((other) => other !== agent && !other.removed && !other.dead)
    .map((other) => other.repairTarget).filter((target) => target !== undefined);
  const accepts = (target: RepairTarget) => (!pending || restoresReception(world, target)) &&
    !claims.some((claim) => sameTarget(target, claim));
  const candidates = jobsIn(room, world, maintenance).filter(accepts)
    .map((target) => ({ target, stand: standPoint(target) }))
    .filter((found): found is { target: RepairTarget; stand: Point } =>
      !!found.stand && room.canReach(agent, found.stand, agent.ghost))
    .sort((a, b) => powerPriority(b.target) - powerPriority(a.target) ||
      Number(receptionTerminal(b.target)) - Number(receptionTerminal(a.target)) ||
      Math.hypot(a.stand.x - agent.x, a.stand.y - agent.y)
      - Math.hypot(b.stand.x - agent.x, b.stand.y - agent.y));
  const found = candidates[0];
  if (!found) {
    const dispatch = dispatchRepair(agent, world, maintenance, accepts);
    if (dispatch) return dispatch;
    if (agent.security) {
      if (canVisitLevel(agent.character, room.level)) agent.workOrderClearance = undefined;
      return undefined; // Posted guards return via their security plan.
    }
    if (!pending) return returnFromWorkOrder(agent, world);
    return undefined;
  }
  if (!powerPriority(found.target) && !receptionTerminal(found.target) && maintenance && world.reception.needsTerminalRepair()) {
    const dispatch = dispatchRepair(agent, world, maintenance, accepts, true);
    if (dispatch) return dispatch;
  }
  return planLocalService(found.target, found.stand);
}
