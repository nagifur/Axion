import { Agent } from './actors/agent.ts';
import type { Creature } from './actors/creature.ts';
import { assignCellOccupants } from './facility/cellOccupants.ts';
import { Arrivals } from './facility/arrivals.ts';
import { ElevatorRides } from './facility/elevatorRides.ts';
import { enterThroughDoor, leaveFacility, returnToThreshold } from './facility/transport.ts';
import type { SimCharacter, SimCreature, SimImpostor } from './actors/roster.ts';
import type { Door, Point, Room, Spot } from './rooms/room.ts';
import { ParticleSystem } from './rooms/particles.ts';
import { RoomEffects } from './rooms/roomEffects.ts';
import { WorldPopulation } from './actors/worldPopulation.ts';
import type { PassageDoor, PassagePart } from './facility/door.ts';
import { Elevator } from './facility/elevator.ts';
import { PassageNetwork } from './facility/passages.ts';
import { PassageAccess } from './facility/passageAccess.ts';
import * as routing from './facility/routing.ts';
import { maybePick } from './random.ts';
import { checkElectricalApproach } from './props/electrical.ts';
import { reactToCreatures } from './actors/creatureReactions.ts';
import { reactToTrespassing, syncStaffEscorts } from './facility/trespass.ts';
import { VoreSystem } from './vore/voreSystem.ts';
import { LevelState, type LevelDefinitions } from './events/levelState.ts';
import { LEVEL_DEFINITIONS, LEVEL_EVENTS, restoreCellContainment } from './events/levelEvents.ts';
import { IncidentTracker } from './events/incidents.ts';
import { EventState, type EventDefinition } from './events/eventState.ts';
import { FACILITY_EVENTS, type AchievementId } from './events/facilityEvents.ts';
import { Crowd } from './actors/crowd.ts';
import { updateStatuses } from './worldStatuses.ts';
import { ReceptionSystem } from './actors/reception.ts';

export type LogTone = 'default' | 'muted' | 'ok' | 'warn' | 'alert';
export type CameraActor = Agent | Creature;

/** How far apart, in room pixels, two agents can be to start a chat. */
const CHAT_RANGE = 260;

export interface WorldOptions {
  roster: SimCharacter[];
  creatureRoster?: SimCreature[];
  rooms: readonly Room[];
  now?: () => Date;
  /** Simulation seconds before external crews recover a blocked designated entrance; false disables it. */
  externalEntranceRepairSeconds?: number | false;
  levels?: LevelDefinitions;
  events?: Readonly<Record<string, EventDefinition<World>>>;
}

export interface WorldHooks {
  log?: (text: string, tone: LogTone) => void;
  /** `room` is set for things that only count when seen on that room's camera. */
  achieve?: (id: AchievementId, room?: Room) => void;
  removed?: (agent: Agent) => void;
}

export class World {
  time = 0;
  private cameraAgents: Agent[] = [];
  readonly creatures: readonly Creature[];
  readonly roster: SimCharacter[];
  readonly rooms: readonly Room[];
  readonly now: () => Date;
  hooks: WorldHooks = {};
  readonly particles = new ParticleSystem();
  /** Everything about swallowing: hunts, digestion, absorption and remains. */
  readonly vore = new VoreSystem(this);
  readonly crowd = new Crowd();
  /** Related steps grouped into incidents for the monitoring feed; see incidents.ts. */
  readonly incidents = new IncidentTracker(this);
  readonly events: EventState<World>;
  private readonly levels = new Map<number, LevelState>();
  private readonly roomEffects = new RoomEffects();
  private readonly elevators = new Map<Room, Elevator>();
  private readonly passages: PassageNetwork;
  private readonly access: PassageAccess;
  private readonly rides = new ElevatorRides(this);
  private readonly arrivals = new Arrivals(this);
  private readonly population: WorldPopulation;
  readonly reception = new ReceptionSystem(this);

  constructor(options: WorldOptions) {
    this.population = new WorldPopulation(options.externalEntranceRepairSeconds);
    this.roster = options.roster;
    this.rooms = Object.freeze([...options.rooms]);
    this.creatures = assignCellOccupants(options.creatureRoster ?? [], this.rooms);
    this.now = options.now ?? (() => new Date());
    this.events = new EventState(this, this, 'Facility', { ...FACILITY_EVENTS, ...options.events });
    const definitions = options.levels ?? LEVEL_DEFINITIONS;
    const roomsByLevel = new Map<number, Room[]>();
    for (const room of this.rooms) {
      const floorRooms = roomsByLevel.get(room.level);
      if (floorRooms) floorRooms.push(room);
      else roomsByLevel.set(room.level, [room]);
      if (room.elevator) this.elevators.set(room, new Elevator(room.elevator.big ? 10 : 1));
    }
    for (const [number, rooms] of roomsByLevel) {
      const definition = definitions[number];
      this.levels.set(number, new LevelState(this, number, rooms, {
        ...definition, events: { ...LEVEL_EVENTS, ...definition?.events },
      }));
    }
    this.passages = new PassageNetwork(this.rooms, (id) => this.room(id));
    this.access = new PassageAccess(this.passages, (id) => this.room(id));
  }

  log(text: string, tone: LogTone = 'default') {
    this.hooks.log?.(text, tone);
  }

  achieve(id: AchievementId, room?: Room) {
    this.hooks.achieve?.(id, room);
  }

  /** Notify observers after an agent has been removed. */
  notifyAgentRemoved(agent: Agent): void {
    this.hooks.removed?.(agent);
  }

  /** People in a room on camera, in insertion order. */
  get agents(): readonly Agent[] {
    return this.cameraAgents;
  }

  /** Changes camera membership only; callers own the actor's lifecycle transition. */
  addToCamera(agent: Agent) {
    if (!this.cameraAgents.includes(agent)) this.cameraAgents.push(agent);
  }

  removeFromCamera(agent: Agent) {
    this.cameraAgents = this.cameraAgents.filter((other) => other !== agent);
  }

  room(id: string): Room | undefined {
    return this.rooms.find((room) => room.id === id);
  }

  level(number: number): LevelState | undefined {
    return this.levels.get(number);
  }

  elevatorFor(room: Room): Elevator | undefined {
    return this.elevators.get(room);
  }

  passageDoorFor(door: Door): PassageDoor | undefined {
    return this.passages.stateFor(door);
  }

  /** Whether someone with this character's starting loadout could use the door; see `PassageAccess`. */
  canUsePassage(character: SimCharacter, door: Door): boolean {
    return this.access.canUse(character, door);
  }

  canAgentUsePassage(agent: Agent, door: Door, clearance = -1): boolean {
    return this.access.agentCanUse(agent, door, clearance);
  }

  /** Desperate staff may pry a jammed door they would otherwise be cleared to use. */
  canAgentForcePassage(agent: Agent, door: Door, clearance = -1): boolean {
    return this.access.agentCanForce(agent, door, clearance);
  }

  /** Whether the agent could use, or desperately pry, this passage once `part` is repaired. */
  canAgentUseRepairedPassage(agent: Agent, door: Door, part: PassagePart, clearance = -1): boolean {
    return this.access.agentCanUseRepaired(agent, door, part, clearance);
  }

  /** Locked doors need authorization; anyone may slip through a door that is at least half open. */
  canAgentCross(agent: Agent, door: Door): boolean {
    return this.access.agentCanCross(agent, door);
  }

  /** Other rooms on camera that `room`'s elevator stops at, ordered by level. */
  elevatorStops(room: Room): Room[] {
    return routing.elevatorStops(this, room);
  }

  /** Authored work rooms on the highest allowed work floor, or any enterable room there when none are authored. */
  workRooms(character: SimCharacter): Room[] {
    return routing.workRooms(this, character);
  }

  /** First door or elevator stop on a clearance-safe route to a work floor. */
  stepTowardWork(character: SimCharacter, room: Room, agent?: Agent): Door | Room | undefined {
    return routing.stepTowardWork(this, character, room, agent);
  }

  /** Everyone in the facility, including people riding the elevator between floors and anyone swallowed. */
  everyone(): Agent[] {
    return [...this.agents, ...this.rides.riders(), ...this.vore.swallowedAgents()];
  }

  isRiding(agent: Agent) {
    return this.rides.has(agent);
  }

  isNight() {
    const hour = this.now().getHours();
    return hour < 6;
  }

  /** How many staff should be around in total, following the viewer's local time. */
  targetPopulation() {
    return this.population.target(this);
  }

  presentCount() {
    return this.everyone().filter((agent) =>
      !agent.character.generatedStaff && !agent.security && !agent.receptionist && !agent.impostor && !agent.leaving).length;
  }

  isPresent(characterId: string) {
    return this.everyone().some((agent) => !agent.impostor && agent.character.id === characterId);
  }

  agentsIn(room: Room) {
    return this.agents.filter((agent) => agent.room === room);
  }

  /** Creatures physically in `room`: a cell's resident, or any that broke out and roamed here. */
  creaturesIn(room: Room) {
    return this.creatures.filter((creature) => creature.onCamera && creature.room === room);
  }

  actorsIn(room: Room): CameraActor[] {
    return [...this.agentsIn(room), ...this.creaturesIn(room)];
  }

  /** Prey inside the predators in `room`: on no floor of their own, but their status popups still show there. */
  swallowedIn(room: Room): CameraActor[] {
    return this.vore.swallowedIn(room);
  }

  /** Completes an escort, or restores an off-camera escapee to its assigned cell. */
  recontain(creature: Creature, at?: Point) {
    if (creature.dead || creature.contained || creature.swallowed || creature.consumed) return;
    const escort = creature.escort;
    const from = creature.escaped ? 'outside the facility' : `the ${creature.room.name}`;
    creature.returnHome(this, at);
    this.incidents.record('recontained', { creature, other: escort, room: creature.home });
    this.log(escort ? `Containment restored: ${escort.character.name} escorted ${creature.character.name} back to ${creature.home.name}.`
      : `Containment restored: ${creature.character.name} was returned to ${creature.home.name} from ${from}.`, 'ok');
    restoreCellContainment(this, creature);
  }

  freeSpot(room: Room, kind: Spot['kind'], agent?: Agent): Spot | undefined {
    const taken = new Set(this.agents.map((agent) => agent.spot));
    const free = room.spots.filter((spot) => spot.kind === kind && !spot.prop.broken && !taken.has(spot) &&
      (!agent || room.canRoute(agent, spot, agent.ghost)));
    return maybePick(free);
  }

  findChatPartner(agent: Agent): Agent | undefined {
    if (agent.leaving) return undefined;
    const candidates = this.agents.filter((other) =>
      other !== agent && !other.security && other.room === agent.room && !other.busy && !other.removed && Math.abs(other.x - agent.x) < CHAT_RANGE &&
      agent.receptionCheckIn !== 'pending' && !agent.receptionist &&
      other.receptionCheckIn !== 'pending' && !other.receptionist &&
      agent.room.canReach(agent, other, agent.ghost));
    return maybePick(candidates);
  }

  /** First door toward the nearest room with a way out; null if `room` has one (see routing.ts). */
  doorTowardExit(room: Room, doorsOnly = false, agent?: Agent, tailgate = false): Door | null {
    return routing.doorTowardExit(this, room, doorsOnly, agent, tailgate);
  }

  /** Puts people around the facility immediately so the cameras never start empty. */
  populate() {
    this.population.populate(this, this.elevators.keys());
    this.reception.initialize();
  }

  staffSecurityPost(post: Room, initial = false) {
    return this.population.staffSecurityPost(this, post, initial);
  }

  spawn(character: SimCharacter, room: Room, at: Point, impostor?: SimImpostor) {
    return this.arrivals.spawn(character, room, at, impostor);
  }

  pickArrival(): SimCharacter | undefined {
    return this.population.pickArrival(this);
  }

  arriveByElevator(character: SimCharacter, room: Room, impostor?: SimImpostor) {
    return this.arrivals.byElevator(character, room, impostor);
  }

  arriveByDoor(character: SimCharacter, room: Room, door: Door, impostor?: SimImpostor) {
    return this.arrivals.byDoor(character, room, door, impostor);
  }

  arriveThroughWall(character: SimCharacter, room: Room) {
    return this.arrivals.throughWall(character, room);
  }

  /** Brings a new person (or a disguised impostor) into the facility through one of its ways in. */
  arrive(character = this.pickArrival(), impostor?: SimImpostor, requireReception = true) {
    if (!character) return undefined;
    const agent = this.population.arrive(this, character, impostor);
    if (agent && requireReception) this.reception.requireCheckIn(agent);
    return agent;
  }

  /** Moves an agent through a door that leads to another room on camera. */
  transfer(agent: Agent, door: Door) {
    const unlinkedCell = door.cell && !door.to;
    if (unlinkedCell || !this.canAgentCross(agent, door)) {
      this.log(unlinkedCell
        ? `${agent.character.name} cannot enter the ${door.id} cell in ${agent.room.name}: no cell room is connected.`
        : `Access denied: ${agent.character.name} cannot use the ${door.id} door in ${agent.room.name}.`, 'warn');
      returnToThreshold(agent, this, door);
      return;
    }
    const room = door.to && this.room(door.to.room);
    const arrival = room?.doors.find((other) => other.id === door.to!.door);
    if (!room || !arrival) {
      this.remove(agent, door.id);
      return;
    }
    agent.room = room;
    agent.x = arrival.outside.x;
    agent.y = arrival.outside.y;
    agent.alpha = 0;
    agent.layer = 'room';
    agent.enteredRoomAt = this.time;
    // People who were on their way out keep heading for the exit.
    const onward = agent.leaving ? leaveFacility(agent, this, agent.revealed) : [];
    agent.setPlan(this, [enterThroughDoor(arrival), ...onward], !agent.leaving);
  }

  /** The car has left `agent.room` with the agent inside: off camera, or to another floor on camera. */
  elevatorDeparted(agent: Agent, destination?: Room) {
    this.rides.depart(agent, destination);
  }

  remove(agent: Agent, via: string) {
    if (agent.removed) return;
    agent.releaseStaffEscort(this);
    agent.removed = true;
    agent.workStint = undefined;
    agent.workHistory.length = 0;
    this.reception.departed(agent);
    agent.setPlan(this, []);
    this.removeFromCamera(agent);
    this.rides.cancel(agent);
    const name = agent.character.name;
    const { room } = agent;

    this.vore.release(agent);
    if (agent.security) {
      agent.releaseTarget();
      this.staffSecurityPost(agent.security.post);
      this.log(`${name} left security duty via the ${via}.`, 'muted');
    } else if (agent.impostor) {
      const resident = this.creatures.find((creature) => creature.character.id === agent.impostor!.id && creature.away);
      if (resident) {
        resident.away = false;
        this.log(`Containment restored: ${resident.character.name} is back in ${resident.room.name}.`, 'ok');
      } else if (agent.revealed) this.log(`${agent.impostor.name} escaped ${room.label}. Containment team dispatched.`, 'alert');
      else this.log(`Duplicate badge signal for ${name} lost. Subject left ${room.label} unidentified.`, 'warn');
    } else {
      if (!agent.character.generatedStaff) this.population.departed(agent.character, this.time);
      if (via === 'elevator') this.log(`${name} took the elevator.`, 'muted');
      else if (via === 'wall') {
        this.log(`${name} phased through the wall of the ${room.name}.`, 'muted');
        this.achieve('ghost-story', room);
      } else this.log(`${name} left the ${room.name} through the ${via} door.`, 'muted');
    }
    this.notifyAgentRemoved(agent);
  }

  /** Player clicked someone on the feed. */
  interact(agent: Agent): 'revealed' | 'woke' | 'verified' | null {
    if (agent.dead) return null;
    if (agent.impostor && !agent.revealed) {
      agent.revealed = true;
      agent.say('!', 3);
      this.log(`Shapeshifter identified: ${agent.impostor.name} "${agent.impostor.nickname}" was posing as ${agent.character.name}!`, 'alert');
      this.achieve('doppelganger');
      agent.setPlan(this, leaveFacility(agent, this, true));
      return 'revealed';
    }

    if (!agent.incapacitated && agent.statuses.wake()) {
      agent.say('!', 1.5);
      this.log(`${agent.character.name} was woken up by a camera ping.`, 'default');
      this.achieve('rude-awakening');
      return 'woke';
    }

    const twin = this.everyone().find((other) => other.impostor && !other.revealed && other.character.id === agent.character.id);
    if (twin && !agent.impostor) {
      this.log(`Badge ${agent.character.employeeID} verified: this ${agent.character.name} is genuine.`, 'ok');
      return 'verified';
    }
    return null;
  }

  /** Actors leave a prop that broke, was taken over or can no longer be used by them. */
  private endInvalidPropUse() {
    for (const actor of [...this.everyone(), ...this.creatures]) {
      const prop = actor.insideProp;
      if (!prop || (!prop.broken && prop.occupant === actor && actor.room.props.includes(prop) &&
        !actor.dead && !actor.held && !actor.swallowed && !actor.statuses.blocksActions)) continue;
      if (actor instanceof Agent) actor.setPlan(this, []);
      else actor.stopPropUse();
    }
  }

  /** Whether the agent sits out this step: removed, held, dead, swallowed, or being moved by their escort leader. */
  private skipsUpdate(agent: Agent): boolean {
    return agent.removed || agent.held || agent.dead || agent.swallowed ||
      (agent.staffEscort?.target === agent && !agent.staffEscort.lift);
  }

  /** Whoever is sitting on, or heading for, a prop that broke gives up on it. */
  private dropInvalidSeat(agent: Agent) {
    if (agent.spot && !agent.room.spots.includes(agent.spot)) {
      agent.setPlan(this, []);
    }
    const seat = agent.spot?.prop;
    if (seat?.broken && !agent.tripping) {
      if (agent.sitting) {
        agent.say('!', 1.5);
        this.log(`${agent.character.name}'s ${seat.type} broke in the ${agent.room.name}.`, 'warn');
      }
      agent.setPlan(this, []);
    }
  }

  private updateAgent(agent: Agent, dt: number, blockedSeconds: number) {
    this.dropInvalidSeat(agent);
    const from = { x: agent.x, y: agent.y };
    const room = agent.room;
    if (!agent.staffEscort) {
      reactToCreatures(agent, this);
      reactToTrespassing(agent, this);
    }
    agent.update(this, dt, blockedSeconds);
    if (dt > 0 && agent.moving && agent.room === room) checkElectricalApproach(agent, this, from);
  }

  update(dt: number) {
    if (!Number.isFinite(dt) || dt < 0) throw new Error('World update needs a finite, non-negative timestep.');
    this.particles.update(dt);
    for (const room of this.rooms) for (const remains of room.remains) remains.step(room, dt);
    const frameStart = this.time;
    this.time += dt;
    this.events.update(frameStart, dt);
    for (const level of this.levels.values()) level.update(frameStart, dt);
    const blockedSeconds = updateStatuses(this, dt);
    this.endInvalidPropUse();
    this.vore.update(dt);
    for (const elevator of this.elevators.values()) elevator.update(this, dt);
    this.passages.update(this, dt);
    this.rides.deliverDue();

    this.population.update(this, dt);
    this.reception.update();
    this.crowd.beginFrame(this);

    for (const agent of [...this.rides.riders(), ...this.vore.swallowedAgents()]) {
      if (!agent.removed && (agent.workStint || agent.workTrip)) agent.checkReservations(this);
    }
    // The snapshot keeps people who left the camera mid-step (swallowed, say), so each turn rechecks eligibility.
    for (const agent of [...this.agents]) {
      if (!this.skipsUpdate(agent)) this.updateAgent(agent, dt, blockedSeconds.get(agent) ?? 0);
      else if (!agent.removed && (agent.workStint || agent.workTrip)) agent.checkReservations(this);
    }

    this.reception.process(dt, blockedSeconds);
    syncStaffEscorts(this);
    for (const creature of this.creatures) creature.update(this, dt, blockedSeconds.get(creature) ?? 0);
    this.crowd.finishFrame(this);
    this.roomEffects.update(this, dt);
    this.vore.sync();
    for (const agent of this.everyone()) agent.updateDarkness();
  }
}
