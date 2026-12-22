import type { Agent, Task } from './agent.ts';
import type { Facing, Point, Spot } from '../rooms/room.ts';
import type { Prop } from '../props/prop.ts';
import type { CameraActor, World } from '../world.ts';
import type { SchedulePeriod } from './schedule.ts';
import { GRAVITY } from '../rooms/particles.ts';
import { chance, range } from '../random.ts';
import { distanceToRect } from '../rooms/navMap.ts';
import { tryElectricalShock } from '../props/electrical.ts';
import { roomTypeDefinition } from '../rooms/roomTypes.ts';
import { recordSatisfaction } from './satisfaction.ts';

// General-purpose tasks: walking, waiting, resting, falling and tripping.

/** Radius around their feet in which a trip can hit a prop. */
export const TRIP_PROP_REACH = 12;
/** Chance that a trip or fall breaks the nearest eligible prop. */
export const TRIP_PROP_BREAK_CHANCE = 0.1;
/** Base chance per walking second of tripping for clumsy characters. */
const CLUMSY_TRIP_CHANCE = 0.006;
const FALL_LANDING_DEPTH = 24;
type TripCause = 'trip' | 'fall' | 'earthquake' | { bumpedInto: string };

export function walkTo(target: Point, activity = 'Walking', speedMul = 1): Task {
  let path: Point[] = [];
  return {
    activity,
    interruptible: true,
    start(agent, world) {
      const route = agent.room.route(agent, target, agent.ghost);
      if (!route) {
        world.log(`${agent.character.name} cannot reach ${activity.toLowerCase()} in ${agent.room.name}.`, 'warn');
        agent.setPlan(world, []);
        return;
      }
      path = route;
    },
    update(agent, world, dt) {
      if (!path.length) return true;
      const tripChance = (agent.character.behavior.clumsy ? CLUMSY_TRIP_CHANCE : 0) + agent.statuses.tripChancePerSecond;
      if (tripChance > 0 && !agent.impostor && chance(dt * tripChance)) {
        agent.interrupt(world, trip());
        return false;
      }
      return agent.moveAlongPath(path, dt, speedMul, world.crowd);
    },
  };
}

export function wait(seconds: number, activity: string, facing?: Facing): Task {
  let left = seconds;
  return {
    activity,
    interruptible: true,
    start(agent) {
      if (facing) agent.facing = facing;
    },
    update(_agent, _world, dt) {
      left -= dt;
      return left <= 0;
    },
  };
}

export function fallMotion() {
  let velocity = 0;
  let landingY: number | undefined;
  return (actor: CameraActor, world: World, dt: number) => {
    const seconds = Math.max(0, dt);
    const nextY = actor.y + velocity * seconds + 0.5 * GRAVITY * seconds * seconds;
    velocity += GRAVITY * seconds;
    // Sweep every crossed pixel so even a long frame cannot skip a thin green floor.
    for (let y = Math.round(actor.y); y <= Math.min(Math.round(nextY), actor.room.height - 1); y++) {
      if (!actor.room.isFloor(actor.x, y)) continue;
      if (landingY === undefined) {
        let bottom = y;
        while (bottom < Math.min(y + FALL_LANDING_DEPTH, actor.room.height - 1)
          && actor.room.isFloor(actor.x, bottom + 1)) bottom++;
        landingY = Math.floor(range(y, bottom + 1));
      }
      if (y < landingY) continue;
      actor.y = y;
      return true;
    }
    actor.y = nextY;
    if (actor.y - actor.height <= actor.room.height) return false;
    const point = actor.room.nearestWalkable({ x: actor.x, y: actor.room.height - 1 });
    actor.x = point.x;
    actor.y = point.y;
    world.log(`${actor.character.name} fell out of view and returned to nearby floor in the ${actor.room.name}.`, 'muted');
    return true;
  };
}

export function fall(): Task {
  const advance = fallMotion();
  return {
    activity: 'Falling',
    interruptible: false,
    falling: true,
    start(agent) {
      agent.say('!', 1.3);
    },
    update(agent, world, dt) {
      if (advance(agent, world, dt)) {
        agent.setPlan(world, []);
        agent.interrupt(world, trip('fall'));
      }
      return false;
    },
  };
}

export function trip(cause: TripCause = 'trip'): Task {
  let left = 1.3;
  let attemptedBreak = false;
  return {
    activity: 'Picking themselves up',
    interruptible: false,
    tripping: true,
    start(agent, world) {
      agent.shake = 0.5;
      agent.say('!', 1.3);
      const description = cause === 'fall' ? 'fell and hit the floor'
        : cause === 'earthquake' ? 'lost their footing in the earthquake'
        : typeof cause === 'object' ? `lost their footing after colliding with ${cause.bumpedInto}`
        : 'tripped over their own feet';
      world.log(`${agent.character.name} ${description} in the ${agent.room.name}.`, 'muted');
      world.achieve('watch-your-step', agent.room);
      if (!attemptedBreak) {
        attemptedBreak = true;
        recordSatisfaction(agent, 'trip');
        breakNearbyProp(agent, world, cause);
      }
    },
    update(_agent, _world, dt) {
      left -= dt;
      return left <= 0;
    },
  };
}

function breakNearbyProp(agent: Agent, world: World, cause: TripCause) {
  let nearest: Prop | undefined;
  let nearestDistance = Infinity;
  for (const prop of agent.room.props) {
    if (!prop.breakable || prop.broken) continue;
    const distance = distanceToRect(agent, prop.impactBounds);
    if (distance <= TRIP_PROP_REACH && distance < nearestDistance) {
      nearest = prop;
      nearestDistance = distance;
    }
  }
  if (nearest && chance(TRIP_PROP_BREAK_CHANCE * agent.statuses.breakChanceMultiplier) && nearest.break()) {
    reportPropBreak(agent, world, nearest, cause);
  }
}

export function rest(agent: Agent, spot: Spot, world: World, period: SchedulePeriod): Task {
  const nightOwl = world.isNight() ? 1.4 : 1;
  const sleeping = chance(agent.character.behavior.napChance * nightOwl * (period === 'work' ? 0.15 : 1) *
    (roomTypeDefinition(agent.room).napMultiplier ?? 1));
  const onChair = spot.kind === 'chair';
  const activity = period === 'lunch' ? 'Having lunch'
    : period === 'work' && onChair ? 'Working at the table'
    : period === 'free' && onChair ? 'Relaxing at the table' : 'Taking a break';
  const duration = sleeping ? range(25, 50) : (period === 'work' ? range(30, 60) : range(8, 18));
  const task = sleeping ? undefined : wait(duration, activity, spot.facing);
  let attempted = false;
  let checkedShock = false;
  let started = false;
  let usedProp: Prop | undefined;
  const release = (actor: Agent) => usedProp?.setUser(actor, false);
  return {
    activity,
    interruptible: !sleeping,
    sitting: true,
    exertion: !sleeping && period === 'work' && onChair ? 'working' : 'idle',
    start(agent, world) {
      if (!attempted) {
        attempted = true;
        if (!spot.prop.broken) breakPropOnUse(agent, world, spot.prop);
      }
      if (!spot.prop.broken) {
        if (!started) {
          started = true;
          usedProp = spot.prop;
          usedProp.setUser(agent, true);
          if (sleeping) {
            agent.facing = spot.facing;
            if (agent.statuses.apply('napping', duration)) {
              world.log(`${agent.character.name} dozed off in the ${agent.room.name}.`, 'muted');
            }
          } else {
            task?.start?.(agent, world);
          }
        } else if (!sleeping) {
          task?.start?.(agent, world);
        }
      }
    },
    update(agent, world, dt) {
      if (dt > 0 && spot.prop.broken && !checkedShock) {
        checkedShock = true;
        if (tryElectricalShock(agent, world, spot.prop)) return false;
      }
      if (spot.prop.broken) return true;
      if (sleeping) return !agent.statuses.has('napping');
      const done = task!.update(agent, world, dt);
      if (done && period !== 'work') recordSatisfaction(agent, 'rest');
      return done;
    },
    end(agent, world) {
      release(agent);
      if (started) {
        if (sleeping) agent.statuses.remove('napping');
        else task?.end?.(agent, world);
      }
      if (spot.prop.broken && agent.spot === spot) agent.spot = undefined;
    },
    cancel: release,
  };
}

export function breakPropOnUse(agent: Agent, world: World, prop: Prop): boolean {
  if (!prop.breakOnUse(agent.statuses.breakChanceMultiplier)) return false;
  reportPropBreak(agent, world, prop);
  return true;
}

function reportPropBreak(agent: Agent, world: World, prop: Prop, cause?: TripCause) {
  agent.say('!', 1.5);
  const name = prop.type.replaceAll('_', ' ');
  const action = cause === 'fall' ? 'fell' : cause === 'earthquake' ? 'lost their footing in the earthquake' : 'tripped';
  const message = cause
    ? `${agent.character.name} broke the ${name} when they ${action} in the ${agent.room.name}.`
    : `${agent.character.name}'s ${name} broke in the ${agent.room.name}.`;
  world.log(message, 'warn');
}
