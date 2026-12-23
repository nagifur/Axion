import type { Agent } from '../actors/agent.ts';
import { directionTo, type Room } from '../rooms/room.ts';
import type { World } from '../world.ts';
import { leaveFacility, rideElevatorIn } from './transport.ts';

/** Seconds the car takes between floors on camera: a fixed part plus a part per level travelled. */
const RIDE_SECONDS = { base: 2, perLevel: 2 };

/** Someone riding the elevator between two floors on camera. They are on no camera meanwhile. */
interface Ride {
  agent: Agent;
  from: Room;
  to: Room;
  arrivesAt: number;
}

/** Off-camera journeys between floors: who is in transit, and delivering them when the car arrives. */
export class ElevatorRides {
  private readonly world: World;
  private pending: Ride[] = [];

  constructor(world: World) {
    this.world = world;
  }

  /** Everyone currently between floors. */
  riders(): Agent[] {
    return this.pending.map((ride) => ride.agent);
  }

  has(agent: Agent): boolean {
    return this.pending.some((ride) => ride.agent === agent);
  }

  /** The car has left `agent.room` with the agent inside: off camera, or to another floor on camera. */
  depart(agent: Agent, destination?: Room) {
    const { world } = this;
    if (!destination) {
      world.remove(agent, 'elevator');
      return;
    }
    const from = agent.room;
    world.removeFromCamera(agent);
    agent.setPlan(world, [], !agent.leaving);
    agent.spot = undefined;
    agent.room = destination;
    agent.activity = `Riding the elevator to ${destination.label}`;
    const levels = Math.abs(destination.level - from.level);
    this.pending.push({ agent, from, to: destination, arrivesAt: world.time + RIDE_SECONDS.base + RIDE_SECONDS.perLevel * levels });
  }

  /** Delivers everyone whose car has reached their floor by now. */
  deliverDue() {
    const { time } = this.world;
    const arrived = this.pending.filter((ride) => ride.arrivesAt <= time);
    if (!arrived.length) return;
    this.pending = this.pending.filter((ride) => ride.arrivesAt > time);
    for (const ride of arrived) this.deliver(ride);
  }

  /** Drops the agent's ride, if any, once they have left the facility. */
  cancel(agent: Agent) {
    this.pending = this.pending.filter((ride) => ride.agent !== agent);
  }

  /** The car reaches the rider's floor: they appear inside it and wait for the doors. */
  private deliver(ride: Ride) {
    const { world } = this;
    const { agent, from, to } = ride;
    if (agent.removed) return;
    const elevator = world.elevatorFor(to);
    if (!elevator || !to.elevator) {
      world.remove(agent, 'elevator');
      return;
    }
    agent.x = to.elevator.inside.x;
    agent.y = to.elevator.inside.y;
    agent.layer = 'inside';
    agent.facing = 'front';
    agent.alpha = 1;
    agent.enteredRoomAt = world.time;
    world.addToCamera(agent);
    if (agent.dead) {
      agent.layer = 'room';
      return;
    }
    const request = elevator.request('arrive', agent, { direction: directionTo(from, to) });
    const onward = agent.leaving ? leaveFacility(agent, world, agent.revealed) : [];
    agent.setPlan(world, [rideElevatorIn(request), ...onward], !agent.leaving);
    world.log(`${agent.character.name} took the elevator from ${from.label} to ${to.label}.`, 'muted');
  }
}
