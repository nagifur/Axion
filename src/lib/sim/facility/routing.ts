import type { Agent } from '../actors/agent.ts';
import { canVisitLevel, clearanceLevel, type SimCharacter } from '../actors/roster.ts';
import type { Door, Point, Room } from '../rooms/room.ts';
import type { PassageDoor, PassagePart } from './door.ts';
import type { World } from '../world.ts';
import type { Creature } from '../actors/creature.ts';
import { roomTypeDefinition } from '../rooms/roomTypes.ts';

// Where people may go. Two policies live here side by side so they stay consistent:
// - routing (work trips and exits) only takes passages the character is cleared for;
// - voluntary wandering may also slip through a door whose panel is stuck open.

interface Location {
  room: Room;
  point?: Point;
}

/** First hops in breadth-first order, keeping separate arrivals on different floor areas. */
function* firstSteps<S>(
  start: Location,
  steps: (location: Location) => { next: Location; step: S }[],
) {
  const key = ({ room, point }: Location) => `${room.id}:${point ? room.floorArea(point) : 'all'}`;
  const queue: { location: Location; hops: number; first?: S }[] = [{ location: start, hops: 0 }];
  const seen = new Set([key(start)]);
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    for (const { next, step } of steps(current.location)) {
      const nextKey = key(next);
      if (seen.has(nextKey)) continue;
      seen.add(nextKey);
      const first = current.first ?? step;
      const hops = current.hops + 1;
      yield { next, first, hops };
      queue.push({ location: next, first, hops });
    }
  }
}

function firstStepToward<S>(
  start: Location,
  steps: (location: Location) => { next: Location; step: S }[],
  isGoal: (location: Location) => boolean,
): S | undefined {
  for (const { next, first } of firstSteps(start, steps)) if (isGoal(next)) return first;
  return undefined;
}

const reachable = (location: Location, point: Point, agent?: Agent) =>
  !location.point || location.room.canReach(location.point, point, agent?.ghost);

function doorDestination(world: World, door: Door, trackFloor: boolean): Location | undefined {
  const link = door.to;
  if (!link) return undefined;
  const room = world.room(link.room);
  const entry = room?.doors.find((candidate) => candidate.id === link.door);
  return room && entry ? { room, point: trackFloor ? entry.inside : undefined } : undefined;
}

/** Other rooms on camera that `room`'s elevator stops at, ordered by level. */
export function elevatorStops(world: World, room: Room): Room[] {
  const shaft = room.elevator?.shaft;
  if (!shaft) return [];
  return world.rooms.filter((other) => other !== room && other.elevator?.shaft === shaft).sort((a, b) => a.level - b.level);
}

const enterable = (world: World, character: SimCharacter) => world.rooms.filter((room) =>
  !room.cell && room.allowsEntry(character.id) && canVisitLevel(character, room.level));

/**
 * Authored work rooms the character may enter, or every enterable room when there are none,
 * limited to the highest floor among them (Admin may work anywhere).
 */
export function workRooms(world: World, character: SimCharacter): Room[] {
  const allowed = enterable(world, character);
  const authored = allowed.filter((room) => roomTypeDefinition(room).work);
  const candidates = authored.length ? authored : allowed;
  if (!candidates.length || clearanceLevel(character.accessLevel) === Infinity) return candidates;
  const level = Math.max(...candidates.map((room) => room.level));
  return candidates.filter((room) => room.level === level);
}

/**
 * Rooms whose workstations count as the character's work: any enterable room on a work-room floor.
 * A workstation makes its room a workplace, so corridors and entrances qualify regardless of room type.
 */
export function workstationRooms(world: World, character: SimCharacter): Room[] {
  const floors = new Set(workRooms(world, character).map((room) => room.level));
  return enterable(world, character).filter((room) => floors.has(room.level));
}

/** First door or elevator stop on a clearance-safe route to a work floor. */
export function stepTowardWork(world: World, character: SimCharacter, room: Room, agent?: Agent): Door | Room | undefined {
  const targets = new Set(workRooms(world, character));
  if (targets.has(room)) return undefined;
  return travelStep(world, character, room, agent, (next) => targets.has(next.room));
}

export interface RouteOptions {
  sameLevelOnly?: boolean;
  /** Also plan through jammed doors the agent is cleared for; the first such door must be pried open. */
  forcing?: boolean;
  /** Plan as if this damaged part were already repaired, e.g. to see whether a repair reconnects someone. */
  repaired?: { state: PassageDoor; part: PassagePart };
  /** Extra clearance for a trip being considered, e.g. a maintenance work order. */
  clearance?: number;
}

/** Route to the right floor area, not just to any entrance of the destination room. */
export function stepTowardRoom(world: World, agent: Agent, destination: Room, point?: Point, options: RouteOptions = {}) {
  return travelStep(world, agent.character, agent.room, agent,
    (next) => next.room === destination && (!point || reachable(next, point, agent)), options);
}

/** First hop to each reachable destination room, for trips without a specific standing point. */
export function stepsTowardRooms(world: World, agent: Agent, destinations: readonly Room[]): Map<Room, Door | Room> {
  const pending = new Set(destinations);
  const routes = new Map<Room, Door | Room>();
  if (!pending.size) return routes;
  const start = { room: agent.room, point: agent.ghost ? undefined : agent };
  for (const { next, first } of firstSteps(start, travelEdges(world, agent.character, agent.room, agent))) {
    if (!pending.delete(next.room)) continue;
    routes.set(next.room, first);
    if (!pending.size) break;
  }
  return routes;
}

/** Shortest hop count and first step to each reachable remote point, in one traversal. */
export function routesTowardPoints(world: World, agent: Agent, destinations: ReadonlyMap<Room, readonly Point[]>) {
  const pending = new Map(destinations);
  const routes = new Map<Point, { step: Door | Room; hops: number }>();
  if (!pending.size) return routes;
  const start = { room: agent.room, point: agent.ghost ? undefined : agent };
  for (const { next, first, hops } of firstSteps(start, travelEdges(world, agent.character, agent.room, agent))) {
    const points = pending.get(next.room);
    if (!points) continue;
    const unreachable = points.filter((point) => {
      if (!reachable(next, point, agent)) return true;
      routes.set(point, { step: first, hops });
      return false;
    });
    if (unreachable.length) pending.set(next.room, unreachable);
    else pending.delete(next.room);
    if (!pending.size) break;
  }
  return routes;
}

/** Creatures can leave through exterior doors but cannot enter cells. */
export function creatureMayUseDoor(door: Door, destination: Room | undefined): boolean {
  return !door.cell && (!door.to || (!!destination && !destination.cell));
}

/** Creatures follow linked doors they can already squeeze through. */
export function stepTowardCreatureRoom(world: World, creature: Creature, destination: Room, point?: Point): Door | undefined {
  return firstStepToward<Door>({ room: creature.room, point: creature }, (location) =>
    location.room.linkedDoors.flatMap((door) => {
      const next = doorDestination(world, door, true);
      return next && creatureMayUseDoor(door, next.room) && reachable(location, door.inside) &&
        creature.canSqueezeThrough(world, door) ? [{ next, step: door }] : [];
    }), (next) => next.room === destination && (!point || reachable(next, point)));
}

function travelStep(world: World, character: SimCharacter, room: Room, agent: Agent | undefined,
  goal: (location: Location) => boolean, options: RouteOptions = {}): Door | Room | undefined {
  return firstStepToward({ room, point: agent?.ghost ? undefined : agent }, travelEdges(world, character, room, agent, options), goal);
}

function travelEdges(world: World, character: SimCharacter, room: Room, agent: Agent | undefined,
  { sameLevelOnly = false, forcing = false, repaired, clearance = -1 }: RouteOptions = {}) {
  const usable = (agent: Agent, door: Door) => world.canAgentUsePassage(agent, door, clearance) ||
    (forcing && world.canAgentForcePassage(agent, door, clearance)) ||
    (!!repaired && world.passageDoorFor(door) === repaired.state &&
      world.canAgentUseRepairedPassage(agent, door, repaired.part, clearance));
  return (location: Location) => {
    const current = location.room;
    const steps: { next: Location; step: Door | Room }[] = [];
    for (const door of current.linkedDoors) {
      const next = doorDestination(world, door, !!agent && !agent.ghost);
      if (next && reachable(location, door.inside, agent) &&
        (agent ? usable(agent, door) : world.canUsePassage(character, door))) {
        steps.push({ next, step: door });
      }
    }
    if (!sameLevelOnly && current.elevator && reachable(location, current.elevator.front, agent)) {
      for (const next of elevatorStops(world, current)) {
        if (!next.allowsEntry(character.id)) continue;
        steps.push({ next: { room: next, point: agent && !agent.ghost ? next.elevator!.front : undefined }, step: next });
      }
    }
    return steps.filter(({ next }) => (!sameLevelOnly || next.room.level === room.level) &&
      (canVisitLevel(character, next.room.level) || Math.max(agent?.dutyClearance ?? -1, clearance) >= next.room.level));
  };
}

/**
 * First door to take from `room` to reach the nearest room with a way out of the facility.
 * Null if `room` already has one. With `doorsOnly`, elevators don't count as a way out.
 * When an agent is supplied, every passage and the final exit must allow their cards;
 * with `tailgate`, doors out of `room` that are already fully open count too.
 */
export function doorTowardExit(world: World, room: Room, doorsOnly = false, agent?: Agent, tailgate = false): Door | null {
  const canUse = (door: Door, from: Room) => !agent ? !world.passageDoorFor(door)?.blocked
    : tailgate && from === room ? world.canAgentCross(agent, door) : world.canAgentUsePassage(agent, door);
  const start = { room, point: agent?.ghost ? undefined : agent };
  const hasExit = (location: Location) => (!doorsOnly && !!location.room.elevator && reachable(location, location.room.elevator.front, agent)) ||
    location.room.outerDoors.some((door) => reachable(location, door.inside, agent) && canUse(door, location.room));
  if (hasExit(start)) return null;
  return firstStepToward<Door>(start, (location) => location.room.linkedDoors.flatMap((door) => {
    const next = doorDestination(world, door, !!agent && !agent.ghost);
    return next && reachable(location, door.inside, agent) && canUse(door, location.room) ? [{ next, step: door }] : [];
  }), hasExit) ?? null;
}

/** Whether staff have no way out of their room that their own cards allow. */
export function isStranded(world: World, agent: Agent): boolean {
  const { room } = agent;
  return !agent.impostor && !agent.ghost && !(room.elevator && room.canReach(agent, room.elevator.front)) &&
    !room.outerDoors.some((door) => room.canReach(agent, door.inside) && world.canAgentUsePassage(agent, door)) &&
    !doorTowardExit(world, room, false, agent);
}

/** Whether a stranded agent can leave right now through a door someone else has opened. */
export function canSlipOut(world: World, agent: Agent): boolean {
  return agent.room.outerDoors.some((door) => agent.room.canReach(agent, door.inside, agent.ghost) && world.canAgentCross(agent, door)) ||
    !!doorTowardExit(world, agent.room, false, agent, true);
}

/** Whether an agent may choose to be in `room`: impostors ignore clearance. */
export function canAgentVisit(agent: Agent, room: Room): boolean {
  return !!agent.impostor || canVisitLevel(agent.character, room.level) || agent.dutyClearance >= room.level;
}

/** Doors to neighbouring rooms on camera that an agent may choose to wander through. */
export function wanderDoors(world: World, agent: Agent): Door[] {
  return agent.room.linkedDoors.filter((door) => {
    const destination = world.room(door.to!.room);
    return destination && (canAgentVisit(agent, destination) || world.passageDoorFor(door)?.stuckOpen) &&
      agent.room.canReach(agent, door.inside, agent.ghost) && world.canAgentCross(agent, door);
  });
}

/** Other floors on camera an agent may choose to ride the elevator to. */
export function wanderFloors(world: World, agent: Agent): Room[] {
  if (!agent.room.elevator || !agent.room.canReach(agent, agent.room.elevator.front, agent.ghost)) return [];
  return elevatorStops(world, agent.room).filter((room) =>
    room.allowsEntry(agent.character.id) && canAgentVisit(agent, room));
}
