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

export const REPAIR_SECONDS = 12;
/** Simulation seconds between facility-wide searches for damage worth travelling to. */
export const REPAIR_DISPATCH_SECONDS = 5;

export type RepairTarget =
  | { kind: 'prop'; room: Room; prop: Prop }
  | { kind: 'passage'; room: Room; door: Door; state: PassageDoor; part: PassagePart };

function sameTarget(a: RepairTarget, b: RepairTarget): boolean {
  return a.kind === 'prop' ? b.kind === 'prop' && a.prop === b.prop
    : b.kind === 'passage' && a.state === b.state && a.part === b.part;
}

function needsRepair(target: RepairTarget): boolean {
  return target.kind === 'prop'
    ? target.room.props.includes(target.prop) && target.prop.broken
    : target.room.doors.includes(target.door) && target.state.isBroken(target.part);
}

function standPoint(target: RepairTarget): Point | null {
  if (target.kind === 'prop') return target.prop.standPoint(target.room);
  if (target.part === 'door') return target.door.inside;
  const { panel } = passagePartBounds(target.door.side, target.door.appearance!);
  return target.room.nearestWalkable({ x: panel.x + panel.w / 2, y: panel.y + panel.h + 4 });
}

function targetName(target: RepairTarget): string {
  return target.kind === 'prop' ? target.prop.type.replaceAll('_', ' ')
    : `${target.door.id} door${target.part === 'panel' ? ' panel' : ''}`;
}

function repair(target: RepairTarget): Task {
  let left = REPAIR_SECONDS;
  let started = false;
  let checkedShock = false;
  return {
    activity: `Repairing the ${targetName(target)}`,
    interruptible: false,
    exertion: 'working',
    repairTarget: target,
    update(agent, world, dt) {
      if (agent.room !== target.room || !needsRepair(target)) return true;
      const stand = standPoint(target);
      if (!stand || Math.hypot(agent.x - stand.x, agent.y - stand.y) > 4) return true;
      if (!started) {
        started = true;
        if (target.kind === 'prop') {
          agent.facing = target.prop.interactionFacing;
        } else {
          agent.facing = 'back';
          agent.face(target.door.outside);
        }
        world.log(`${agent.character.name} started repairing the ${targetName(target)} in the ${target.room.name}.`, 'muted');
      }
      if (dt > 0 && !checkedShock) {
        checkedShock = true;
        if (target.kind === 'prop' && tryElectricalShock(agent, world, target.prop)) return false;
      }
      left -= Math.max(0, dt);
      if (left > 0) return false;
      const fixed = target.kind === 'prop' ? target.prop.repair() : target.state.setBroken(target.part, false);
      if (fixed) world.log(`${agent.character.name} repaired the ${targetName(target)} in the ${target.room.name}.`, 'ok');
      return true;
    },
  };
}

function damageIn(room: Room, world: World): RepairTarget[] {
  const targets: RepairTarget[] = room.props.filter((prop) => prop.broken)
    .map((prop) => ({ kind: 'prop', room, prop }));
  for (const door of room.doors) {
    const state = world.passageDoorFor(door);
    if (!state || !door.appearance) continue;
    for (const part of ['door', 'panel'] as const) {
      if (state.isBroken(part)) targets.push({ kind: 'passage', room, door, state, part });
    }
  }
  return targets;
}

/** Damage that cuts people off from routes or from food and drink is worth crossing the facility for. */
function critical(target: RepairTarget): boolean {
  return target.kind === 'prop' ? itemTypeRestores(target.prop.kind.dispenses) : target.state.blocked;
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
  const search: NeedSearch = target.kind === 'prop' ? { forcing: true, repairedProp: target.prop }
    : { forcing: true, repaired: { state: target.state, part: target.part } };
  return cutOff.some(({ agent, need }) => !!findNeedSource(agent, world, need, search));
}

const nextDispatch = new WeakMap<Agent, number>();

/** A work order clears maintenance for the damaged room's floor and, for doors, that door's own clearance. */
function orderClearance(target: RepairTarget): number {
  return Math.max(target.room.level, target.kind === 'passage' ? target.state.clearance : -1);
}

/**
 * One hop toward unclaimed critical damage anywhere outside cells, under a work order for floors and doors
 * the worker is not normally cleared for. Repairs that reconnect someone to food or drink come first;
 * floor distance only breaks ties. Only fruitless searches are throttled, so multi-room trips continue without pauses.
 */
function dispatchRepair(agent: Agent, world: World, claimed: (target: RepairTarget) => boolean): Task[] | undefined {
  if (world.time < (nextDispatch.get(agent) ?? -Infinity)) return undefined;
  const reachable = world.rooms.filter((room) => room !== agent.room && !room.cell)
    .sort((a, b) => Math.abs(a.level - agent.room.level) - Math.abs(b.level - agent.room.level))
    .flatMap((room) => damageIn(room, world).map((target) => {
      const stand = critical(target) && !claimed(target) && standPoint(target);
      const step = stand ? stepTowardRoom(world, agent, room, stand, { clearance: orderClearance(target) }) : undefined;
      return step && { target, step };
    }))
    .filter((found) => found !== undefined);
  const cutOff = reachable.length ? cutOffFromProvisions(world) : [];
  const found = (cutOff.length && reachable.find(({ target }) => reconnects(target, cutOff, world))) || reachable[0];
  if (!found) {
    nextDispatch.set(agent, world.time + REPAIR_DISPATCH_SECONDS);
    return undefined;
  }
  const { target, step } = found;
  agent.workOrderClearance = Math.max(agent.workOrderClearance ?? -1, orderClearance(target));
  // Object.assign keeps transport getters (e.g. draggable) live.
  return [Object.assign('inside' in step ? headToNextRoom(world, step) : rideElevatorOut(step),
    { repairTarget: target, activity: `Heading to repair the ${targetName(target)} in the ${target.room.name}` })];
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
    { activity: 'Returning from a repair' })];
}

/** Maintenance staff fix damage in their current room, and travel to damage that cuts others off. */
export function planRepair(agent: Agent, world: World): Task[] | undefined {
  if (agent.impostor || agent.character.position?.trim().toLowerCase() !== 'maintenance'
    || agent.statuses.blocksActions || agent.held || agent.removed || agent.leaving || agent.conversation
    || agent.layer !== 'room' || agent.alpha < 1) return undefined;
  const { room } = agent;
  const claims = world.agents.filter((other) => other !== agent && !other.removed)
    .map((other) => other.repairTarget).filter((target) => target !== undefined);
  const claimed = (target: RepairTarget) => claims.some((claim) => sameTarget(target, claim));
  const candidates = damageIn(room, world).filter((target) => !claimed(target))
    .map((target) => ({ target, stand: standPoint(target) }))
    .filter((found): found is { target: RepairTarget; stand: Point } =>
      !!found.stand && room.canReach(agent, found.stand, agent.ghost))
    .sort((a, b) => Math.hypot(a.stand.x - agent.x, a.stand.y - agent.y)
      - Math.hypot(b.stand.x - agent.x, b.stand.y - agent.y));
  const found = candidates[0];
  if (!found) return dispatchRepair(agent, world, claimed) ?? returnFromWorkOrder(agent, world);
  return [
    { ...walkTo(found.stand, `Going to repair the ${targetName(found.target)}`), repairTarget: found.target },
    repair(found.target),
  ];
}
