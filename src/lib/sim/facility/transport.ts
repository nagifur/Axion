import type { Agent, Task } from '../actors/agent.ts';
import { directionTo, type Door, type Point, type Room } from '../rooms/room.ts';
import type { World } from '../world.ts';
import type { ElevatorRequest } from './elevator.ts';
import { distance } from '../rooms/navMap.ts';
import { chance, pick, range, weightedPick } from '../random.ts';
import { wait, walkTo } from '../actors/tasks.ts';
import { stepTowardRoom } from './routing.ts';
import { roomTypeDefinition } from '../rooms/roomTypes.ts';

// Tasks that move agents between rooms or in and out of the facility: doors, elevators and walls.

/** Longest an agent waits at a closed passage before abandoning the crossing. */
const DOOR_WAIT_LIMIT = 5;
/** Seconds one person needs to haul a jammed door from closed to fully open. */
const PRY_SECONDS = 6;
/** Speed multiplier for hurried exits, such as an unmasked impostor running for the door. */
const HURRY_SPEED = 2.2;
/** Room pixels around the elevator's front where riders wait or step out, so they do not stack. */
const ELEVATOR_WAIT_SPREAD = 10;
const ELEVATOR_EXIT_SPREAD = { x: 14, y: { min: 2, max: 14 } };
/** Chance a ghost leaves through the wall when it also has a door or elevator to use. */
const GHOST_WALL_EXIT_CHANCE = 0.5;
/** Chance to take the elevator when both it and an exit door are within reach. */
const ELEVATOR_EXIT_CHANCE = 0.65;
/** Ghosts phase through walls at this fraction of the walking speed. */
const WALL_PHASE_SPEED = 0.6;
/** The wall line sits above the floor's top edge by `wall`; ghosts fade between it and `floor` below that edge. */
export const WALL_PHASE_OFFSET = { wall: 3, floor: 7 };
/** How long someone with no reachable way out stands by before looking again. */
const NO_EXIT_WAIT_SECONDS = 2;

/** Walks to the elevator, waits for the car, and rides it to `destination` (another floor on camera) or off camera. */
export function rideElevatorOut(destination?: Room): Task {
  let path: Point[] = [];
  let request: ElevatorRequest | undefined;
  let unreachable = false;
  let boarding = false;
  const cancelRequest = (agent: Agent) => {
    if (request) {
      request.cancelled = true;
      agent.layer = 'room';
    }
  };
  return {
    activity: 'Heading to the elevator',
    interruptible: false,
    transport: true,
    get draggable() { return !boarding; },
    start(agent, world) {
      if (request) return; // Resuming in the queue must keep the original place in line.
      const { front } = agent.room.elevator!;
      const waitSpot = agent.room.nearestWalkable({ x: front.x + Math.round(range(-ELEVATOR_WAIT_SPREAD, ELEVATOR_WAIT_SPREAD)), y: front.y });
      const route = routeOrDropTrip(agent, world, waitSpot, 'the elevator');
      if (route) path = route;
      else unreachable = true;
    },
    update(agent, world, dt) {
      if (unreachable) return true;
      if (path.length) {
        agent.moveAlongPath(path, dt, 1, world.crowd);
        return false;
      }
      const elevator = agent.room.elevator!;
      if (!request) {
        const direction = destination ? directionTo(agent.room, destination) : undefined;
        request = world.elevatorFor(agent.room)!.request('depart', agent, { destination, direction });
        agent.facing = 'back';
        agent.activity = destination ? `Waiting for the elevator to ${destination.label}` : 'Waiting for the elevator';
      }
      if (request.board && !request.ready) {
        boarding = true;
        agent.activity = 'Taking the elevator';
        if (agent.y < elevator.thresholdY) agent.layer = 'inside';
        if (agent.moveToward(request.inside ?? elevator.inside, dt)) {
          agent.facing = 'front';
          request.ready = true;
        }
      }
      return false;
    },
    end: cancelRequest,
    cancel: cancelRequest,
  };
}

/** Steps out of an elevator car that has arrived on this floor. */
export function rideElevatorIn(request: ElevatorRequest): Task {
  let exit: Point | undefined;
  return {
    activity: 'Arriving by elevator',
    interruptible: false,
    transport: true,
    update(agent, _world, dt) {
      if (!request.board) return false;
      const elevator = agent.room.elevator!;
      exit ??= agent.room.nearestWalkable({
        x: elevator.front.x + Math.round(range(-ELEVATOR_EXIT_SPREAD.x, ELEVATOR_EXIT_SPREAD.x)),
        y: elevator.front.y + Math.round(range(ELEVATOR_EXIT_SPREAD.y.min, ELEVATOR_EXIT_SPREAD.y.max)),
      });
      const done = agent.moveToward(exit, dt);
      if (agent.y > elevator.thresholdY) {
        agent.layer = 'room';
        request.ready = true;
      }
      return done;
    },
    end(agent) {
      // Interrupted before stepping out: free the elevator and walk out from where they are.
      if (!request.ready) {
        request.ready = true;
        agent.layer = 'room';
      }
    },
    cancel(agent) {
      request.cancelled = true;
      agent.layer = 'room';
    },
  };
}

/** Walks through a linked door or out of the facility; an unlinked cell cannot be entered. */
export function exitThroughDoor(door: Door, speedMul = 1, activity = 'Heading out'): Task {
  let path: Point[] = [];
  let fading = false;
  let waited = 0;
  let unreachable = false;
  let crossing = false;
  return {
    activity,
    interruptible: false,
    transport: true,
    get draggable() { return !crossing; },
    passageDoor: door,
    start(agent, world) {
      if (door.cell && !door.to) {
        unreachable = true;
        world.log(`${agent.character.name} cannot enter the ${door.id} cell in ${agent.room.name}: no cell room is connected.`, 'warn');
        dropTrip(agent, world);
        return;
      }
      const route = routeOrDropTrip(agent, world, door.inside, `the ${door.id} door`);
      if (route) path = route;
      else unreachable = true;
    },
    update(agent, world, dt) {
      if (unreachable) return true;
      if (!fading) {
        fading = agent.moveAlongPath(path, dt, speedMul, world.crowd);
        return false;
      }
      const physical = world.passageDoorFor(door);
      if (physical && !world.canAgentCross(agent, door)) {
        giveUpOnDoor(agent, world, door);
        world.log(`Access denied: ${agent.character.name} cannot use the ${door.id} door in ${agent.room.name}.`, 'warn');
        return true;
      }
      if (physical && !physical.passable) {
        // Never stay half-faded in a closing doorway: wait visibly at the threshold instead.
        agent.x = door.inside.x;
        agent.y = door.inside.y;
        agent.alpha = 1;
        crossing = false;
        waited += Math.max(0, dt);
        if (waited < DOOR_WAIT_LIMIT) return false;
        giveUpOnDoor(agent, world, door);
        world.log(`${agent.character.name} gave up waiting for the ${door.id} door in ${agent.room.name}.`, 'warn');
        return true;
      }
      waited = 0;
      crossing = true;
      const total = Math.max(1, distance(door.outside, door.inside));
      const reached = agent.moveToward(door.outside, dt, speedMul);
      poseInDoorway(agent, door, 'out');
      agent.alpha = Math.max(0, distance(door.outside, agent) / total);
      if (reached) {
        if (door.to) world.transfer(agent, door);
        else world.remove(agent, door.id);
      }
      return reached;
    },
  };
}

/** Intentionally opens a passage without crossing it. */
export function openPassageDoor(door: Door): Task {
  return {
    activity: `Open ${door.id} cell door`,
    interruptible: false,
    passageDoor: door,
    start(agent) {
      agent.facing = 'back';
      agent.face(door.outside);
    },
    update(agent, world) {
      const state = world.passageDoorFor(door);
      if (!state || !state.powered || state.broken || state.panelBroken || !world.canAgentUsePassage(agent, door)) {
        world.log(`${agent.character.name} cannot open the ${door.id} cell door in ${agent.room.name}: check power, damage, and access.`, 'warn');
        agent.say('?', 1.5);
        return true;
      }
      return state.open >= 1;
    },
  };
}

/** Clears the failed trip: the agent stops leaving and drops its plan. */
function dropTrip(agent: Agent, world: World) {
  agent.leaving = false;
  agent.setPlan(world, []);
}

/** Routes to `to` inside the agent's room; when no route exists, logs it and drops the trip. */
function routeOrDropTrip(agent: Agent, world: World, to: Point, destination: string): Point[] | undefined {
  const route = agent.room.route(agent, to, agent.ghost);
  if (route) return route;
  world.log(`${agent.character.name} cannot reach ${destination} in ${agent.room.name}.`, 'warn');
  dropTrip(agent, world);
  return undefined;
}

/** Puts the agent back at the threshold, visible and pickable, and drops the failed trip. */
export function returnToThreshold(agent: Agent, world: World, door: Door) {
  agent.x = door.inside.x;
  agent.y = door.inside.y;
  agent.alpha = 1;
  dropTrip(agent, world);
}

function giveUpOnDoor(agent: Agent, world: World, door: Door) {
  returnToThreshold(agent, world, door);
  agent.say('?', 1.5);
}

/** Desperate staff walk up to a jammed door and haul it fully open; it then stays stuck open until repaired. */
export function pryDoorOpen(door: Door): Task {
  let path: Point[] | null = null;
  let prying = false;
  return {
    activity: `Prying open the ${door.id} door`,
    interruptible: false,
    exertion: 'working',
    start(agent) {
      path = agent.room.route(agent, door.inside, agent.ghost);
    },
    update(agent, world, dt) {
      const state = world.passageDoorFor(door);
      if (!path || !state || !agent.room.doors.includes(door) || !world.canAgentForcePassage(agent, door)) return true;
      if (!prying) {
        if (!agent.moveAlongPath(path, dt, 1, world.crowd)) return false;
        prying = true;
        agent.facing = 'back';
        agent.face(door.outside);
        world.log(`${agent.character.name} is prying open the jammed ${door.id} door in the ${agent.room.name}.`, 'warn');
      }
      state.pry(Math.max(0, dt) / PRY_SECONDS);
      if (state.open < 1) return false;
      world.log(`${agent.character.name} forced the ${door.id} door in the ${agent.room.name} open.`, 'warn');
      return true;
    },
  };
}

/** Walks through a door into the neighbouring room on camera. */
export function headToNextRoom(world: World, door: Door, speedMul = 1): Task {
  return exitThroughDoor(door, speedMul, `Heading to the ${world.room(door.to!.room)?.name ?? 'next room'}`);
}

/** One hop of a longer trip, as returned by the routing helpers: through a door, or by elevator to another floor. */
export function travelStep(world: World, step: Door | Room, activity?: string, speedMul = 1): Task {
  const task = 'inside' in step ? headToNextRoom(world, step, speedMul) : rideElevatorOut(step);
  // Assigned, not spread: a spread would freeze the live `draggable` getter.
  return activity === undefined ? task : Object.assign(task, { activity });
}

export function enterThroughDoor(door: Door): Task {
  return {
    activity: 'Arriving',
    interruptible: false,
    transport: true,
    passageDoor: door,
    update(agent, world, dt) {
      const physical = door.appearance || door.to ? world.passageDoorFor(door) : undefined;
      if (physical && !world.canAgentCross(agent, door)) {
        world.log(`Access denied: ${agent.character.name} cannot enter through the ${door.id} door in ${agent.room.name}.`, 'warn');
        // Someone coming from another room is already inside; only refused arrivals from outside are turned away.
        if (door.to) giveUpOnDoor(agent, world, door);
        else if (agent.alpha < 1) world.remove(agent, door.id);
        return true;
      }
      if (physical && !physical.passable) return false;
      const total = Math.max(1, distance(door.outside, door.inside));
      const reached = agent.moveToward(door.inside, dt);
      poseInDoorway(agent, door, 'in');
      agent.alpha = Math.min(1, 1 - distance(door.inside, agent) / total);
      return reached;
    },
  };
}

/** Keep north/south doorway movement facing along the door, even when the entry path is diagonal. */
function poseInDoorway(agent: Agent, door: Door, direction: 'in' | 'out') {
  if (door.side !== 'north' && door.side !== 'south') return;
  const awayFromCamera = (door.side === 'north') === (direction === 'out');
  agent.facing = awayFromCamera ? 'back' : 'front';
}

/** Ghosts don't need doors: they fade in or out through the back wall. */
export function phaseThroughWall(direction: 'in' | 'out'): Task {
  let wallY = 0;
  let floorY = 0;
  let path: Point[] = [];
  return {
    activity: direction === 'in' ? 'Phasing in' : 'Phasing through the wall',
    interruptible: false,
    transport: true,
    start(agent) {
      const top = agent.room.topFloorY(agent.x) ?? agent.y;
      wallY = top - WALL_PHASE_OFFSET.wall;
      floorY = top + WALL_PHASE_OFFSET.floor;
      path = direction === 'out' ? [{ x: agent.x, y: floorY }, { x: agent.x, y: wallY }] : [{ x: agent.x, y: floorY }];
    },
    update(agent, world, dt) {
      if (!path.length) return true;
      agent.moveAlongPath(path, dt, WALL_PHASE_SPEED);
      if (direction === 'out' && path.length <= 1) {
        agent.alpha = Math.max(0, (agent.y - wallY) / (floorY - wallY));
        if (!path.length) world.remove(agent, 'wall');
      }
      if (direction === 'in') agent.alpha = Math.min(1, (agent.y - wallY) / (floorY - wallY));
      return path.length === 0;
    },
  };
}

/**
 * A weighted pick among other rooms with a busier entrance than this one, which people
 * would rather leave through (see `entranceWeight`); undefined when none is reachable.
 */
function preferredExitTrip(agent: Agent, world: World, hasExit: boolean): Task | undefined {
  const { room } = agent;
  const currentWeight = hasExit ? roomTypeDefinition(room).entranceWeight ?? 1 : 1;
  const preferred = world.rooms.flatMap((candidate) => {
    const weight = roomTypeDefinition(candidate).entranceWeight ?? 1;
    if (candidate === room || candidate.cell || weight <= currentWeight) return [];
    const points = [
      ...(candidate.elevator ? [candidate.elevator.front] : []),
      ...candidate.outerDoors.filter((door) => world.canAgentUsePassage(agent, door)).map((door) => door.inside),
    ];
    for (const point of points) {
      const step = stepTowardRoom(world, agent, candidate, point);
      if (step) return [{ weight, step }];
    }
    return [];
  });
  const trip = weightedPick(preferred);
  if (!trip) return undefined;
  return travelStep(world, trip.step);
}

/** Tasks that take the agent out of the facility: through this room's way out, or towards the nearest room with one. */
export function leaveFacility(agent: Agent, world: World, hurry = false): Task[] {
  const { room } = agent;
  const doors = room.outerDoors.filter((door) => room.canReach(agent, door.inside, agent.ghost) && world.canAgentCross(agent, door));
  const elevator = room.elevator && room.canReach(agent, room.elevator.front, agent.ghost);
  const hasExit = !!elevator || doors.length > 0;
  const speed = hurry ? HURRY_SPEED : 1;
  agent.leaving = true;

  if (!hurry && !agent.ghost && !agent.security && !agent.impostor) {
    const trip = preferredExitTrip(agent, world, hasExit);
    if (trip) return [trip];
  }

  if (agent.ghost && (chance(GHOST_WALL_EXIT_CHANCE) || !hasExit)) {
    return [walkTo(room.randomFloorPoint()), phaseThroughWall('out')];
  }
  if (hurry) {
    // Running away: never stop to wait for the elevator if a door can be reached.
    if (doors.length) {
      const nearest = doors.reduce((best, door) => (distance(door.inside, agent) < distance(best.inside, agent) ? door : best));
      return [exitThroughDoor(nearest, speed)];
    }
    const step = world.doorTowardExit(room, true, agent, true);
    if (step) return [headToNextRoom(world, step, speed)];
  }
  if (!hasExit) {
    const step = world.doorTowardExit(room, false, agent, true);
    if (step) return [headToNextRoom(world, step, speed)];
    agent.leaving = false;
    return [wait(NO_EXIT_WAIT_SECONDS, 'Waiting for an exit')];
  }
  if (elevator && (!doors.length || chance(ELEVATOR_EXIT_CHANCE))) return [rideElevatorOut()];
  return [exitThroughDoor(pick(doors), speed)];
}
