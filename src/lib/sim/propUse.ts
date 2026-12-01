import { Agent, type Task } from './agent.ts';
import type { Prop } from './prop.ts';
import type { PropActivity } from './propTypes.ts';
import { range } from './random.ts';
import type { Door, Point, Room } from './room.ts';
import { stepTowardRoom } from './routing.ts';
import { walkTo } from './tasks.ts';
import { exitThroughDoor, rideElevatorOut } from './transport.ts';
import type { VoreActor } from './vore.ts';
import type { World } from './world.ts';
import { roomTypeDefinition } from './roomTypes.ts';

const standingUsers = new WeakMap<Prop, Map<Agent, number>>();

/** Free, distinct standing slots on the configured interaction side. Does not reserve or roll randomness. */
export function freeStandingSlots(prop: Prop, room: Room): { slot: number; point: Point }[] {
  if (prop.broken || !room.props.includes(prop)) return [];
  const occupied = new Set(standingUsers.get(prop)?.values());
  const slots: { slot: number; point: Point }[] = [];
  for (const [slot, position] of (prop.kind.standingUse?.positions ?? []).entries()) {
    const point = prop.standPoint(room, position);
    if (point && !slots.some((other) => other.point.x === point.x && other.point.y === point.y)) slots.push({ slot, point });
  }
  return slots.filter(({ slot }) => !occupied.has(slot));
}

export type PropTarget = { room: Room; prop: Prop };
export type PropDestination<Step> = ({ occupancy: PropActivity } & PropTarget) & (
  | { kind: 'use'; point: Point }
  | { kind: 'travel'; step: Step }
);

/** Find an unoccupied prop whose entrance is reachable, including from the destination room's entrance. */
export function findPropDestination<Step extends Door | Room>(
  actor: VoreActor, world: World, accepts: (occupancy: PropActivity) => boolean,
  routeTo: (room: Room, point: Point) => Step | undefined, target?: PropTarget,
): PropDestination<Step> | undefined {
  const rooms = target ? [target.room] : [...world.rooms].sort((a, b) =>
    (roomTypeDefinition(b).propUsePriority ?? 1) - (roomTypeDefinition(a).propUsePriority ?? 1) ||
    Number(b === actor.room) - Number(a === actor.room));
  for (const room of rooms) {
    if (room !== actor.room && room.cell) continue;
    for (const prop of target ? [target.prop] : room.props) {
      const occupancy = prop.kind.occupancy ?? prop.kind.standingUse;
      if (!room.props.includes(prop) || !occupancy || !accepts(occupancy) || prop.broken || prop.occupant) continue;
      if (!prop.kind.occupancy && !(actor instanceof Agent)) continue;
      const points = prop.kind.occupancy ? [prop.standPoint(room)] : freeStandingSlots(prop, room).map(({ point }) => point);
      for (const point of points) {
        if (!point) continue;
        if (room === actor.room) {
          if (room.canReach(actor, point, actor instanceof Agent && actor.ghost)) {
            return { kind: 'use', room, prop, point, occupancy };
          }
        } else {
          const step = routeTo(room, point);
          if (step) return { kind: 'travel', room, prop, step, occupancy };
        }
      }
    }
  }
  return undefined;
}

/** Owns a standing slot from the start of the approach through completion or cancellation. */
export function useStandingProp(prop: Prop): Task {
  const use = prop.kind.standingUse;
  if (!use) throw new Error(`${prop.type} has no standing-use definition.`);
  let room: Room;
  let walk: Task;
  let washing = false;
  let remaining = 0;
  const refresh = (agent: Agent) => {
    for (const id of use.statuses ?? []) agent.statuses.apply(id);
  };
  const release = (agent: Agent, world: World) => {
    if (!washing) walk?.end?.(agent, world);
    standingUsers.get(prop)?.delete(agent);
  };
  return {
    activity: use.activity,
    interruptible: true,
    start(agent, world) {
      if (standingUsers.get(prop)?.has(agent)) {
        if (!washing) walk.start?.(agent, world);
        return;
      }
      room = agent.room;
      const slot = freeStandingSlots(prop, room).find(({ point }) => room.canReach(agent, point, agent.ghost));
      if (!slot) {
        agent.setPlan(world, []);
        return;
      }
      let users = standingUsers.get(prop);
      if (!users) standingUsers.set(prop, users = new Map());
      users.set(agent, slot.slot);
      remaining = range(use.seconds.min, use.seconds.max);
      walk = walkTo(slot.point, `Heading to the ${prop.type.replaceAll('_', ' ')}`);
      walk.start?.(agent, world);
    },
    update(agent, world, dt) {
      if (agent.room !== room || prop.broken || !room.props.includes(prop)) {
        agent.setPlan(world, []);
        return false;
      }
      if (!washing) {
        if (!walk.update(agent, world, dt)) return false;
        washing = true;
        agent.moving = false;
        agent.facing = prop.interactionFacing;
        refresh(agent);
        return false;
      }
      refresh(agent);
      remaining -= dt;
      return remaining <= 0;
    },
    end: release,
    cancel: release,
  };
}

/** The occupation starts at the entrance and is released on completion or interruption. */
export function useProp(prop: Prop, seconds: number, activity: string, complete?: (agent: Agent, world: World) => void): Task {
  let remaining = seconds;
  return {
    activity,
    interruptible: true,
    start(agent, world) {
      if (!prop.enter(agent)) agent.setPlan(world, []);
      else agent.facing = prop.interactionFacing;
    },
    update(agent, world, dt) {
      if (agent.insideProp !== prop || prop.broken || !agent.room.props.includes(prop)) {
        agent.setPlan(world, []);
        return false;
      }
      remaining -= dt;
      if (remaining > 0) return false;
      complete?.(agent, world);
      return true;
    },
    end(agent) {
      prop.leave(agent);
    },
  };
}

/** Continue a voluntary trip across room transitions, or choose another prop if it became unavailable. */
export function planPropTrip(agent: Agent, world: World, target?: PropTarget): Task[] | undefined {
  const routeTo = (room: Room, point: Point) => stepTowardRoom(world, agent, room, point);
  const destination = (target && findPropDestination(agent, world, () => true, routeTo, target)) ??
    findPropDestination(agent, world, () => true, routeTo);
  if (!destination) {
    agent.propTrip = undefined;
    return undefined;
  }
  const { prop, room, occupancy } = destination;
  if (destination.kind === 'travel') {
    agent.propTrip = { room, prop };
    const task = 'inside' in destination.step
      ? exitThroughDoor(destination.step, 1, `Heading to the ${prop.type.replaceAll('_', ' ')}`)
      : rideElevatorOut(destination.step);
    return [task];
  }
  agent.propTrip = undefined;
  if (prop.kind.standingUse && !prop.kind.occupancy) return [useStandingProp(prop)];
  const walk = walkTo(destination.point, `Heading to the ${prop.type.replaceAll('_', ' ')}`);
  return [{
    ...walk,
    update(actor, world, dt) {
      if (prop.broken || prop.occupant || !room.props.includes(prop)) {
        actor.setPlan(world, []);
        return false;
      }
      return walk.update(actor, world, dt);
    },
  }, useProp(prop, range(occupancy.seconds.min, occupancy.seconds.max), occupancy.activity)];
}
