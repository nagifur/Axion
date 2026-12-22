import { leaveFacility } from '../facility/transport.ts';
import { chance, pick, range, weightedPick } from '../random.ts';
import type { SimCharacter, SimImpostor } from '../actors/roster.ts';
import type { World } from '../world.ts';
import type { EventDefinition } from './eventState.ts';
import { EARTHQUAKE_EVENT } from './earthquake.ts';

/** Facility-wide events, available through world.events; manual/debug triggers by default. */
export const FACILITY_EVENTS: Readonly<Record<string, EventDefinition<World>>> = {
  earthquake: EARTHQUAKE_EVENT,
};

export interface Achievement {
  id: string;
  title: string;
  description: string;
}

/** The achievement catalog and the only place achievement IDs are defined. */
export const ACHIEVEMENTS = [
  { id: 'first-contact', title: 'First Contact', description: 'Pull up a personnel file from the live feed.' },
  { id: 'doppelganger', title: 'Doppelgänger', description: 'Unmask a shapeshifter posing as staff.' },
  { id: 'rude-awakening', title: 'Rude Awakening', description: 'Wake up someone napping on shift.' },
  { id: 'watch-your-step', title: 'Watch Your Step', description: 'Catch a clumsy employee tripping on camera.' },
  { id: 'ghost-story', title: 'Ghost Story', description: 'See someone leave without using a door.' },
  { id: 'full-roster', title: 'Full Roster', description: 'Identify every employee that works on Level 1.' },
  { id: 'night-shift', title: 'Night Shift', description: 'Watch the feed between midnight and 5 AM.' },
  { id: 'channel-surfer', title: 'Channel Surfer', description: 'Check every camera feed.' },
] as const satisfies readonly Achievement[];

export type AchievementId = (typeof ACHIEVEMENTS)[number]['id'];

// Lines are taken from the Level 1 page and facility rules.
const ANNOUNCEMENTS: ((roster: SimCharacter[]) => string)[] = [
  () => 'Reminder: database access is only permitted from designated workstations.',
  () => 'All communications on this level are live monitored and logged.',
  () => 'The cafeteria is open 24/7. Meals are included in employee benefits.',
  () => 'Dormitory residents: please observe quiet hours between shifts.',
  () => 'Data server visits require a valid, documented reason.',
  () => 'Repeated attempts to access information above your clearance will be reported.',
  () => 'Interns are reminded not to enter containment enclosures unescorted.',
  (roster) => `Employee of the week: ${pick(roster).name}. Keep up the good work.`,
];

export class FacilityEventDirector {
  private nextImpostor = range(90, 180);
  private nextAnnouncement = range(20, 40);
  readonly impostors: SimImpostor[];

  constructor(impostors: SimImpostor[]) {
    this.impostors = impostors;
  }

  update(world: World, dt: number) {
    this.nextAnnouncement -= dt;
    if (this.nextAnnouncement <= 0) {
      this.nextAnnouncement = range(70, 140);
      this.announce(world);
    }

    this.nextImpostor -= dt;
    if (this.nextImpostor <= 0) {
      this.nextImpostor = this.triggerImpostor(world) ? range(240, 420) : range(20, 40);
    }

    for (const agent of world.agents) {
      if (!agent.impostor || agent.revealed) continue;
      // The disguise slips now and then: the eyes flash red for a moment.
      if (chance(dt * 0.12)) agent.eyeFlash = 0.35;
      if (world.time > agent.expiresAt && !agent.leaving) agent.setPlan(world, leaveFacility(agent, world));
    }
  }

  announce(world: World) {
    if (!world.roster.length) return;
    world.log(`A1: ${pick(ANNOUNCEMENTS)(world.roster)}`);
  }

  /** A shapeshifting entity walks in disguised as someone already on the floor. */
  triggerImpostor(world: World): boolean {
    if (!this.impostors.length || world.everyone().some((agent) => agent.impostor && !agent.removed)) return false;
    const victims = world.agents.filter((agent) => !agent.security && !agent.impostor && !agent.leaving && !agent.ghost);
    if (!victims.length) return false;

    const victim = pick(victims).character;
    // A creature that broke out is already loose; it can't also walk in disguised.
    const impostor = weightedPick(this.impostors.filter((candidate) =>
      world.creatures.every((creature) => creature.character.id !== candidate.id || (creature.contained && !creature.held))));
    if (!impostor) return false;

    const agent = world.arrive(victim, impostor);
    if (!agent) return false;
    // Longer than in a single room: the duplicate may wander between cameras.
    agent.expiresAt = world.time + range(120, 180);
    const { room } = agent;
    world.log(
      `A1: Duplicate badge scan at ${room.camera} (${room.name}). ID ${victim.employeeID} (${victim.name}) is already on ${room.label}.`,
      'warn',
    );
    return true;
  }
}
