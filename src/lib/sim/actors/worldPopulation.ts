import { provisionLevel } from './needsPlanning.ts';
import { generateNpc } from './npc.ts';
import { chance, pick, range, weightedPick } from '../random.ts';
import type { Room } from '../rooms/room.ts';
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
/** Staff availability, guard assignments and arrival decisions. World performs the actual transfers. */
export class WorldPopulation {
  private readonly returnAt = new Map<string, number>();
  private readonly activePosts = new Set<Room>();
  private readonly postRetryAt = new Map<Room, number>();
  private nextArrival = 3;
  private nextNpcBadge = 1;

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
    this.nextArrival -= dt;
    if (this.nextArrival <= 0) {
      this.nextArrival = range(ARRIVAL_INTERVAL_SECONDS.min, ARRIVAL_INTERVAL_SECONDS.max);
      if (world.presentCount() < world.targetPopulation()) world.arrive();
    }
    // A failed entrance attempt is retried on the next ordinary arrival interval. Security posts
    // use the same designated entrance and likewise retry when no door was available.
    for (const room of this.activePosts) if (world.elevatorFor(room)) {
      const guards = world.everyone().filter((agent) => !agent.removed && agent.security?.post === room && !agent.security.relieved);
      if (!guards.some((agent) => !agent.dead && !agent.swallowed) && (this.postRetryAt.get(room) ?? 0) <= world.time) {
        if (this.staffSecurityPost(world, room, false)) this.postRetryAt.delete(room);
        else this.postRetryAt.set(room, world.time + ARRIVAL_INTERVAL_SECONDS.min);
      }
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
    const assigned = guards.find((agent) => !agent.dead && !agent.swallowed);
    for (const guard of guards) {
      if (guard.security && (guard.dead || guard.swallowed)) guard.security.relieved = true;
    }
    if (assigned) return assigned;
    // Guards are cleared for their post and for the floor where they can eat and drink.
    const character = generateNpc(this.nextNpcBadge++, {
      position: 'Security guard', accessLevel: String(Math.max(post.level, provisionLevel(world))), schedule: securitySchedule(world.now()),
    });
    const guard = initial ? world.spawn(character, post, postPoint(post)) : world.arrive(character);
    if (!guard) return undefined;
    this.postRetryAt.delete(post);
    guard.security = { post, relieved: false };
    guard.receptionCheckIn = initial ? 'checked-in' : 'pending';
    guard.activity = initial ? 'Guarding the elevator' : 'Arriving at reception';
    return guard;
  }

  arrive(world: World, character: SimCharacter, impostor?: SimImpostor) {
    const rooms = world.rooms.filter((room) =>
      !room.cell && room.allowsEntry(character.id) && (impostor || canVisitLevel(character, room.level)));
    if (!rooms.length) {
      world.log(`No rooms within ${character.name}'s clearance are available.`, 'warn');
      return undefined;
    }
    const entrances = rooms.flatMap((room) => room.outerDoors
      .filter((door) => door.axionEntrance && !door.cell && !world.passageDoorFor(door)?.blocked &&
        (impostor || world.canUsePassage(character, door)))
      .map((door) => ({ room, door, weight: 1 })));
    const entrance = weightedPick(entrances);
    if (!entrance) {
      world.log(`No designated facility entrance is available for ${character.name}; arrival postponed.`, 'warn');
      return undefined;
    }
    return world.arriveByDoor(character, entrance.room, entrance.door, impostor);
  }
}
