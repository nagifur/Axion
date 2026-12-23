import type { Agent, Task } from './agent.ts';
import type { Facing } from '../rooms/room.ts';
import type { World } from '../world.ts';
import { itemActions } from '../items/item.ts';
import { pick, random, range, weightedPick } from '../random.ts';
import { rest, wait, walkTo } from './tasks.ts';
import { getFromDispenser, pickUp, retrieveItem, setDownItem, storeItem, useItem } from '../items/itemTasks.ts';
import { startConversation } from './conversation.ts';
import { headToNextRoom, leaveFacility, rideElevatorOut } from '../facility/transport.ts';
import { DEFAULT_BEHAVIOR } from './roster.ts';
import { planPropTrip } from '../props/propUse.ts';
import { roomTypeDefinition } from '../rooms/roomTypes.ts';
import type { PlanningContext } from './planningContext.ts';

export interface ActivityOption {
  weight: number;
  build(): Task[] | null;
}

export type AgentActivity = {
  id: string;
} & ({
  weight(context: PlanningContext): number;
  build(context: PlanningContext): Task[] | null;
} | {
  /** Expand dynamic choices (e.g. item actions) into the same weighted draw. */
  options(context: PlanningContext): readonly ActivityOption[];
});

function meow(agent: Agent, world: World) {
  agent.say('Meow!', 1.3);
  world.log(`${agent.character.name} meowed in the ${agent.room.name}.`, 'muted');
}

/** Weighted, ordinary activities, considered only after higher-priority plans. */
export const AGENT_ACTIVITIES: AgentActivity[] = [
  {
    id: 'go-to-work',
    weight: ({ workStep, darkness }) => workStep && !darkness ? 12 : 0,
    build: ({ workStep, world }) => !workStep ? null
      : 'inside' in workStep ? [headToNextRoom(world, workStep)] : [rideElevatorOut(workStep)],
  },
  {
    id: 'follow-room-routine',
    weight: ({ roomTrips }) => roomTrips.length ? 10 : 0,
    build: ({ roomTrips, world, agent }) => {
      const trip = weightedPick(roomTrips);
      if (!trip) return null;
      if ('checkIn' in trip) return planPropTrip(agent, world, undefined, trip.checkIn) ?? null;
      return ['inside' in trip.step ? headToNextRoom(world, trip.step) : rideElevatorOut(trip.step)];
    },
  },
  {
    id: 'take-nap',
    weight: ({ room, agent, period, darkness }) => period === 'free' && !agent.impostor && !darkness
      ? (roomTypeDefinition(room).napWeight ?? 0) * (0.25 + agent.character.behavior.napChance) : 0,
    build: () => [{
      activity: 'Settling down to sleep',
      interruptible: false,
      start(agent) { agent.statuses.apply('napping', range(25, 50)); },
      update(agent) { return !agent.napping; },
      end(agent) { agent.statuses.remove('napping'); },
    }],
  },
  {
    id: 'slip-out',
    weight: ({ slipOut }) => slipOut ? 40 : 0,
    build: ({ agent, world }) => leaveFacility(agent, world),
  },
  {
    id: 'wait-for-door',
    weight: ({ slipOut, watchedDoors }) => !slipOut && watchedDoors.length ? 15 : 0,
    build: ({ room, watchedDoors }) => {
      const door = pick(watchedDoors);
      const near = room.nearestWalkable({
        x: door.inside.x + Math.round(range(-16, 16)), y: door.inside.y + Math.round(range(-16, 16)),
      });
      return [
        walkTo(near, 'Waiting for someone to open the door'),
        wait(range(1.5, 3), 'Waiting for someone to open the door'),
      ];
    },
  },
  {
    id: 'walk',
    weight: ({ working }) => working ? 1 : 3,
    build: ({ room, agent, working }) => [
      walkTo(room.randomFloorPoint(random, agent.ghost ? undefined : agent), working ? 'Checking the work area' : 'Walking'),
      wait(range(2, 6), working ? 'Checking the work area' : 'Looking around', pick<Facing>(['front', 'left', 'right'])),
    ],
  },
  {
    id: 'stand',
    weight: ({ working, workStep }) => working ? (workStep ? 1 : 10) : 1,
    build: ({ working, period }) => [{
      ...wait(working ? range(30, 60) : range(3, 6),
        working ? 'Working' : period === 'break' ? 'Taking a break' : period === 'lunch' ? 'Having lunch' : 'Standing around', 'front'),
      exertion: working ? 'working' : 'idle',
    }],
  },
  {
    id: 'rest-on-bench',
    weight: ({ benchSpot, working }) => benchSpot ? (working ? 0.5 : 2) : 0,
    build: ({ agent, benchSpot, world, period }) => {
      if (!benchSpot) return null;
      agent.spot = benchSpot;
      return [walkTo(benchSpot, 'Heading to the bench'), rest(agent, benchSpot, world, period)];
    },
  },
  {
    id: 'meow',
    weight: ({ agent }) => agent.character.behavior.meow ?? DEFAULT_BEHAVIOR.meow,
    build: ({ agent, world }) => {
      meow(agent, world);
      return [wait(range(1, 3), 'Meowing', 'front')];
    },
  },
  {
    id: 'rest-on-chair',
    weight: ({ chairSpot, working, workStep }) => chairSpot ? (working ? (workStep ? 1 : 8) : 2) : 0,
    build: ({ agent, chairSpot, world, period }) => {
      if (!chairSpot) return null;
      agent.spot = chairSpot;
      return [walkTo(chairSpot, 'Grabbing a chair'), rest(agent, chairSpot, world, period)];
    },
  },
  {
    id: 'chat',
    weight: ({ partner, agent, working }) => partner ? agent.character.behavior.social * (working ? 0.6 : 3) : 0,
    build: ({ agent, partner, world }) => partner ? startConversation(agent, partner, world) : null,
  },
  {
    id: 'wander-room',
    weight: ({ linked, inRoom, darkness, wandering }) =>
      linked.length && (inRoom > 25 || darkness > 0) ? 1.2 * wandering + darkness * 4 : 0,
    build: ({ world, linked }) => [headToNextRoom(world, pick(linked))],
  },
  {
    id: 'wander-floor',
    weight: ({ floors, inRoom, darkness, wandering }) =>
      floors.length && (inRoom > 25 || darkness > 0) ? 0.8 * wandering + darkness * 3 : 0,
    build: ({ floors, workRooms, working, darkness }) => {
      const preferred = floors.filter((floor) => workRooms.has(floor));
      return [rideElevatorOut(pick(working && preferred.length && !darkness ? preferred : floors))];
    },
  },
  {
    id: 'use-item',
    options: ({ agent }) => itemActions(agent.item).map((action) => ({
      weight: action.weight, build: () => [useItem(action)],
    })),
  },
  {
    id: 'store-item',
    weight: ({ agent }) => agent.item && !agent.leaving ? 0.75 : 0,
    build: ({ agent }) => agent.item ? [storeItem(agent.item)] : null,
  },
  {
    id: 'retrieve-item',
    weight: ({ storedItems }) => storedItems.length ? 0.5 : 0,
    build: ({ storedItems }) => [retrieveItem(pick(storedItems))],
  },
  {
    id: 'set-down-item',
    weight: ({ agent }) => agent.item && !agent.leaving ? 0.25 : 0,
    build: ({ agent, room }) => {
      const item = agent.item;
      if (!item) return null;
      return [
        walkTo(room.randomFloorPoint(random, agent.ghost ? undefined : agent), `Finding a place for the ${item.type.replaceAll('_', ' ')}`),
        setDownItem(item),
      ];
    },
  },
  {
    id: 'pick-up-item',
    weight: ({ looseItems, working }) => looseItems.length ? (working ? 1.5 : 4) : 0,
    build: ({ agent, looseItems }) => {
      const { item, stand } = pick(looseItems);
      agent.curiousAbout = item;
      agent.say('?', 1.5);
      return [walkTo(stand, `Checking out a ${item.type.replaceAll('_', ' ')}`), pickUp(item)];
    },
  },
  {
    id: 'get-from-dispenser',
    weight: ({ dispensers, working }) => dispensers.length ? (working ? 0.2 : 1.2) : 0,
    build: ({ dispensers }) => {
      const { prop, stand } = pick(dispensers);
      return [walkTo(stand, `Heading to the ${prop.type.replaceAll('_', ' ')}`), getFromDispenser(prop)];
    },
  },
  {
    id: 'use-occupiable-prop',
    weight: ({ occupiableProps, working }) => occupiableProps ? (working ? 0.1 : 0.4) : 0,
    build: ({ agent, world }) => planPropTrip(agent, world) ?? null,
  },
  {
    id: 'leave',
    weight: ({ agent, stayed, darkness, working, crowded }) => !agent.impostor && (stayed > 35 || darkness > 0)
      ? (working ? 0.05 : 0.5) + Math.max(0, crowded) * 2 + darkness * 2 : 0,
    build: ({ agent, world }) => leaveFacility(agent, world),
  },
];
