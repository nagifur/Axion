import type { Agent } from '../actors/agent.ts';
import type { Door, Point, Room } from '../rooms/room.ts';
import type { World } from '../world.ts';
import { PASSAGE_DOOR_RANGE, PassageDoor } from './door.ts';

/** Distance from a point to the doorway, from its threshold to where people fade out. */
function distanceToDoorway(point: Point, door: Door): number {
  const dx = door.outside.x - door.inside.x;
  const dy = door.outside.y - door.inside.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((point.x - door.inside.x) * dx + (point.y - door.inside.y) * dy) / length)) : 0;
  return Math.hypot(point.x - (door.inside.x + t * dx), point.y - (door.inside.y + t * dy));
}

function append<T>(buckets: Map<Room, T[]>, room: Room, value: T) {
  const bucket = buckets.get(room);
  if (bucket) bucket.push(value);
  else buckets.set(room, [value]);
}

/** How close to the doorway line a fading agent counts as standing in it. */
const DOORWAY_OCCUPIED = 4;

/** One door seen from one room; a linked passage has an endpoint on each side. */
interface Endpoint {
  room: Room;
  door: Door;
}

/** The physical doors between rooms: shared state for both sides of a passage, and who is opening them. */
export class PassageNetwork {
  private readonly rooms = new Map<Door, Room>();
  private readonly states = new Map<Door, PassageDoor>();
  private readonly endpoints = new Map<PassageDoor, Endpoint[]>();
  private readonly users = new Map<PassageDoor, Set<Agent>>();

  constructor(rooms: readonly Room[], roomById: (id: string) => Room | undefined) {
    for (const room of rooms) {
      for (const door of room.doors) {
        this.rooms.set(door, room);
        if (!door.appearance) continue;
        const otherRoom = door.to && roomById(door.to.room);
        const otherDoor = otherRoom?.doors.find((candidate) => candidate.id === door.to?.door);
        const state = this.states.get(door) ?? new PassageDoor(
          door.appearance.clearance,
          door.appearance.big || otherDoor?.appearance?.big === true,
        );
        if (state.clearance !== door.appearance.clearance) {
          throw new Error(`Linked passage doors in ${room.id} must have the same clearance.`);
        }
        this.states.set(door, state);
        if (otherDoor) this.states.set(otherDoor, state);
      }
    }
    for (const room of rooms) {
      for (const door of room.doors) {
        const state = this.states.get(door);
        if (!state) continue;
        const endpoints = this.endpoints.get(state) ?? [];
        endpoints.push({ room, door });
        this.endpoints.set(state, endpoints);
      }
    }
    for (const [state, endpoints] of this.endpoints) {
      state.setPowerSource(() => endpoints.every(({ room }) => room.power !== 'off'));
    }
  }

  stateFor(door: Door): PassageDoor | undefined {
    return this.states.get(door);
  }

  roomFor(door: Door): Room | undefined {
    return this.rooms.get(door);
  }

  /** Cell doors require an intentional crossing; other doors open for authorized agents nearby. */
  update(world: World, dt: number) {
    // Bucket once per update so each door only looks at the rooms it connects.
    const standing = new Map<Room, Agent[]>();
    const fading = new Map<Room, Point[]>();
    const order = new Map<Agent, number>();
    world.agents.forEach((agent, index) => {
      if (agent.removed || agent.held || agent.layer !== 'room') return;
      order.set(agent, index);
      append(standing, agent.room, agent);
      if (agent.alpha < 1) append(fading, agent.room, agent);
    });
    for (const creature of world.creatures) {
      if (creature.onCamera && creature.alpha < 1) append(fading, creature.room, creature);
    }

    for (const [state, endpoints] of this.endpoints) {
      const cell = endpoints.some(({ door }) => door.cell);
      const nearby: Agent[] = [];
      for (const { room, door } of endpoints) {
        for (const agent of standing.get(room) ?? []) {
          if (world.canAgentUsePassage(agent, door) && (!cell || agent.passageDoor === door) &&
            distanceToDoorway(agent, door) <= PASSAGE_DOOR_RANGE) nearby.push(agent);
        }
      }
      // Facility order decides who rolls for breakage first, as before bucketing.
      if (endpoints.length > 1) nearby.sort((a, b) => order.get(a)! - order.get(b)!);
      const users = new Set(nearby);
      const previous = this.users.get(state);
      for (const agent of users) {
        if (previous?.has(agent)) continue;
        for (const broken of state.breakOnUse(agent.statuses.breakChanceMultiplier)) {
          const endpoint = endpoints.find(({ room }) => room === agent.room)!;
          world.log(`${agent.character.name} broke the ${endpoint.door.id} door${broken === 'panel' ? ' panel' : ''} in ${endpoint.room.name}.`, 'warn');
          agent.say('!', 1.5);
        }
      }
      this.users.set(state, users);
      const occupied = endpoints.some(({ room, door }) =>
        (fading.get(room) ?? []).some((body) => distanceToDoorway(body, door) <= DOORWAY_OCCUPIED));
      state.update(users.size > 0, dt, occupied);
    }
  }
}
