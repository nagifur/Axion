import type { Agent, Task } from './agent.ts';
import { actionRestores, itemActions, itemTypeRestores } from '../items/item.ts';
import { getFromDispenser, itemPickupPoint, pickUp, retrieveItem, storeItem, useItem } from '../items/itemTasks.ts';
import { depleted, NEED_IDS, topUpNeeds, urgentNeeds, type Need } from './needs.ts';
import { distance } from '../rooms/navMap.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { Prop } from '../props/prop.ts';
import { stepTowardRoom, type RouteOptions } from '../facility/routing.ts';
import { breakPropOnUse, walkTo } from './tasks.ts';
import { headToNextRoom, pryDoorOpen, rideElevatorOut } from '../facility/transport.ts';
import { fighterOf, pickVoreType } from '../vore/vore.ts';
import { stalk } from '../vore/voreTasks.ts';
import type { World } from '../world.ts';

type NeedSource = {
  room: Room;
  point?: Point;
  build(): Task[];
};

/** A source lying somewhere in a room, which the agent must walk to. */
type RoomSource = NeedSource & { point: Point };

/** Route options, plus a dispenser whose repair or refill is being evaluated. */
export type NeedSearch = RouteOptions & { repairedProp?: Prop; refilledProp?: Prop };

const freeHand = (agent: Agent): Task[] => agent.item ? [storeItem(agent.item)] : [];

const seeking = (need: Need) => `Seeking ${need === 'hunger' ? 'food' : 'a drink'}`;

/** Something already in hand or pocket that restores `need`. */
function carriedSource(agent: Agent, need: Need): NeedSource | undefined {
  const held = itemActions(agent.item).find((action) => actionRestores(action, need));
  if (held) return { room: agent.room, build: () => [useItem(held)] };
  for (const item of agent.inventory) {
    const action = itemActions(item).find((candidate) => actionRestores(candidate, need));
    if (action) return { room: agent.room, build: () => [...freeHand(agent), retrieveItem(item), useItem(action)] };
  }
  return undefined;
}

function switchOn(prop: Prop): Task {
  return {
    activity: `Switching on the ${prop.type.replaceAll('_', ' ')}`,
    interruptible: false,
    update(actor, world) {
      if (!actor.room.props.includes(prop) || !prop.powered || prop.broken) {
        world.log(`${actor.character.name} couldn't switch on the ${prop.type.replaceAll('_', ' ')}.`, 'muted');
      } else if (!breakPropOnUse(actor, world, prop)) prop.setOn(true);
      return true;
    },
  };
}

function looseItemSources(agent: Agent, room: Room, need: Need): RoomSource[] {
  const sources: RoomSource[] = [];
  for (const item of room.items) {
    const action = itemActions(item).find((candidate) => actionRestores(candidate, need));
    const point = action && itemPickupPoint(room, item);
    if (!action || !point) continue;
    sources.push({
      room, point,
      build: () => {
        agent.curiousAbout = item;
        return [...freeHand(agent), walkTo(point, seeking(need)), pickUp(item)];
      },
    });
  }
  return sources;
}

function dispenserSources(agent: Agent, room: Room, need: Need, search: NeedSearch): RoomSource[] {
  const sources: RoomSource[] = [];
  for (const prop of room.props) {
    const type = prop.kind.dispenses;
    if ((prop.broken && prop !== search.repairedProp) || (prop.empty && prop !== search.refilledProp)
      || !prop.powered || !itemTypeRestores(type, need)) continue;
    const point = prop.standPoint(room);
    if (!point) continue;
    sources.push({
      room, point,
      build: () => [
        ...freeHand(agent), walkTo(point, seeking(need)),
        ...(prop.switchable && !prop.on ? [switchOn(prop)] : []),
        getFromDispenser(prop),
      ],
    });
  }
  return sources;
}

/**
 * Availability and planning use the same floor-area-aware source search.
 * With `forcing`, routes may lead through jammed doors, which are pried open on arrival.
 */
export function findNeedSource(agent: Agent, world: World, need: Need, search: NeedSearch = {}): NeedSource | undefined {
  const carried = carriedSource(agent, need);
  if (carried) return carried;
  const rooms = [...world.rooms].sort((a, b) => Number(b === agent.room) - Number(a === agent.room) ||
    Math.abs(a.level - agent.room.level) - Math.abs(b.level - agent.room.level));
  for (const room of rooms) {
    if (room !== agent.room && room.cell) continue;
    const candidates = [...looseItemSources(agent, room, need), ...dispenserSources(agent, room, need, search)];
    if (room === agent.room) candidates.sort((a, b) => distance(agent, a.point) - distance(agent, b.point));
    for (const candidate of candidates) {
      if (room === agent.room && room.canReach(agent, candidate.point, agent.ghost)) return candidate;
      const step = stepTowardRoom(world, agent, room, candidate.point, search);
      if (step) return {
        room, point: candidate.point,
        build: () => !('inside' in step) ? [rideElevatorOut(step)]
          : world.canAgentUsePassage(agent, step) ? [headToNextRoom(world, step)] : [pryDoorOpen(step)],
      };
    }
  }
  return undefined;
}

/**
 * Lowest floor whose dispensers cover every need, so staff cleared to it can always provision.
 * Structural only: broken or unpowered machines still count, as they are expected to be repaired.
 */
export function provisionLevel(world: World): number {
  return Math.max(-Infinity, ...NEED_IDS.map((need) => Math.min(...world.rooms
    .filter((room) => !room.cell && room.props.some((prop) => itemTypeRestores(prop.kind.dispenses, need)))
    .map((room) => room.level))));
}

/** Prying a jammed door toward food always beats hunting. */
export const starvationEmergency = (agent: Agent, world: World): boolean =>
  !agent.dead && depleted(agent, 'hunger') && agent.vore.contents.length === 0 &&
  !findNeedSource(agent, world, 'hunger', { forcing: true });

/** Last resort with no route at all: pry any jammed door in reach, opening new routes or a way out. */
function pryAnyJammedDoor(agent: Agent, world: World): Task[] | undefined {
  const door = [...agent.room.linkedDoors, ...agent.room.outerDoors].find((door) => !door.cell &&
    (world.passageDoorFor(door)?.open ?? 1) < 1 && world.canAgentForcePassage(agent, door) &&
    agent.room.canReach(agent, door.inside, agent.ghost));
  return door && [pryDoorOpen(door)];
}

const nextInterruptCheck = new WeakMap<Agent, number>();
/** Staff already out provisioning top up other needs before returning, instead of making a second trip. */
const provisioning = new WeakSet<Agent>();

/** Survival overrides ordinary work, but never interrupts transit, escorts or uninterruptible actions. */
export function planNeeds(agent: Agent, world: World, interrupt = false): Task[] | undefined {
  if (agent.dead || agent.held || agent.swallowed || agent.removed || agent.leaving || agent.staffEscort ||
    agent.security?.target || agent.statuses.incapacitated || agent.meetingNeeds || agent.transporting || agent.urgent) return undefined;
  const pending = agent.receptionCheckIn === 'pending';
  const urgent = pending ? NEED_IDS.filter((need) => depleted(agent, need)) : urgentNeeds(agent);
  const needs = urgent.length ? urgent : !pending && provisioning.has(agent) ? topUpNeeds(agent) : [];
  if (!needs.length) {
    provisioning.delete(agent);
    return undefined;
  }
  if (interrupt) {
    if (world.time < (nextInterruptCheck.get(agent) ?? -Infinity)) return undefined;
    nextInterruptCheck.set(agent, world.time + 2);
  }
  for (const need of needs) {
    const source = findNeedSource(agent, world, need) ??
      (depleted(agent, need) ? findNeedSource(agent, world, need, { forcing: true }) : undefined);
    if (!source) continue;
    provisioning.add(agent);
    return source.build().map((task) => Object.assign(task, { needs: true, urgent: true }));
  }
  if (!urgent.length) {
    provisioning.delete(agent);
    return undefined;
  }
  const pry = urgent.some((need) => depleted(agent, need)) && pryAnyJammedDoor(agent, world);
  if (pry) return pry.map((task) => Object.assign(task, { needs: true, urgent: true }));
  if (!starvationEmergency(agent, world) || agent.vore.cooldown > 0 || !agent.exposed) return undefined;
  const prey = world.actorsIn(agent.room)
    .filter((other) => world.vore.eligible(agent, other, 'starvation') && agent.room.canReach(agent, other, agent.ghost))
    .sort((a, b) => distance(agent, a) - distance(agent, b))[0];
  if (!prey) return undefined;
  world.log(`${agent.character.name} is desperately seeking food and stalking ${prey.character.name}.`, 'warn');
  return [{ ...stalk(prey, pickVoreType(fighterOf(agent).vore), 'starvation'), needs: true, urgent: true }];
}
