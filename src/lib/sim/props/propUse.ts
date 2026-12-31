import type { Agent, Task } from '../actors/agent.ts';
import type { Prop } from './prop.ts';
import type { CheckInUse, PropActivity, StandingUse } from './propTypes.ts';
import { pick, random, range } from '../random.ts';
import type { Door, Point, Room } from '../rooms/room.ts';
import { assignRoom, ownedRoom, vacantRoom } from '../rooms/roomAssignments.ts';
import { routesTowardPoints, stepTowardRoom, workstationRooms } from '../facility/routing.ts';
import { wait, walkTo } from '../actors/tasks.ts';
import { exitThroughDoor, rideElevatorOut } from '../facility/transport.ts';
import type { VoreActor } from '../vore/vore.ts';
import type { World } from '../world.ts';
import { roomTypeDefinition, type RoomType } from '../rooms/roomTypes.ts';
import { scheduleFor } from '../actors/schedule.ts';
import { canVisitLevel } from '../actors/roster.ts';
import { changeSatisfaction, onMoraleBreak, recordSatisfaction } from '../actors/satisfaction.ts';

const standingUsers = new WeakMap<Prop, Map<Agent, number>>();

const headingTo = (prop: Prop): string => `Heading to the ${prop.displayName}`;

function refreshStatuses(agent: Agent, use: PropActivity) {
  for (const { id, duration } of use.statuses ?? []) agent.statuses.apply(id, duration);
}

/** How someone uses the prop on foot: an ordinary standing use or a check-in. */
export const standingUseOf = (prop: Prop): StandingUse | undefined => prop.kind.standingUse ?? prop.kind.checkIn;

/** Workstations are props whose standing use is a scheduled duty (`purpose: 'work'`). */
export const isWorkstation = (prop: Prop): boolean => prop.kind.standingUse?.purpose === 'work';

/** Powered interactions need operating equipment; other standing props just need to be intact. */
const standingUsable = (prop: Prop): boolean =>
  prop.kind.checkIn || isWorkstation(prop) ? prop.operating : !prop.broken;

export const onWorkDuty = (agent: Agent, world: World): boolean =>
  !agent.impostor && !agent.security && scheduleFor(agent.character, world.now()) === 'work';

/** Why the agent cannot check in at this prop right now, or undefined if they can. */
export function checkInRefusal(agent: Agent, world: World, prop: Prop): string | undefined {
  const checkIn = prop.kind.checkIn;
  if (!checkIn) return `The ${prop.displayName} is not a check-in desk`;
  if (!prop.operating) return `The ${prop.displayName} is not working`;
  if (agent.impostor) return `${agent.character.name} is not on the staff list`;
  const owned = ownedRoom(world, agent.character.id);
  if (owned) return `${agent.character.name} already has ${owned.name}`;
  if (!vacantRoom(world, checkIn.roomType)) return `No vacant ${checkIn.roomType} rooms`;
  return undefined;
}

function completeCheckIn(agent: Agent, world: World, prop: Prop, checkIn: CheckInUse) {
  const refusal = checkInRefusal(agent, world, prop);
  const room = refusal ? undefined : assignRoom(world, agent.character.id, checkIn.roomType);
  if (!room) {
    world.log(`${agent.character.name} could not check in: ${refusal}.`, 'muted');
    return;
  }
  prop.showConfirmation(checkIn.confirmSeconds);
  recordSatisfaction(agent, 'roomAssigned');
  world.log(`${agent.character.name} checked in and was assigned ${room.name}.`);
}

/** Free, distinct standing slots on the configured interaction side. Does not reserve or roll randomness. */
export function freeStandingSlots(prop: Prop, room: Room): { slot: number; point: Point }[] {
  if (!standingUsable(prop) || !room.props.includes(prop)) return [];
  const occupied = new Set(standingUsers.get(prop)?.values());
  const slots: { slot: number; point: Point }[] = [];
  for (const [slot, position] of (standingUseOf(prop)?.positions ?? []).entries()) {
    const point = prop.standPoint(room, position);
    if (point && !slots.some((other) => other.point.x === point.x && other.point.y === point.y)) slots.push({ slot, point });
  }
  return slots.filter(({ slot }) => !occupied.has(slot));
}

export type PropTarget = { room: Room; prop: Prop };
export type PropDestination<Step> = PropTarget & { occupancy: PropActivity } & (
  | { kind: 'use'; point: Point }
  | { kind: 'travel'; step: Step }
);

/** Find an unoccupied prop whose entrance is reachable, including from the destination room's entrance. */
export function findPropDestination<Step extends Door | Room>(
  actor: VoreActor, world: World, accepts: (use: PropActivity, prop: Prop, room: Room) => boolean,
  routeTo: (room: Room, point: Point) => Step | undefined, target?: PropTarget,
): PropDestination<Step> | undefined {
  const rooms = target ? [target.room] : [...world.rooms].sort((a, b) =>
    (roomTypeDefinition(b).propUsePriority ?? 1) - (roomTypeDefinition(a).propUsePriority ?? 1) ||
    Number(b === actor.room) - Number(a === actor.room));
  for (const room of rooms) {
    if (room !== actor.room && room.cell) continue;
    for (const prop of target ? [target.prop] : room.props) {
      const occupancy = prop.kind.occupancy ?? standingUseOf(prop);
      if (!room.props.includes(prop) || !occupancy || !accepts(occupancy, prop, room) || prop.broken || prop.occupant) continue;
      if (!prop.kind.occupancy && actor.actorKind !== 'agent') continue;
      const points = prop.kind.occupancy ? [prop.standPoint(room)] : freeStandingSlots(prop, room).map(({ point }) => point);
      for (const point of points) {
        if (!point) continue;
        if (room === actor.room) {
          if (room.canReach(actor, point, actor.actorKind === 'agent' && actor.ghost)) {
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

/** What finishing a standing use pays out: a room for a check-in, work credit, and satisfaction. */
function finishStandingUse(agent: Agent, world: World, prop: Prop, use: StandingUse) {
  const checkIn = prop.kind.checkIn;
  if (checkIn) completeCheckIn(agent, world, prop, checkIn);
  if (use.purpose === 'work') recordSatisfaction(agent, 'workSession');
  changeSatisfaction(agent, use.satisfaction);
}

/** Reserves the first free slot the agent can walk to, or returns undefined when there is none. */
function reserveStandingSlot(prop: Prop, agent: Agent): Point | undefined {
  const room = agent.room;
  const slot = freeStandingSlots(prop, room).find(({ point }) => room.canReach(agent, point, agent.ghost));
  if (!slot) return undefined;
  let users = standingUsers.get(prop);
  if (!users) standingUsers.set(prop, users = new Map());
  users.set(agent, slot.slot);
  return slot.point;
}

/** Owns a standing slot from the start of the approach through completion or cancellation. */
export function useStandingProp(prop: Prop): Task {
  const use = standingUseOf(prop);
  if (!use) throw new Error(`${prop.type} has no standing-use definition.`);
  const work = use.purpose === 'work';
  let room: Room | undefined;
  let walk: Task;
  let using = false;
  let remaining = 0;
  const stillUsable = (agent: Agent) => agent.room === room && standingUsable(prop) && room.props.includes(prop);
  const release = (agent: Agent, world: World) => {
    if (!using) walk?.end?.(agent, world);
    standingUsers.get(prop)?.delete(agent);
    prop.setUser(agent, false);
  };
  return {
    activity: use.activity,
    interruptible: true,
    get exertion() { return using && work ? 'working' : undefined; },
    reservationValid: work ? (agent, world) => !room || (stillUsable(agent) && onWorkDuty(agent, world)) : undefined,
    start(agent, world) {
      if (work && !onWorkDuty(agent, world)) {
        world.log(`${agent.character.name} cannot use the workstation: not on workstation duty.`, 'warn');
        agent.setPlan(world, []);
        return;
      }
      if (standingUsers.get(prop)?.has(agent)) {
        if (!using) walk.start?.(agent, world);
        return;
      }
      const point = reserveStandingSlot(prop, agent);
      if (!point) {
        agent.setPlan(world, []);
        return;
      }
      room = agent.room;
      remaining = range(use.seconds.min, use.seconds.max);
      walk = walkTo(point, headingTo(prop));
      walk.start?.(agent, world);
    },
    update(agent, world, dt) {
      if (!work && !stillUsable(agent)) {
        agent.setPlan(world, []);
        return false;
      }
      if (!using) {
        if (!walk.update(agent, world, dt)) return false;
        using = true;
        agent.moving = false;
        agent.facing = prop.interactionFacing;
        prop.setUser(agent, true);
        if (work) beginWork(agent, prop, use);
        refreshStatuses(agent, use);
        return false;
      }
      if (work && agent.workStint?.prop === prop) agent.workStint.worked += dt;
      refreshStatuses(agent, use);
      remaining -= dt;
      if (remaining > 0) return false;
      finishStandingUse(agent, world, prop, use);
      return true;
    },
    end: release,
    cancel: release,
  };
}

/** The occupation starts at the entrance and is released on completion or interruption. */
export function useProp(prop: Prop, seconds: number, activity: string, complete?: (agent: Agent, world: World) => void): Task {
  const use = prop.kind.occupancy;
  if (!use) throw new Error(`${prop.type} has no occupancy definition.`);
  let remaining = seconds;
  return {
    activity,
    interruptible: true,
    start(agent, world) {
      if (!prop.enter(agent)) agent.setPlan(world, []);
      else {
        agent.facing = prop.interactionFacing;
        refreshStatuses(agent, use);
      }
    },
    update(agent, world, dt) {
      if (agent.insideProp !== prop || prop.broken || !agent.room.props.includes(prop)) {
        agent.setPlan(world, []);
        return false;
      }
      refreshStatuses(agent, use);
      remaining -= dt;
      if (remaining > 0) return false;
      changeSatisfaction(agent, use.satisfaction);
      complete?.(agent, world);
      return true;
    },
    end(agent) {
      prop.leave(agent);
    },
  };
}

/**
 * Continue a voluntary trip across room transitions, or choose another prop if it became unavailable.
 * Ordinary trips never use check-in desks; a check-in trip (`checkInFor`, inferred from a desk target)
 * only uses desks for that room type where the agent can still check in.
 */
export function planPropTrip(
  agent: Agent, world: World, target?: PropTarget, checkInFor: RoomType | undefined = target?.prop.kind.checkIn?.roomType,
): Task[] | undefined {
  const accepts = (_use: PropActivity, prop: Prop) => checkInFor
    ? prop.kind.checkIn?.roomType === checkInFor && !checkInRefusal(agent, world, prop)
    : !prop.kind.checkIn && !isWorkstation(prop);
  return planTrip(agent, world, accepts, target);
}

const WORKSTATION_ROTATION = {
  // Most recent first. The number of penalties is also the per-worker history limit.
  recentUse: [9, 7, 5, 4, 3, 2, 1, 0.5],
  otherRoom: 4,
  extraHop: 2,
  otherFloor: 8,
};

/** A short in-place break that frees a station for a colleague when every other one is taken. */
const STEP_AWAY = { activity: 'Stretching', seconds: { min: 10, max: 25 } };

function beginWork(agent: Agent, prop: Prop, use: StandingUse) {
  if (agent.workTrip?.prop === prop) agent.propTrip = undefined;
  if (agent.workStint?.prop === prop) return;
  const limit = use.stint ? range(use.stint.min, use.stint.max) : Infinity;
  agent.workStint = { room: agent.room, prop, worked: 0, limit };
  const history = agent.workHistory;
  const prior = history.indexOf(prop);
  if (prior !== -1) history.splice(prior, 1);
  history.unshift(prop);
  if (history.length > WORKSTATION_ROTATION.recentUse.length) history.pop();
}

/** Score reachable stations once per new choice, not once per travel hop. */
function chooseWorkstation(
  agent: Agent, world: World, eligible: (prop: Prop, room: Room) => boolean, exclude?: Prop,
): PropDestination<Door | Room> | undefined {
  const { recentUse, otherRoom, extraHop, otherFloor } = WORKSTATION_ROTATION;
  const best: PropDestination<Door | Room>[] = [];
  let bestCost = Infinity;
  const consider = (cost: number, destination: PropDestination<Door | Room>) => {
    if (cost > bestCost) return;
    if (cost < bestCost) {
      bestCost = cost;
      best.length = 0;
    }
    best.push(destination);
  };
  const pending: (PropTarget & { occupancy: StandingUse; points: Point[]; cost: number })[] = [];
  const pointsByRoom = new Map<Room, Point[]>();
  for (const room of [agent.room, ...world.rooms.filter((room) => room !== agent.room)]) {
    const local = room === agent.room;
    const travelCost = local ? 0 : otherRoom + (room.level === agent.room.level ? 0 : otherFloor);
    if (travelCost > bestCost) continue;
    for (const prop of room.props) {
      const occupancy = prop.kind.standingUse;
      if (occupancy?.purpose !== 'work' || prop === exclude || prop.occupant || !eligible(prop, room)) continue;
      const cost = travelCost + (recentUse[agent.workHistory.indexOf(prop)] ?? 0);
      if (cost > bestCost) continue;
      const points = freeStandingSlots(prop, room).map(({ point }) => point);
      if (local) {
        const point = points.find((point) => room.canReach(agent, point, agent.ghost));
        if (point) consider(cost, { kind: 'use', room, prop, point, occupancy });
      } else if (points.length) {
        pending.push({ room, prop, occupancy, points, cost });
      }
    }
  }
  for (const { room, points, cost } of pending) {
    if (cost > bestCost) continue;
    const targets = pointsByRoom.get(room) ?? [];
    targets.push(...points);
    pointsByRoom.set(room, targets);
  }
  const routes = routesTowardPoints(world, agent, pointsByRoom);
  for (const { room, prop, occupancy, points, cost } of pending) {
    let nearest: ReturnType<typeof routes.get>;
    for (const point of points) {
      const route = routes.get(point);
      if (route && (!nearest || route.hops < nearest.hops)) nearest = route;
    }
    if (nearest) consider(cost + (nearest.hops - 1) * extraHop,
      { kind: 'travel', room, prop, occupancy, step: nearest.step });
  }
  return best.length > 1 ? pick(best) : best[0];
}

/** A visiting role extends work eligibility for that station alone. */
export function planWork(agent: Agent, world: World, target?: PropTarget): Task[] | undefined {
  agent.updateDarkness();
  if (!onWorkDuty(agent, world)) {
    if (target) agent.propTrip = undefined;
    agent.workStint = undefined;
    return undefined;
  }
  if (agent.statuses.avoidsRoom || onMoraleBreak(agent, world.time)) return undefined;
  const rooms = new Set(workstationRooms(world, agent.character));
  const role = agent.character.position?.trim().toLowerCase();
  const eligible = (prop: Prop, room: Room) => rooms.has(room) ||
    (!!role && prop.kind.standingUse?.visitingRole?.toLowerCase() === role &&
      !room.cell && room.allowsEntry(agent.character.id) && canVisitLevel(agent.character, room.level));
  const toStation = (station: PropTarget) => findPropDestination(agent, world,
    (_use, prop, room) => isWorkstation(prop) && eligible(prop, room),
    (room, point) => stepTowardRoom(world, agent, room, point), station);
  const continuing = target && toStation(target);
  if (continuing) return followDestination(agent, continuing);
  if (target) agent.propTrip = undefined;

  if (agent.workStint && !agent.workStint.room.props.includes(agent.workStint.prop)) agent.workStint = undefined;
  const stint = agent.workStint;
  const finished = stint && stint.worked >= stint.limit;
  const destination = (stint && !finished ? toStation(stint) : undefined) ??
    chooseWorkstation(agent, world, eligible, stint?.prop);
  if (destination) return followDestination(agent, destination);
  if (!finished) return undefined;
  agent.workStint = undefined;
  return [
    walkTo(agent.room.randomFloorPoint(random, agent), 'Stepping away'),
    wait(range(STEP_AWAY.seconds.min, STEP_AWAY.seconds.max), STEP_AWAY.activity, 'front'),
  ];
}

function planTrip(
  agent: Agent, world: World, accepts: (use: PropActivity, prop: Prop, room: Room) => boolean, target?: PropTarget,
): Task[] | undefined {
  const routeTo = (room: Room, point: Point) => stepTowardRoom(world, agent, room, point);
  const destination = (target && findPropDestination(agent, world, accepts, routeTo, target)) ??
    findPropDestination(agent, world, accepts, routeTo);
  if (!destination) {
    // Only abandon the trip this search was continuing; a failed workstation search keeps a leisure trip.
    if (target) agent.propTrip = undefined;
    return undefined;
  }
  return followDestination(agent, destination);
}

function followDestination(agent: Agent, destination: PropDestination<Door | Room>): Task[] {
  const { prop, room, occupancy } = destination;
  if (destination.kind === 'travel') {
    agent.propTrip = { room, prop };
    const task = 'inside' in destination.step
      ? exitThroughDoor(destination.step, 1, headingTo(prop))
      : rideElevatorOut(destination.step);
    return [task];
  }
  agent.propTrip = isWorkstation(prop) ? { room, prop } : undefined;
  if (standingUseOf(prop) && !prop.kind.occupancy) return [useStandingProp(prop)];
  const walk = walkTo(destination.point, headingTo(prop));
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
