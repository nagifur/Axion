import type { Agent } from './agent.ts';
import type { Creature } from './creature.ts';
import { distance } from '../rooms/navMap.ts';
import { chance, maybePick, pick, range } from '../random.ts';
import { DISPOSAL_TRAVEL_ACTIVITY, planDisposal, type DisposalSite } from '../vore/remainsDisposal.ts';
import type { Door, Point } from '../rooms/room.ts';
import { creatureMayUseDoor, stepTowardCreatureRoom } from '../facility/routing.ts';
import type { VoreActor, VoreType } from '../vore/vore.ts';
import type { World } from '../world.ts';
import type { Prop } from '../props/prop.ts';
import { urgentNeeds, type Need } from './needs.ts';

/** Heads to a door, waits briefly if it is too far closed, then slips through it. */
type DoorPlan = { action: 'escape' | 'disposalDoor'; door: Door; path: Point[]; waited: number; crossing: boolean };

export type CreaturePlan =
  | { action: 'rest' | 'watch'; remaining: number }
  | { action: 'pace'; path: Point[] }
  | { action: 'flee'; path: Point[] }
  | { action: 'provision'; prop: Prop; need: Need; point: Point; path: Point[]; remaining: number }
  | { action: 'dispose'; site: DisposalSite; path: Point[]; remaining: number }
  | { action: 'attack'; target: Agent; path: Point[]; reroute: number; remaining: number }
  /** Chases someone it means to swallow; VoreSystem does the swallowing once it is within reach. */
  | { action: 'swallow'; target: VoreActor; type: VoreType; path: Point[]; reroute: number; remaining: number }
  | DoorPlan
  /** Fades in from the doorway it arrived through. */
  | { action: 'enter'; door: Door };

/** Stands about looking around for `remaining` seconds. */
export const watchFor = (remaining: number): CreaturePlan => ({ action: 'watch', remaining });

const CONTAINED_LABELS = { rest: 'Resting', watch: 'Watching the cell', pace: 'Pacing the cell' };
const LOOSE_LABELS = { rest: 'Lurking', watch: 'Looking around', pace: 'Prowling' };

/** What a creature with this plan is doing; `contained` picks the cell wording for idling and escaping. */
export function planActivity(plan: CreaturePlan, contained: boolean): string {
  switch (plan.action) {
    case 'attack': return `Attacking ${plan.target.character.name}`;
    case 'swallow': return `Hunting ${plan.target.character.name}`;
    case 'flee': return 'Running away from security';
    case 'provision': return plan.path.length
      ? `Going to ${provisionVerb(plan.need)}` : plan.need === 'hunger' ? 'Eating' : 'Drinking';
    case 'dispose': return plan.path.length ? DISPOSAL_TRAVEL_ACTIVITY : plan.site.remains.disposal.activity;
    case 'disposalDoor': return DISPOSAL_TRAVEL_ACTIVITY;
    case 'escape': return contained ? 'Escaping the cell' : 'Slipping through a door';
    case 'enter': return 'Slipping through a door';
    case 'rest':
    case 'watch':
    case 'pace': return (contained ? CONTAINED_LABELS : LOOSE_LABELS)[plan.action];
  }
}

/** Never into a cell (its own included: getting back in is security's job), nor somewhere it can't reach. */
export function canUseDoor(creature: Creature, world: World, door: Door) {
  return creatureMayUseDoor(door, door.to && world.room(door.to.room)) && creature.room.canReach(creature, door.inside);
}

export function headFor(creature: Creature, door: Door, action: DoorPlan['action'] = 'escape'): DoorPlan | undefined {
  const path = creature.room.route(creature, door.inside);
  return path ? { action, door, path, waited: 0, crossing: false } : undefined;
}

export function planFlight(creature: Creature, world: World, guard: Agent): CreaturePlan | undefined {
  const { room } = creature;
  const doors = room.doors.filter((door) => canUseDoor(creature, world, door) && creature.canSqueezeThrough(world, door));
  doors.sort((a, b) => distance(guard, b.inside) - distance(guard, a.inside));
  for (const door of doors) {
    const plan = headFor(creature, door);
    if (plan) return plan;
  }
  let farthest: Point = { x: creature.x, y: creature.y };
  for (let i = 0; i < 12; i++) {
    const point = room.randomFloorPoint(undefined, creature);
    if (distance(guard, point) > distance(guard, farthest) && room.canReach(creature, point)) farthest = point;
  }
  const path = room.route(creature, farthest);
  return path?.length ? { action: 'flee', path } : undefined;
}

export function planCreatureDisposal(creature: Creature, world: World): CreaturePlan | undefined {
  const destination = planDisposal(creature, world, (room, point) => stepTowardCreatureRoom(world, creature, room, point));
  if (!destination) return undefined;
  if (destination.kind === 'travel') return headFor(creature, destination.step, 'disposalDoor');
  const path = creature.room.route(creature, destination.point);
  return path ? { action: 'dispose', site: destination, path, remaining: destination.remains.disposal.seconds } : undefined;
}

export const provisionVerb = (need: Need) => need === 'hunger' ? 'eat' : 'drink';

export function planCreatureProvision(creature: Creature): CreaturePlan | undefined {
  const { room } = creature;
  for (const need of urgentNeeds(creature)) {
    const sources = room.props.flatMap((prop) => {
      const serving = prop.creatureServing;
      if (serving?.need !== need) return [];
      const point = prop.standPoint(room);
      return point && room.canReach(creature, point) ? [{ prop, point, seconds: serving.seconds }] : [];
    }).sort((a, b) => distance(creature, a.point) - distance(creature, b.point));
    for (const { prop, point, seconds } of sources) {
      const path = room.route(creature, point);
      if (path) return { action: 'provision', prop, point, need, path, remaining: seconds };
    }
  }
  return undefined;
}

export function planIdle(creature: Creature, world: World, roamChance: number): CreaturePlan {
  const { room } = creature;
  if (!creature.contained && chance(roamChance)) {
    const door = maybePick(room.doors.filter((door) => creature.canSqueezeThrough(world, door) && canUseDoor(creature, world, door)));
    const plan = door && headFor(creature, door);
    if (plan) return plan;
  }
  const action = pick(['rest', 'watch', 'pace'] as const);
  if (action === 'rest') return { action, remaining: range(5, 14) };
  if (action === 'pace') {
    const path = room.route(creature, room.randomFloorPoint(undefined, creature));
    if (path?.length) return { action, path };
  }
  creature.facing = pick(['left', 'right', 'front', 'back'] as const);
  return watchFor(range(2, 6));
}
