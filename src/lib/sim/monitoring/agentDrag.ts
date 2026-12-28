import type { Agent, Task } from '../actors/agent.ts';
import { Creature } from '../actors/creature.ts';
import { breakPropOnUse, fall, rest, wait } from '../actors/tasks.ts';
import { getFromDispenser } from '../items/itemTasks.ts';
import { conversationPoint, startConversation } from '../actors/conversation.ts';
import type { Prop } from '../props/prop.ts';
import { distance, type Rect } from '../rooms/navMap.ts';
import type { Door, Point, Room, Spot } from '../rooms/room.ts';
import { scheduleFor } from '../actors/schedule.ts';
import type { CameraActor, World } from '../world.ts';
import { tryElectricalShock } from '../props/electrical.ts';
import { passagePartBounds } from '../facility/door.ts';
import { openPassageDoor } from '../facility/transport.ts';
import { checkInRefusal, freeStandingSlots, isWorkstation, onWorkDuty, standingUseOf, useProp, useStandingProp } from '../props/propUse.ts';
import { range } from '../random.ts';
import { canResetBreaker } from '../facility/repairs.ts';

export type DropTarget =
  | { kind: 'invalid'; label: string }
  | { kind: 'floor'; room: Room; point: Point; label: string }
  | { kind: 'fall'; room: Room; point: Point; label: string }
  | { kind: 'seat'; room: Room; point: Spot; label: string }
  | { kind: 'agent'; room: Room; point: Point; partner: Agent; label: string }
  | { kind: 'door'; room: Room; point: Point; door: Door; label: string }
  | { kind: 'prop'; room: Room; point: Point; prop: Prop; label: string };

type PropDrop = Extract<DropTarget, { kind: 'prop' }>;
/** A drop that can be applied: everything but `invalid`. */
type ValidDrop = Exclude<DropTarget, { kind: 'invalid' }>;

/** Shown for any drop that lands outside the camera feed or the room. */
export const DROP_OUTSIDE_FEED = 'Drop inside the camera feed';

/** How long a dropped agent pokes at a prop, or stands where they were put down. */
const DROP_ACTION_SECONDS = 3;
/** How long the "?" bubble shows when poking a prop does nothing. */
const NO_EFFECT_BUBBLE_SECONDS = 2;

const TRANSFER_HINTS = {
  escaped: ' (containment breach)', recontained: ' (restore containment)', roamed: '',
};

const invalid = (label: string): DropTarget => ({ kind: 'invalid', label });
const nounOf = (actor: CameraActor) => actor instanceof Creature ? 'creature' : 'agent';
const inRect = (point: Point, bounds: Rect) =>
  point.x >= bounds.x && point.x < bounds.x + bounds.w && point.y >= bounds.y && point.y < bounds.y + bounds.h;

function creatureTransfer(creature: Creature, destination: Room) {
  if (creature.room === destination) return undefined;
  return destination === creature.home ? 'recontained' : creature.contained ? 'escaped' : 'roamed';
}

/** Cell doors, and the doors on the far side of a cell's passage, are drop targets. */
function isCellDoor(world: World, door: Door) {
  if (door.cell) return true;
  const link = door.to;
  return !!link && !!world.room(link.room)?.doors.some((other) => other.id === link.door && other.cell);
}

/** Cell artwork is a drop target in either camera view, including its panel. */
export function cellDoorAt(world: World, room: Room, point: Point): Door | undefined {
  return room.doors.find((door) => door.appearance && isCellDoor(world, door) &&
    Object.values(passagePartBounds(door.side, door.appearance)).some((bounds) => inRect(point, bounds)));
}

/** Resolves a drop without changing the simulation, also used for the live preview. */
export function dropTarget(
  world: World, agent: CameraActor, point: Point, partner?: CameraActor | null, prop?: Prop | null, room: Room = agent.room,
  door: Door | undefined = cellDoorAt(world, room, point),
): DropTarget {
  if (agent.incapacitated) return invalid(`That ${nounOf(agent)} is incapacitated`);
  if (point.x < 0 || point.y < 0 || point.x >= room.width || point.y >= room.height) return invalid(DROP_OUTSIDE_FEED);
  if (!agent.held && !agent.draggable) return invalid(`That ${nounOf(agent)} is unavailable`);
  if (!(agent instanceof Creature) && agent.receptionCheckIn === 'pending' &&
    (room !== agent.room || prop || door || (partner && partner !== agent))) {
    return invalid('Complete reception check-in first');
  }
  if ((!partner || partner === agent) && !prop && !door) return floorDrop(agent, room, point);
  if (agent instanceof Creature) return invalid('Drop the creature on open floor or in the air');
  if (partner instanceof Creature) return invalid('Cannot drop an agent onto a creature');
  if (partner && partner !== agent) return partnerDrop(partner, room, point);
  if (prop) return propDrop(world, agent, prop, room, point);
  if (door) return doorDrop(world, agent, door, room);
  return invalid('No drop target');
}

function floorDrop(agent: CameraActor, room: Room, point: Point): DropTarget {
  const noun = nounOf(agent);
  const floor = { x: Math.min(room.width - 1, Math.round(point.x)), y: Math.min(room.height - 1, Math.round(point.y)) };
  const transfer = agent instanceof Creature ? creatureTransfer(agent, room) : undefined;
  const effect = transfer ? TRANSFER_HINTS[transfer] : '';
  if (!room.isFloor(floor.x, floor.y)) {
    return { kind: 'fall', room, point: floor, label: `Drop ${noun} and fall to the floor${effect}` };
  }
  return room.isWalkable(floor)
    ? { kind: 'floor', room, point: floor, label: `Place ${noun} here${effect}` }
    : invalid('Drop on open floor');
}

function partnerDrop(partner: Agent, room: Room, point: Point): DropTarget {
  if (partner.receptionCheckIn === 'pending') return invalid('That agent is awaiting reception check-in');
  if (!partner.draggable || partner.room !== room) return invalid('That agent is unavailable');
  const meet = conversationPoint(point, partner);
  return meet
    ? { kind: 'agent', room, point: meet, partner, label: `Talk to ${partner.character.name}` }
    : invalid('No room to talk here');
}

function doorDrop(world: World, agent: Agent, door: Door, room: Room): DropTarget {
  const state = world.passageDoorFor(door);
  if (!room.doors.includes(door) || !state) return invalid('That door is not in this room');
  if (!state.powered) return invalid('The cell door has no power');
  if (state.broken || state.panelBroken) return invalid('The cell door or panel is broken');
  if (!world.canAgentUsePassage(agent, door)) return invalid('The agent lacks clearance for this cell door');
  if (!room.isWalkable(door.inside)) return invalid('Cannot reach the cell door');
  return { kind: 'door', room, point: door.inside, door, label: `Open ${door.id} cell door` };
}

function propDrop(world: World, agent: Agent, prop: Prop, room: Room, point: Point): DropTarget {
  const blocked = propBlockedLabel(agent, prop, room);
  if (blocked) return invalid(blocked);
  return seatDrop(world, agent, prop, room, point) ?? propUseDrop(world, agent, prop, room);
}

/** Why nobody can use `prop` right now, whatever they want to do with it. */
function propBlockedLabel(agent: Agent, prop: Prop, room: Room): string | undefined {
  if (!room.props.includes(prop)) return 'That prop is not in this room';
  if (prop.kind.gridRole === 'breaker') {
    if (prop.broken) return 'Maintenance must repair the circuit breaker';
    if (!canResetBreaker(agent)) return 'Only maintenance and security can operate the circuit breaker';
  }
  if (!prop.powered) return `The ${prop.type} has no power`;
  if (prop.emergency) return 'Emergency lights cannot be switched manually';
  if (prop.broken && !prop.electric) return `The ${prop.type} is broken`;
  return undefined;
}

/** The free seat nearest `point`; undefined when the prop has no seats (a broken prop has none). */
function seatDrop(world: World, agent: Agent, prop: Prop, room: Room, point: Point): DropTarget | undefined {
  const seats = prop.broken ? [] : room.spots.filter((spot) => spot.prop === prop);
  if (!seats.length) return undefined;
  const others = world.agentsIn(room).filter((other) => other !== agent);
  const free = seats.filter((spot) => !others.some((other) => other.spot === spot));
  free.sort((a, b) => distance(a, point) - distance(b, point));
  return free[0]
    ? { kind: 'seat', room, point: free[0], label: `Sit on ${prop.type}` }
    : invalid(`The ${prop.type} is occupied`);
}

function propUseDrop(world: World, agent: Agent, prop: Prop, room: Room): DropTarget {
  if (prop.kind.checkIn && prop.operating) {
    const refusal = checkInRefusal(agent, world, prop);
    if (refusal) return invalid(refusal);
  }
  if (isWorkstation(prop) && !onWorkDuty(agent, world)) {
    return invalid(`${agent.character.name} is not on workstation duty`);
  }
  const standing = standingUseOf(prop) && (!prop.kind.checkIn || prop.operating) ? freeStandingSlots(prop, room) : undefined;
  if (standing && !standing.length) return invalid(`The ${prop.type} has no free reachable slots`);
  const stand = standing?.[0]?.point ?? prop.standPoint(room);
  if (!stand || !room.isWalkable(stand)) return invalid(`Cannot reach the ${prop.type}`);
  const useAt = (label: string): DropTarget => ({ kind: 'prop', room, point: stand, prop, label });
  if (prop.broken) return useAt(`Inspect broken ${prop.type} (shock risk)`);
  if (prop.empty && prop.operating) {
    const role = prop.kind.creatureProvision ? 'a caretaker' : 'maintenance';
    return invalid(`The ${prop.type.replaceAll('_', ' ')} is out of stock; ${role} needs to refill it`);
  }
  if (prop.kind.occupancy) {
    return prop.occupant ? invalid(`The ${prop.type} is occupied`) : useAt(`Use ${prop.type}`);
  }
  if (standing) return useAt(`${prop.kind.checkIn ? 'Check in at' : 'Use'} ${prop.type}`);
  const dispensed = prop.dispensing;
  if (dispensed) {
    return agent.item
      ? invalid(`${agent.character.name}'s hand is already full`)
      : useAt(`Get a ${dispensed} from the ${prop.type}`);
  }
  return useAt(prop.switchable ? `Switch ${prop.type} ${prop.on ? 'off' : 'on'}` : `Inspect ${prop.type}`);
}

/** Applies a freshly resolved drop; invalid drops leave the original task and position intact. */
export function placeActor(world: World, agent: CameraActor, target: DropTarget): boolean {
  if (!agent.draggable) {
    world.log(`Cannot place ${agent.character.name}: ${agent.incapacitated ? 'incapacitated' : 'unavailable'}.`, 'warn');
    return false;
  }
  if (target.kind === 'invalid') {
    world.log(`Cannot place ${agent.character.name}: ${target.label}.`, 'warn');
    return false;
  }
  if (!(agent instanceof Creature) && ((agent.receptionCheckIn === 'pending' &&
    (target.room !== agent.room || (target.kind !== 'floor' && target.kind !== 'fall'))) ||
    (target.kind === 'agent' && target.partner.receptionCheckIn === 'pending'))) {
    world.log(`Cannot place ${agent.character.name}: complete reception check-in first.`, 'warn');
    return false;
  }
  const source = agent.room;
  return agent instanceof Creature ? placeCreature(world, agent, target, source) : placeAgentAt(world, agent, target, source);
}

function placeCreature(world: World, creature: Creature, target: ValidDrop, source: Room): boolean {
  if (target.kind !== 'floor' && target.kind !== 'fall') {
    world.log(`Cannot place ${creature.character.name}: creatures cannot use this target.`, 'warn');
    return false;
  }
  const transfer = creatureTransfer(creature, target.room);
  if (transfer === 'recontained') world.recontain(creature, target.point);
  else {
    creature.reposition(target.room, target.point);
    if (transfer) world.incidents.record(transfer, { creature, room: target.room });
  }
  updateDropLights(world, source, target.room);
  world.log(`${creature.character.name}: ${target.label} in the ${target.room.name}.`, transfer === 'escaped' ? 'alert' : 'default');
  return true;
}

function placeAgentAt(world: World, agent: Agent, target: ValidDrop, source: Room): boolean {
  const switchOn = target.kind === 'prop' && !target.prop.on;
  agent.setPlan(world, []);
  agent.leaving = false;
  if (agent.room !== target.room) {
    agent.room = target.room;
    agent.enteredRoomAt = world.time;
  }
  agent.x = target.point.x;
  agent.y = target.point.y;
  agent.moving = false;
  updateDropLights(world, source, target.room);
  planAfterDrop(world, agent, target, switchOn);
  world.log(`${agent.character.name}: ${target.label} in the ${agent.room.name}.`, 'default');
  return true;
}

/** Gives the agent what to do next, depending on what they were dropped on. */
function planAfterDrop(world: World, agent: Agent, target: ValidDrop, switchOn: boolean) {
  switch (target.kind) {
    case 'fall':
      agent.setPlan(world, [fall()]);
      break;
    case 'seat':
      agent.setPlan(world, [rest(agent, target.point, world, scheduleFor(agent.character, world.now()))]);
      agent.spot = target.point;
      agent.facing = target.point.facing;
      break;
    case 'agent':
      if (!startConversation(agent, target.partner, world, true)) throw new Error('Validated conversation drop has no meeting point');
      break;
    case 'door':
      agent.setPlan(world, [openPassageDoor(target.door)]);
      break;
    case 'prop':
      planPropUse(world, agent, target, switchOn);
      break;
    default:
      agent.setPlan(world, [wait(DROP_ACTION_SECONDS, 'Repositioned', 'front')]);
  }
}

function planPropUse(world: World, agent: Agent, target: PropDrop, switchOn: boolean) {
  const { prop } = target;
  if (prop.dispensing) {
    agent.setPlan(world, [getFromDispenser(prop)]);
  } else if (standingUseOf(prop) && freeStandingSlots(prop, target.room).length) {
    agent.setPlan(world, [useStandingProp(prop)]);
  } else if (prop.kind.occupancy) {
    const { activity, seconds } = prop.kind.occupancy;
    agent.setPlan(world, [useProp(prop, range(seconds.min, seconds.max), activity)]);
  } else {
    agent.facing = prop.interactionFacing;
    agent.setPlan(world, [pokeTask(world, agent, target, switchOn)]);
  }
}

/** Flips the prop's switch or fumbles at it, and risks a shock if it is broken. */
function pokeTask(world: World, agent: Agent, target: PropDrop, switchOn: boolean): Task {
  const { prop } = target;
  let attempted = false;
  let checkedShock = false;
  const task = wait(DROP_ACTION_SECONDS, target.label);
  return {
    ...task,
    start() {
      if (attempted) return;
      attempted = true;
      if (prop.kind.gridRole === 'breaker' && !canResetBreaker(agent)) return;
      if (!prop.powered || prop.emergency || prop.broken || breakPropOnUse(agent, world, prop)) return;
      if (prop.switchable) prop.setOn(switchOn);
      else agent.say('?', NO_EFFECT_BUBBLE_SECONDS);
    },
    update(agent, world, dt) {
      if (dt > 0 && prop.broken && !checkedShock) {
        checkedShock = true;
        if (tryElectricalShock(agent, world, prop)) return false;
      }

      return task.update(agent, world, dt);
    },
  };
}

function updateDropLights(world: World, source: Room, destination: Room) {
  if (source === destination) return;
  source.updateLights(world.actorsIn(source).length > 0, 0);
  destination.updateLights(true, 0);
}

export { placeActor as placeAgent };
