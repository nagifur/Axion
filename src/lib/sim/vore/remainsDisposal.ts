import type { Agent, Task } from '../actors/agent.ts';
import { distance } from '../rooms/navMap.ts';
import type { Prop } from '../props/prop.ts';
import { findPropDestination, useProp } from '../props/propUse.ts';
import type { Remains } from './remains.ts';
import type { Door, Point, Room } from '../rooms/room.ts';
import { stepTowardRoom } from '../facility/routing.ts';
import { wait, walkTo } from '../actors/tasks.ts';
import { exitThroughDoor, rideElevatorOut } from '../facility/transport.ts';
import type { VoreActor } from './vore.ts';
import type { World } from '../world.ts';

export const DISPOSAL_TRAVEL_ACTIVITY = 'Finding a place to dispose of remains';

export interface DisposalSite {
  kind: 'place';
  room: Room;
  point: Point;
  remains: Remains;
  requiresPrivacy: boolean;
  prop?: Prop;
}

/** Visible, living occupants count as witnesses, including creatures. */
function hasWitness(world: World, actor: VoreActor, room: Room): boolean {
  return world.actorsIn(room).some((other) => other !== actor && !other.dead && !other.insideProp);
}

/** An urgent activity or an immediate threat always wins over disposal. */
function calmForDisposal(actor: VoreActor, world: World): boolean {
  if (actor.actorKind === 'creature') return actor.idle || (!!actor.insideProp && actor.onCamera && !actor.dead &&
    !actor.held && !actor.escort && !actor.statuses.blocksActions);
  return (actor.exposed || !!actor.insideProp) && !actor.removed && !actor.held && !actor.swallowed &&
    !actor.dead && !actor.statuses.blocksActions &&
    !actor.conversation && !actor.staffEscort && !actor.security?.target && !actor.urgent &&
    !actor.statuses.has('scared') && !world.creaturesIn(actor.room).some((creature) => creature.loose);
}

export function canContinueDisposal(actor: VoreActor, world: World, site: DisposalSite): boolean {
  return actor.room === site.room && actor.vore.remains.includes(site.remains) && calmForDisposal(actor, world) &&
    (!site.prop || (site.room.props.includes(site.prop) && !site.prop.broken &&
      (!site.prop.occupant || site.prop.occupant === actor))) &&
    (!site.requiresPrivacy || !hasWitness(world, actor, site.room));
}

function corner(room: Room, actor: VoreActor): Point {
  const points = [
    { x: 0, y: 0 }, { x: room.width - 1, y: 0 },
    { x: 0, y: room.height - 1 }, { x: room.width - 1, y: room.height - 1 },
  ].map((point) => room.nearestWalkable(point, actor))
    .filter((point) => room.canReach(actor, point, actor.actorKind === 'agent' && actor.ghost));
  points.sort((a, b) => distance(a, actor) - distance(b, actor));
  return points[0] ?? room.nearestWalkable(actor);
}

/** Prefer a free, reachable flushing prop, then an empty restroom or room, then a corner. */
export function planDisposal<Step extends Door | Room>(
  actor: VoreActor, world: World, routeTo: (room: Room, point?: Point) => Step | undefined,
): DisposalSite | { kind: 'travel'; step: Step } | undefined {
  const remains = actor.vore.remains.find((pile) => pile.wait <= 0);
  if (!remains || !calmForDisposal(actor, world)) return undefined;
  const toilet = findPropDestination(actor, world, (occupancy) => occupancy.flushRemains === true, routeTo);
  if (toilet) {
    if (toilet.kind === 'travel') return { kind: 'travel', step: toilet.step };
    return { kind: 'place', room: toilet.room, point: toilet.point, prop: toilet.prop, remains, requiresPrivacy: false };
  }
  const { room } = actor;
  const rooms = world.rooms.filter((candidate) => candidate === room || !candidate.cell)
    .sort((a, b) => Number(b.restroom) - Number(a.restroom) || Number(b === room) - Number(a === room));
  for (const candidate of rooms) {
    if (hasWitness(world, actor, candidate)) continue;
    if (candidate === room) {
      return { kind: 'place', room, point: room.nearestWalkable(actor), remains, requiresPrivacy: true };
    }
    const step = routeTo(candidate);
    if (step) return { kind: 'travel', step };
  }
  return { kind: 'place', room, point: corner(room, actor), remains, requiresPrivacy: false };
}

/** Staff replan after each room or elevator transition, just like work trips. */
export function planRemainsDisposal(agent: Agent, world: World): Task[] | undefined {
  const destination = planDisposal(agent, world, (room, point) => stepTowardRoom(world, agent, room, point));
  if (!destination) return undefined;
  if (destination.kind === 'travel') {
    const task = 'inside' in destination.step
      ? exitThroughDoor(destination.step, 1, DISPOSAL_TRAVEL_ACTIVITY)
      : rideElevatorOut(destination.step);
    return [Object.assign(task, { remainsDisposal: 'travel' as const })];
  }

  const { point, remains, prop } = destination;
  const { activity, seconds } = remains.disposal;
  const atSite = (task: Task, phase: NonNullable<Task['remainsDisposal']>): Task => ({
    ...task,
    remainsDisposal: phase,
    update(actor, world, dt) {
      if (canContinueDisposal(actor, world, destination)) return task.update(actor, world, dt);
      actor.setPlan(world, []);
      return false;
    },
  });
  if (prop) {
    const walk = walkTo(point, DISPOSAL_TRAVEL_ACTIVITY);
    const use = useProp(prop, seconds, activity, (actor, world) => world.vore.finishDisposal(actor, remains, prop));
    return [atSite(walk, 'travel'), atSite(use, 'activity')];
  }
  const timedActivity = wait(seconds, activity);
  let elapsed = 0;
  return [
    atSite(walkTo(point, DISPOSAL_TRAVEL_ACTIVITY), 'travel'),
    atSite({
      ...timedActivity,
      update(actor, world, dt) {
        const from = elapsed;
        elapsed += Math.max(0, dt);
        world.vore.disposalProgress(actor, remains, from, elapsed);
        if (!timedActivity.update(actor, world, dt)) return false;
        world.vore.finishDisposal(actor, remains);
        return true;
      },
    }, 'activity'),
  ];
}
