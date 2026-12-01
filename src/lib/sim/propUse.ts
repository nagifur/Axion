import { Agent, type Task } from './agent.ts';
import type { Prop } from './prop.ts';
import type { PropType } from './propTypes.ts';
import { range } from './random.ts';
import type { Door, Point, Room } from './room.ts';
import { stepTowardRoom } from './routing.ts';
import { walkTo } from './tasks.ts';
import { exitThroughDoor, rideElevatorOut } from './transport.ts';
import type { VoreActor } from './vore.ts';
import type { World } from './world.ts';

type Occupancy = NonNullable<PropType['occupancy']>;
export type PropTarget = { room: Room; prop: Prop };
export type PropDestination<Step> = ({ occupancy: Occupancy } & PropTarget) & (
  | { kind: 'use'; point: Point }
  | { kind: 'travel'; step: Step }
);

/** Find an unoccupied prop whose entrance is reachable, including from the destination room's entrance. */
export function findPropDestination<Step extends Door | Room>(
  actor: VoreActor, world: World, accepts: (occupancy: Occupancy) => boolean,
  routeTo: (room: Room, point: Point) => Step | undefined, target?: PropTarget,
): PropDestination<Step> | undefined {
  const rooms = target ? [target.room] : [...world.rooms].sort((a, b) => Number(b === actor.room) - Number(a === actor.room));
  for (const room of rooms) {
    if (room !== actor.room && room.cell) continue;
    for (const prop of target ? [target.prop] : room.props) {
      const occupancy = prop.kind.occupancy;
      if (!room.props.includes(prop) || !occupancy || !accepts(occupancy) || prop.broken || prop.occupant) continue;
      const point = prop.standPoint(room);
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
  return undefined;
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
