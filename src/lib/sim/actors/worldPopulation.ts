import { provisionLevel } from './needsPlanning.ts';
import { generateNpc } from './npc.ts';
import { chance, pick, range, weightedPick } from '../random.ts';
import type { Door, Room } from '../rooms/room.ts';
import type { Agent } from './agent.ts';
import { distance } from '../rooms/navMap.ts';
import { canVisitLevel, type SimCharacter, type SimImpostor } from './roster.ts';
import { scheduleFor, securitySchedule } from './schedule.ts';
import { postPoint } from '../facility/security.ts';
import type { World } from '../world.ts';
import { roomPreference, roomTypeDefinition } from '../rooms/roomTypes.ts';

const RETURN_DELAY_SECONDS = { min: 45, max: 165 };
const ARRIVAL_INTERVAL_SECONDS = { min: 4, max: 12 };
/** Average number of staff per room, by the viewer's local time. */
const DENSITY = { night: 1, evening: 2.5, day: 3.5 };
/** Chance that someone on shift when the simulation starts begins in one of their work rooms. */
const WORK_ROOM_START_CHANCE = 0.85;
/** Time it takes to repair an external entrance form the outside after it has been damaged. */
const EXTERNAL_ENTRANCE_REPAIR_SECONDS = 90;
type Entrance = { room: Room; door: Door; weight: number };

const presentGuard = (agent: Agent) => !agent.removed && !agent.dead && !agent.swallowed && !agent.leaving;
const canAct = (agent: Agent) => agent.exposed && !agent.transporting && !agent.statuses.blocksActions && !agent.staffEscort;

/** Staff availability, guard assignments and arrival decisions. World performs the actual transfers. */
export class WorldPopulation {
  private readonly returnAt = new Map<string, number>();
  private readonly activePosts = new Set<Room>();
  private readonly postRetryAt = new Map<Room, number>();
  private nextArrival = 3;
  private nextNpcBadge = 1;
  private configuredEntrances?: Entrance[];
  private entrancesAvailable?: boolean;
  private entrancesBlockedSince?: number;
  private readonly arrivalAccessWarnings = new Set<'room' | 'entrance'>();
  private readonly externalRepairSeconds: number | false;

  constructor(externalRepairSeconds: number | false = EXTERNAL_ENTRANCE_REPAIR_SECONDS) {
    if (externalRepairSeconds !== false && (!Number.isFinite(externalRepairSeconds) || externalRepairSeconds < 0)) {
      throw new Error('External entrance repair delay must be finite and non-negative, or false.');
    }
    this.externalRepairSeconds = externalRepairSeconds;
  }

  target(world: World) {
    const hour = world.now().getHours();
    const density = hour < 6 ? DENSITY.night : hour < 8 || hour >= 20 ? DENSITY.evening : DENSITY.day;
    return Math.min(Math.max(1, Math.round(density * world.rooms.filter((room) => !room.cell).length)), world.roster.length);
  }

  pickArrival(world: World): SimCharacter | undefined {
    const present = new Set<string>();
    for (const agent of world.everyone()) {
      if (!agent.impostor) present.add(agent.character.id);
    }
    const candidates = world.roster.filter((character) =>
      !present.has(character.id) && !world.vore.consumed.has(character.id) && (this.returnAt.get(character.id) ?? 0) <= world.time);
    return weightedPick(candidates);
  }

  departed(character: SimCharacter, time: number) {
    this.returnAt.set(character.id, time + range(RETURN_DELAY_SECONDS.min, RETURN_DELAY_SECONDS.max));
  }

  update(world: World, dt: number) {
    this.availableEntrances(world, true);
    this.nextArrival -= dt;
    if (this.nextArrival <= 0) {
      this.nextArrival = range(ARRIVAL_INTERVAL_SECONDS.min, ARRIVAL_INTERVAL_SECONDS.max);
      if (world.presentCount() < world.targetPopulation()) world.arrive();
    }
    if (!this.activePosts.size) return;
    const guardsByPost = new Map<Room, Agent[]>();
    for (const agent of world.everyone()) {
      if (!agent.security || agent.security.relieved) continue;
      const { post } = agent.security;
      const guards = guardsByPost.get(post);
      if (guards) guards.push(agent);
      else guardsByPost.set(post, [agent]);
    }
    for (const post of this.activePosts) if (world.elevatorFor(post)) {
      this.updatePost(world, post, guardsByPost.get(post) ?? [], false);
    }
  }

  populate(world: World, posts: Iterable<Room>) {
    const count = Math.max(1, world.targetPopulation() - 1);
    for (let i = 0; i < count; i++) {
      const character = world.pickArrival();
      if (!character) break;
      const rooms = world.rooms.filter((room) =>
        !room.cell && room.allowsEntry(character.id) && canVisitLevel(character, room.level));
      if (!rooms.length) {
        world.log(`No rooms within ${character.name}'s clearance are available.`, 'warn');
        break;
      }
      const period = scheduleFor(character, world.now());
      const workRooms = world.workRooms(character);
      const room = period === 'work' && workRooms.length && chance(WORK_ROOM_START_CHANCE) ? pick(workRooms)
        : weightedPick(rooms.map((room) => ({ room, weight: roomPreference(room, period, world.isNight()) })))!.room;
      world.spawn(character, room, room.randomFloorPoint());
    }
    for (const room of posts) if (!room.cell) world.staffSecurityPost(room, true);
  }

  staffSecurityPost(world: World, post: Room, initial: boolean) {
    this.activePosts.add(post);
    const guards = world.everyone().filter((agent) =>
      !agent.removed && agent.security?.post === post && !agent.security.relieved);
    return this.updatePost(world, post, guards, initial);
  }

  private updatePost(world: World, post: Room, guards: Agent[], initial: boolean) {
    for (const guard of guards) {
      if (!presentGuard(guard) && guard.security) {
        guard.releaseTarget();
        guard.security.relieved = true;
      }
    }
    const assigned = guards.find((agent) => presentGuard(agent) && !agent.security?.relief);
    const incoming = guards.find((agent) => presentGuard(agent) && agent.security?.relief);
    const onShift = (agent: Agent) => scheduleFor(agent.character, world.now()) === 'work';
    if (incoming?.security) {
      if (!assigned) {
        incoming.security.relief = undefined;
      } else if (assigned.security && !onShift(assigned) && onShift(incoming) &&
        incoming.receptionCheckIn === 'checked-in' && incoming.room === post && canAct(incoming) &&
        distance(incoming, postPoint(post)) <= 1 &&
        (assigned.incapacitated || assigned.held || (!assigned.security.target &&
          !world.creatures.some((creature) => creature.loose && creature.room.level === post.level)))) {
        assigned.releaseTarget();
        assigned.security.relieved = true;
        incoming.security.relief = undefined;
        if (canAct(assigned)) assigned.setPlan(world, []);
        incoming.setPlan(world, []);
        world.log(`${assigned.character.name} was relieved at the ${post.name} elevator.`, 'muted');
      }
      return incoming;
    }
    if (assigned && (initial || onShift(assigned) || assigned.receptionCheckIn === 'pending')) return assigned;
    if ((this.postRetryAt.get(post) ?? 0) > world.time) return assigned;
    // Guards are cleared for their post and for the floor where they can eat and drink.
    const character = generateNpc(this.nextNpcBadge++, {
      position: 'Security guard', accessLevel: String(Math.max(post.level, provisionLevel(world))), schedule: securitySchedule(world.now()),
    }, 'security');
    const guard = initial ? world.spawn(character, post, postPoint(post)) : world.arrive(character);
    if (!guard) {
      this.postRetryAt.set(post, world.time + ARRIVAL_INTERVAL_SECONDS.min);
      return assigned;
    }
    this.postRetryAt.delete(post);
    guard.security = { post, relieved: false, relief: assigned ? true : undefined };
    guard.receptionCheckIn = initial ? 'checked-in' : 'pending';
    guard.activity = initial ? 'Guarding the elevator' : 'Arriving at reception';
    return guard;
  }

  arrive(world: World, character: SimCharacter, impostor?: SimImpostor) {
    const available = this.availableEntrances(world);
    if (!available.length && this.configuredEntrances?.length) return undefined;
    const allowsRoom = (room: Room) => !room.cell && room.allowsEntry(character.id) &&
      (impostor || canVisitLevel(character, room.level));
    const entrances = available.filter(({ room, door }) => allowsRoom(room) && (impostor || world.canUsePassage(character, door)));
    const entrance = weightedPick(entrances);
    if (entrance) return world.arriveByDoor(character, entrance.room, entrance.door, impostor);
    const reason = world.rooms.some(allowsRoom) ? 'entrance' : 'room';
    if (!this.arrivalAccessWarnings.has(reason)) {
      this.arrivalAccessWarnings.add(reason);
      world.log(reason === 'room' ? `No rooms within ${character.name}'s clearance are available.`
        : 'No designated facility entrance permits this arrival.', 'warn');
    }
    return undefined;
  }

  private availableEntrances(world: World, recover = false) {
    const configured = this.configuredEntrances ??= world.rooms.filter((room) => !room.cell).flatMap((room) =>
      room.outerDoors.filter((door) => door.axionEntrance && !door.cell).map((door) => ({ room, door, weight: 1 })));
    if (!configured.length) return configured;
    const available = configured.filter(({ door }) => !world.passageDoorFor(door)?.blocked);
    if (!available.length && configured.length) {
      this.entrancesBlockedSince ??= world.time;
      if (recover && this.externalRepairSeconds !== false &&
        world.time - this.entrancesBlockedSince >= this.externalRepairSeconds) {
        for (const entrance of configured) {
          const state = world.passageDoorFor(entrance.door);
          if (!state || (!state.broken && !state.panelBroken)) continue;
          state.setBroken('door', false);
          state.setBroken('panel', false);
          if (!state.powered) state.pry(1);
          if (state.blocked) continue;
          available.push(entrance);
          world.log(`External maintenance repaired the ${entrance.room.name} ${entrance.door.id} entrance.`, 'ok');
          break;
        }
      }
    }
    const open = available.length > 0;
    if (open) this.entrancesBlockedSince = undefined;
    if (open !== this.entrancesAvailable) {
      this.arrivalAccessWarnings.clear();
      if (!open) world.log('No designated facility entrances are available; arrivals paused.', 'warn');
      else if (this.entrancesAvailable === false) world.log('A designated facility entrance is available; arrivals resumed.', 'ok');
      this.entrancesAvailable = open;
    }
    return available;
  }
}
