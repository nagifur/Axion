import type { Agent, Task } from './agent.ts';
import type { Creature } from './creature.ts';
import { CREATURE_CARE, isCaretaker } from './creatureCareTuning.ts';
import { approachCreature } from './creatureReactions.ts';
import { planLocalService, type RepairTarget } from '../facility/repairs.ts';
import { stepTowardRoom } from '../facility/routing.ts';
import { headToNextRoom, rideElevatorOut } from '../facility/transport.ts';
import { distance } from '../rooms/navMap.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { World } from '../world.ts';

const visits = new WeakMap<Creature, { next: number; activity: number }>();
const nextSearch = new WeakMap<Agent, number>();

const calmResident = (creature: Creature) =>
  creature.contained && creature.idle && !creature.meetingNeeds && !creature.disposingRemains;

function visitCreature(creature: Creature): Task[] {
  const index = visits.get(creature)?.activity ?? 0;
  const visit = CREATURE_CARE.visits[index];
  const name = creature.character.name;
  const available = (agent: Agent) => creature.room === agent.room && calmResident(creature);
  const closeEnough = (agent: Agent) => available(agent) && distance(agent, creature) <= CREATURE_CARE.reach &&
    agent.room.lineClear(agent, creature);
  const assignment = { creatureCare: true, careTarget: creature, reservationValid: available } as const;
  let left = visit.seconds;
  return [
    { ...approachCreature(creature, CREATURE_CARE.reach, `Approaching ${name} for care`, 1, available), ...assignment },
    {
      ...assignment,
      activity: `${visit.activity} ${name}`,
      interruptible: true,
      exertion: 'working',
      update(agent, world, dt) {
        if (!closeEnough(agent)) {
          nextSearch.set(agent, world.time + CREATURE_CARE.searchSeconds);
          return true;
        }
        if (left === visit.seconds) creature.hold(visit.seconds + 0.5, agent);
        agent.face(creature);
        left -= dt;
        if (left > 0) return false;
        visits.set(creature, { next: world.time + CREATURE_CARE.visitInterval, activity: (index + 1) % CREATURE_CARE.visits.length });
        agent.say('♥', 2);
        world.log(`${agent.character.name} ${visit.completed} ${name} in the ${agent.room.name}.`, 'ok');
        return true;
      },
    },
  ];
}

/** Reassess duties after each door or lift hop, using the caretaker's actual clearance. */
export function planCreatureCare(agent: Agent, world: World): Task[] | undefined {
  if (!isCaretaker(agent) || !agent.exposed || agent.statuses.blocksActions || agent.staffEscort ||
    agent.conversation || world.time < (nextSearch.get(agent) ?? -Infinity)) return undefined;

  const coworkers = world.everyone().filter((other) => other !== agent && !other.dead && !other.removed);
  const here = (room: Room, point: Point) => room === agent.room && room.canReach(agent, point, agent.ghost);
  const travel = (room: Room, point: Point, assignment: Pick<Task, 'repairTarget' | 'careTarget' | 'activity'>) => {
    if (room === agent.room) return undefined;
    const step = stepTowardRoom(world, agent, room, point);
    if (!step) return undefined;
    return [Object.assign('inside' in step ? headToNextRoom(world, step) : rideElevatorOut(step),
      assignment, { creatureCare: true as const })];
  };
  const refillJobs = world.rooms.flatMap((room) => room.props.flatMap((prop) => {
    if (!prop.kind.creatureProvision || !prop.needsRefill ||
      coworkers.some(({ repairTarget }) => repairTarget && repairTarget.kind !== 'passage' && repairTarget.prop === prop)) return [];
    const stand = prop.standPoint(room);
    return stand ? [{ room, prop, stand }] : [];
  })).sort((a, b) => a.prop.stock / a.prop.stockCapacity - b.prop.stock / b.prop.stockCapacity ||
    Number(b.room === agent.room) - Number(a.room === agent.room) ||
    Math.abs(a.room.level - agent.room.level) - Math.abs(b.room.level - agent.room.level) ||
    distance(agent, a.stand) - distance(agent, b.stand));
  for (const { room, prop, stand } of refillJobs) {
    const target: RepairTarget = { kind: 'refill', room, prop };
    if (here(room, stand)) {
      return planLocalService(target, stand).map((task) => ({
        ...task, creatureCare: true,
        reservationValid: () => room.props.includes(prop) && prop.needsRefill,
      }));
    }
    const trip = travel(room, stand, {
      repairTarget: target, activity: `Heading to refill the ${prop.type.replaceAll('_', ' ')} in the ${room.name}`,
    });
    if (trip) return trip;
  }

  const residents = world.creatures.filter((creature) => calmResident(creature) &&
    (visits.get(creature)?.next ?? -Infinity) <= world.time && !coworkers.some((other) => other.careTarget === creature))
    .sort((a, b) => Number(b.room === agent.room) - Number(a.room === agent.room) ||
      Math.abs(a.room.level - agent.room.level) - Math.abs(b.room.level - agent.room.level));
  for (const creature of residents) {
    if (here(creature.room, creature)) return visitCreature(creature);
    const trip = travel(creature.room, creature, {
      careTarget: creature, activity: `Heading to check on ${creature.character.name}`,
    });
    if (trip) return trip;
  }
  nextSearch.set(agent, world.time + CREATURE_CARE.searchSeconds);
  return undefined;
}
