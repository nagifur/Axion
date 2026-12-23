import type { Agent, Task } from './agent.ts';
import type { Door, Point, Room } from '../rooms/room.ts';
import type { World } from '../world.ts';
import type { Item } from '../items/item.ts';
import { accessCardLevel } from '../items/item.ts';
import { scheduleFor, type SchedulePeriod } from './schedule.ts';
import { itemPickupPoint } from '../items/itemTasks.ts';
import { canSlipOut, isStranded, stepsTowardRooms, wanderDoors, wanderFloors } from '../facility/routing.ts';
import { checkInRefusal, freeStandingSlots, isWorkstation } from '../props/propUse.ts';
import { ROOM_TYPES, roomPreference, roomTypeDefinition, type RoomType } from '../rooms/roomTypes.ts';
import { ownedRoom } from '../rooms/roomAssignments.ts';
import { onMoraleBreak } from './satisfaction.ts';

/** A preferred room the agent can head for, or a personal room type they must check in for first. */
type RoomTrip = { weight: number; step: Door | Room } | { weight: number; checkIn: RoomType };

const PERSONAL_ROOM_TYPES = (Object.keys(ROOM_TYPES) as RoomType[])
  .filter((roomType) => roomTypeDefinition({ roomType }).personal);

/** Personal room types the agent would rather be in but has no room of, with a desk to check in at. */
function checkInTrips(agent: Agent, world: World, period: SchedulePeriod, appeal: number): RoomTrip[] {
  if (ownedRoom(world, agent.character.id)) return [];
  return PERSONAL_ROOM_TYPES.flatMap((roomType): RoomTrip[] => {
    const weight = roomPreference({ roomType }, period, world.isNight()) - appeal;
    const desk = weight > 0 && world.rooms.some((room) => room.props.some((prop) =>
      prop.kind.checkIn?.roomType === roomType && !checkInRefusal(agent, world, prop)));
    return desk ? [{ weight, checkIn: roomType }] : [];
  });
}

function routineTrips(agent: Agent, world: World, period: SchedulePeriod, appeal: number): RoomTrip[] {
  const candidates = world.rooms.flatMap((room) => {
    if (room === agent.room || room.cell) return [];
    const weight = roomPreference(room, period, world.isNight()) - appeal;
    return weight > 0 ? [{ room, weight }] : [];
  });
  const routes = stepsTowardRooms(world, agent, candidates.map(({ room }) => room));
  const trips = candidates.flatMap(({ room, weight }): RoomTrip[] => {
    const step = routes.get(room);
    return step ? [{ weight, step }] : [];
  });
  return trips.concat(checkInTrips(agent, world, period, appeal));
}

/** Dispensers the agent can walk up to, with where to stand; none while their hand is full. */
function reachableDispensers(agent: Agent, room: Room) {
  return agent.item ? [] : room.props
    .filter((prop) => prop.dispensing)
    .map((prop) => ({ prop, stand: prop.standPoint(room) }))
    .filter((found): found is { prop: typeof found.prop; stand: Point } =>
      !!found.stand && room.canReach(agent, found.stand, agent.ghost));
}

/** Loose items nobody else is already heading for. */
function unclaimedLooseItems(agent: Agent, world: World, room: Room) {
  const claimed = new Set(room.items.length ? world.agentsIn(room).map((other) => other.curiousAbout) : []);
  return agent.item || agent.impostor ? [] : room.items
    .filter((item) => !claimed.has(item))
    .map((item) => ({ item, stand: itemPickupPoint(room, item) }))
    .filter((found): found is { item: Item; stand: Point } => !!found.stand && room.canReach(agent, found.stand, agent.ghost));
}

/** Some prop, in this room or a non-cell room, that an agent could sit at, lie in or stand beside. */
function anyOccupiableProp(world: World, room: Room): boolean {
  return world.rooms.some((candidate) => (candidate === room || !candidate.cell) &&
    candidate.props.some((prop) => !prop.broken && !prop.kind.checkIn && !isWorkstation(prop) &&
      ((prop.kind.occupancy && !prop.occupant) || freeStandingSlots(prop, candidate).length > 0)));
}

/** Expensive room/route queries are shared by all activity definitions for this decision. */
export function planningContext(agent: Agent, world: World) {
  const { room } = agent;
  agent.updateDarkness();
  const darkness = Number(agent.statuses.avoidsRoom);
  const stayed = world.time - agent.arrivedAt;
  const inRoom = world.time - agent.enteredRoomAt;
  const crowded = world.presentCount() - world.targetPopulation();
  const scheduled = scheduleFor(agent.character, world.now());
  // Someone fed up treats part of their shift as a break and does whatever cheers them up.
  const period = scheduled === 'work' && onMoraleBreak(agent, world.time) ? 'break' : scheduled;
  const seekingRelief = period !== 'work' && !agent.impostor && agent.statuses.has('unhappy');
  const working = period === 'work' && !agent.impostor;
  const workRooms = working ? new Set(world.workRooms(agent.character)) : new Set<Room>();
  const workStep = working ? world.stepTowardWork(agent.character, room, agent) : undefined;
  const wandering = working ? 0.15 : period === 'free' ? 2 : 1;
  const appeal = roomPreference(room, period, world.isNight());
  const followsRoutine = !working && !agent.impostor && !darkness;
  const roomTrips = followsRoutine ? routineTrips(agent, world, period, appeal) : [];

  const benchSpot = world.freeSpot(room, 'bench', agent);
  const chairSpot = world.freeSpot(room, 'chair', agent);
  const partner = world.findChatPartner(agent);
  const linked = wanderDoors(world, agent);
  const floors = wanderFloors(world, agent);
  const dispensers = reachableDispensers(agent, room);
  const looseItems = unclaimedLooseItems(agent, world, room);
  // Staff without a card for any way out hang around a door and slip out once someone opens it.
  const stranded = isStranded(world, agent);
  const slipOut = stranded && canSlipOut(world, agent);
  const watchedDoors = stranded ? [...room.linkedDoors, ...room.outerDoors]
    .filter((door) => room.canReach(agent, door.inside, agent.ghost) && world.passageDoorFor(door)?.broken === false) : [];
  const storedItems = agent.item || agent.impostor ? [] : agent.inventory
    .filter((item) => accessCardLevel(item) === undefined);
  const occupiableProps = anyOccupiableProp(world, room);

  return {
    agent, world, room, darkness, stayed, inRoom, crowded, period, seekingRelief, working, workRooms, workStep, wandering,
    benchSpot, chairSpot, partner, linked, floors, dispensers, looseItems, slipOut, watchedDoors, storedItems, occupiableProps, roomTrips,
  };
}

export type PlanningContext = ReturnType<typeof planningContext>;
