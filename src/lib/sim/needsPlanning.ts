import type { Agent, Task } from './agent.ts';
import { ITEM_TYPES, itemActions, type ItemAction } from './item.ts';
import { getFromDispenser, itemPickupPoint, pickUp, retrieveItem, storeItem, useItem } from './itemTasks.ts';
import { lowNeeds, type Need } from './needs.ts';
import { distance } from './navMap.ts';
import type { Point, Room } from './room.ts';
import { stepTowardRoom } from './routing.ts';
import { breakPropOnUse, walkTo } from './tasks.ts';
import { headToNextRoom, rideElevatorOut } from './transport.ts';
import { fighterOf, pickVoreType } from './vore.ts';
import { stalk } from './voreTasks.ts';
import type { World } from './world.ts';

const restores = (action: ItemAction, need: Need) => action.satisfiesNeeds?.includes(need) ||
  (action.restoresNeeds?.[need]?.max ?? 0) > 0;

type NeedSource = {
  room: Room;
  point?: Point;
  build(): Task[];
};

/** Availability and planning use the same floor-area-aware source search. */
export function findNeedSource(agent: Agent, world: World, need: Need): NeedSource | undefined {
  const held = itemActions(agent.item).find((action) => restores(action, need));
  if (held) return { room: agent.room, build: () => [useItem(held)] };
  const freeHand = (): Task[] => agent.item ? [storeItem(agent.item)] : [];
  for (const item of agent.inventory) {
    const action = itemActions(item).find((candidate) => restores(candidate, need));
    if (action) return { room: agent.room, build: () => [...freeHand(), retrieveItem(item), useItem(action)] };
  }
  const rooms = [...world.rooms].sort((a, b) => Number(b === agent.room) - Number(a === agent.room) ||
    Math.abs(a.level - agent.room.level) - Math.abs(b.level - agent.room.level));
  for (const room of rooms) {
    if (room !== agent.room && room.cell) continue;
    const candidates: NeedSource[] = [];
    for (const item of room.items) {
      const action = itemActions(item).find((candidate) => restores(candidate, need));
      const point = action && itemPickupPoint(room, item);
      if (!action || !point) continue;
      candidates.push({
        room, point,
        build: () => {
          agent.curiousAbout = item;
          return [...freeHand(), walkTo(point, `Seeking ${need === 'hunger' ? 'food' : 'a drink'}`), pickUp(item)];
        },
      });
    }
    for (const prop of room.props) {
      const type = prop.kind.dispenses;
      if (!type || prop.broken || !prop.powered ||
        !ITEM_TYPES[type]?.actions?.some((action) => restores(action, need))) continue;
      const point = prop.standPoint(room);
      if (!point) continue;
      candidates.push({
        room, point,
        build: () => [
          ...freeHand(), walkTo(point, `Seeking ${need === 'hunger' ? 'food' : 'a drink'}`),
          ...(prop.switchable && !prop.on ? [{
            activity: `Switching on the ${prop.type.replaceAll('_', ' ')}`,
            interruptible: false,
            update(actor: Agent, currentWorld: World) {
              if (!actor.room.props.includes(prop) || !prop.powered || prop.broken) {
                currentWorld.log(`${actor.character.name} couldn't switch on the ${prop.type.replaceAll('_', ' ')}.`, 'muted');
              } else if (!breakPropOnUse(actor, currentWorld, prop)) prop.setOn(true);
              return true;
            },
          }] : []),
          getFromDispenser(prop),
        ],
      });
    }
    if (room === agent.room) candidates.sort((a, b) => distance(agent, a.point!) - distance(agent, b.point!));
    for (const candidate of candidates) {
      if (room === agent.room && room.canReach(agent, candidate.point!, agent.ghost)) return candidate;
      const step = stepTowardRoom(world, agent, room, candidate.point);
      if (step) return {
        room, point: candidate.point,
        build: () => ['inside' in step ? headToNextRoom(world, step) : rideElevatorOut(step)],
      };
    }
  }
  return undefined;
}

export const starvationEmergency = (agent: Agent, world: World): boolean =>
  !agent.dead && agent.stats.hunger.current <= 0 && agent.vore.contents.length === 0 &&
  !findNeedSource(agent, world, 'hunger');

const nextInterruptCheck = new WeakMap<Agent, number>();

/** Survival overrides ordinary work, but never interrupts transit, escorts or uninterruptible actions. */
export function planNeeds(agent: Agent, world: World, interrupt = false): Task[] | undefined {
  if (agent.dead || agent.held || agent.swallowed || agent.removed || agent.leaving || agent.staffEscort ||
    agent.security?.target || agent.statuses.incapacitated || agent.meetingNeeds || agent.transporting || agent.urgent) return undefined;
  const needs = lowNeeds(agent);
  if (!needs.length) return undefined;
  if (interrupt) {
    if (world.time < (nextInterruptCheck.get(agent) ?? -Infinity)) return undefined;
    nextInterruptCheck.set(agent, world.time + 2);
  }
  for (const need of needs) {
    const source = findNeedSource(agent, world, need);
    if (source) return source.build().map((task) => Object.assign(task, { needs: true, urgent: true }));
  }
  if (!starvationEmergency(agent, world) || agent.vore.cooldown > 0 || !agent.exposed) return undefined;
  const prey = world.actorsIn(agent.room)
    .filter((other) => world.vore.eligible(agent, other, 'starvation') && agent.room.canReach(agent, other, agent.ghost))
    .sort((a, b) => distance(agent, a) - distance(agent, b))[0];
  if (!prey) return undefined;
  world.log(`${agent.character.name} is desperately seeking food and stalking ${prey.character.name}.`, 'warn');
  return [{ ...stalk(prey, pickVoreType(fighterOf(agent).vore), 'starvation'), needs: true, urgent: true }];
}
