import { Agent } from '../actors/agent.ts';
import type { SimCharacter, SimImpostor } from '../actors/roster.ts';
import type { Door, Point, Room } from '../rooms/room.ts';
import type { World } from '../world.ts';
import { enterThroughDoor, phaseThroughWall, rideElevatorIn, WALL_PHASE_OFFSET } from './transport.ts';

/** How people appear on camera: creating the agent and planning the short walk in from the elevator, door or wall. */
export class Arrivals {
  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  spawn(character: SimCharacter, room: Room, at: Point, impostor?: SimImpostor) {
    const { world } = this;
    const agent = new Agent(character, room, at, impostor);
    agent.arrivedAt = world.time;
    agent.enteredRoomAt = world.time;
    world.addToCamera(agent);
    if (impostor) {
      const resident = world.creatures.find((creature) => creature.character.id === impostor.id);
      if (resident?.contained) resident.away = true;
    }
    return agent;
  }

  byElevator(character: SimCharacter, room: Room, impostor?: SimImpostor) {
    const { world } = this;
    const agent = this.spawn(character, room, room.elevator!.inside, impostor);
    agent.layer = 'inside';
    agent.facing = 'front';
    agent.setPlan(world, [rideElevatorIn(world.elevatorFor(room)!.request('arrive', agent))]);
    world.log(`${character.name} arrived on ${room.label} by elevator.`, 'muted');
    return agent;
  }

  byDoor(character: SimCharacter, room: Room, door: Door, impostor?: SimImpostor) {
    const { world } = this;
    if (door.cell) {
      throw new Error(`${character.name} cannot enter ${room.name} through ${door.id}: containment cells are not facility entrances.`);
    }
    if (!room.allowsEntry(character.id) ||
      world.passageDoorFor(door)?.blocked || (!impostor && !world.canUsePassage(character, door))) {
      throw new Error(`${character.name} cannot enter ${room.name} through ${door.id}: door blocked, insufficient clearance, or personal-room access denied.`);
    }
    const agent = this.spawn(character, room, door.outside, impostor);
    agent.alpha = 0;
    agent.setPlan(world, [enterThroughDoor(door)]);
    world.log(`${character.name} entered the facility through the ${room.name} ${door.id} entrance.`, 'muted');
    return agent;
  }

  throughWall(character: SimCharacter, room: Room) {
    const { world } = this;
    const { x } = room.randomFloorPoint();
    const agent = this.spawn(character, room, { x, y: (room.topFloorY(x) ?? room.height) - WALL_PHASE_OFFSET.wall });
    agent.alpha = 0;
    agent.setPlan(world, [phaseThroughWall('in')]);
    world.log(`${character.name} drifted into the ${room.name} through the wall.`, 'muted');
    return agent;
  }
}
