import type { SimCharacter, SimImpostor } from './roster.ts';
import type { Door, Facing, Point, Room, Spot } from '../rooms/room.ts';
import { CHARACTER_FRAMES, HOLD_ITEM_CYCLE, IDLE_CYCLES, IDLE_FRAME_SECONDS, SIT_CYCLES, TALK_RIGHT_CYCLE, TRIP_CYCLE, USE_ITEM_CYCLE, WALK_CYCLES, WALK_STRIDE, type FrameName } from '../rendering/characterSprites.ts';
import type { World } from '../world.ts';
import type { Item } from '../items/item.ts';
import type { Prop } from '../props/prop.ts';
import { AgentInventory } from './agentInventory.ts';
import { createLiveStats, hasMagic, recoverStamina, type LiveStats } from './stats.ts';
import { AgentMotion } from './agentMotion.ts';
import { breakOffConversation, isSpeaking, type Conversation } from './conversation.ts';
import { planInterrupt, planNext } from './planning.ts';
import type { RepairTarget } from '../facility/repairs.ts';
import { StatusEffects } from './statusEffects.ts';
import type { SecurityDuty } from '../facility/security.ts';
import type { StaffEscort } from '../facility/trespass.ts';
import { VoreState, insideActivity } from '../vore/voreState.ts';
import type { Exertion } from './needs.ts';
import type { Crowd } from './crowd.ts';
import type { Creature } from './creature.ts';
import { isWorkstation, onWorkDuty, type PropTarget } from '../props/propUse.ts';

// Agent state and the task runner. The tasks themselves live in tasks.ts, conversation.ts,
// items/itemTasks.ts and facility/transport.ts; choosing what to do next lives in planning.ts
// and floor movement in agentMotion.ts.

export type Bubble = '!' | '…' | '?' | '♥' | 'Meow!' | null;

/** A unit of behaviour. Agents run one task at a time from their plan. */
export interface Task {
  activity: string;
  /** Whether a coworker can pull the agent into a conversation mid-task. */
  interruptible: boolean;
  /** This task takes place while seated at a reserved spot. */
  sitting?: boolean;
  /** Movement between rooms or in/out of the facility. */
  transport?: boolean;
  /** A transport task can allow pickup until the actual crossing or boarding begins. */
  draggable?: boolean;
  /** The specific passage this task intentionally opens or crosses. */
  passageDoor?: Door;
  falling?: boolean;
  /** Finish recovering before abandoning a broken seat. */
  tripping?: boolean;
  /** Reserves damaged equipment while walking to it or repairing it. */
  repairTarget?: RepairTarget;
  /** Pins a caretaker assignment during its current walk, visit, or transport hop. */
  creatureCare?: true;
  careTarget?: Creature;
  /** The phase of voluntary disposal, if this task belongs to one. */
  remainsDisposal?: 'travel' | 'activity';
  /** Urgent behavior that must not give way to disposal. */
  urgent?: boolean;
  /** Survival plan; ordinary interruptions must not restart it mid-approach. */
  needs?: boolean;
  exertion?: Exertion;
  /** The carried item this task is using, once it has started. */
  readonly usingItem?: Item | null;
  /** Called on first execution and again when an interrupted task resumes. */
  start?(agent: Agent, world: World): void;
  /** Checked even when actions are blocked or the task is waiting to resume. */
  reservationValid?(agent: Agent, world: World): boolean;
  reception?: 'customer' | 'operator';
  /** Returns true when the task is finished. */
  update(agent: Agent, world: World, dt: number): boolean;
  end?(agent: Agent, world: World): void;
  /** Release a queued task's resources, including those of an interrupted task waiting to resume. */
  cancel?(agent: Agent, world: World): void;
}

let nextUid = 1;

export class Agent {
  readonly actorKind = 'agent' as const;
  readonly statuses = new StatusEffects({ kind: 'agent', entity: this }, (id, active) => {
    if (id === 'dead' && !active) this.deathHandled = false;
  });
  readonly uid = nextUid++;
  readonly character: SimCharacter;
  readonly impostor?: SimImpostor;
  readonly stats: LiveStats;
  /** Swallowing and being swallowed; see vore.ts and voreSystem.ts. */
  readonly vore = new VoreState();
  security?: SecurityDuty;
  /** Receptionists operate one configured staffed prop and are not regular roster employees. */
  receptionist?: { prop: Prop; room: Room };
  /** Check-in is per facility stay; `pending` agents are held to the reception workflow. */
  receptionCheckIn?: 'pending' | 'checked-in';
  /** Floor and door clearance for a maintenance trip to critical damage; kept until back on a cleared floor. */
  workOrderClearance?: number;
  staffEscort?: StaffEscort;
  revealed = false;
  /** The room this agent is currently in. */
  room: Room;

  x: number;
  y: number;
  facing: Facing = 'front';
  moving = false;
  walkDistance = 0;
  private idleElapsed = 0;
  private taskElapsed = 0;
  layer: 'room' | 'inside' = 'room';
  alpha = 1;

  bubble: Bubble = null;
  private bubbleTimer = 0;
  private currentActivity = 'Arriving';
  /** When they entered the facility, and when they entered their current room. */
  arrivedAt = 0;
  enteredRoomAt = 0;
  leaving = false;
  removed = false;
  held = false;
  /** Currently hidden inside a prop, or travelling voluntarily to one. */
  insideProp?: Prop;
  propTrip?: PropTarget;
  workStint?: PropTarget & { worked: number; limit: number };
  /** Actual workstation use, most recent instance first; survives a stint reset. */
  readonly workHistory: Prop[] = [];

  get workTrip(): PropTarget | undefined {
    return this.propTrip && isWorkstation(this.propTrip.prop) ? this.propTrip : undefined;
  }
  spot?: Spot;
  /** Loose item this agent is on their way to pick up, so others leave it to them. */
  curiousAbout?: Item;
  conversation?: Conversation;
  shake = 0;
  eyeFlash = 0;
  expiresAt = Infinity;

  private task?: Task;
  private plan: Task[] = [];
  private readonly belongings: AgentInventory;
  private readonly motion = new AgentMotion();
  private deathHandled = false;

  constructor(character: SimCharacter, room: Room, at: Point, impostor?: SimImpostor) {
    this.character = character;
    this.room = room;
    this.impostor = impostor;
    this.stats = createLiveStats(impostor?.stats ?? character.stats, () => this.statuses.apply('dead'), () => this.dead);
    this.x = at.x;
    this.y = at.y;
    this.belongings = new AgentInventory(this);
    this.updateDarkness();
  }

  get ghost() {
    return this.character.behavior.ghost && !this.impostor;
  }

  get incapacitated(): boolean {
    return this.statuses.incapacitated;
  }

  get dead(): boolean {
    return this.statuses.has('dead');
  }

  get napping(): boolean {
    return this.statuses.has('napping');
  }

  /** Inside a predator: off the floor and off the feed until spat out or absorbed. */
  get swallowed(): boolean {
    return this.vore.inside !== null;
  }

  get activity(): string {
    if (this.vore.inside) return insideActivity(this.vore.inside);
    const status = this.statuses.activity;
    if (status) return status;
    return this.staffEscort?.target === this ? `Being escorted to ${this.staffEscort.destination.label}` : this.currentActivity;
  }

  set activity(activity: string) {
    this.currentActivity = activity;
  }

  get hasMagic() {
    return hasMagic(this.stats);
  }

  get item(): Item | null {
    return this.belongings.item;
  }

  get inventory(): readonly Item[] {
    return this.belongings.inventory;
  }

  /** Room lighting affects this actor, not the room, when a personal light is held. */
  updateDarkness() {
    if (!this.dead && !this.removed && !this.swallowed && this.layer === 'room'
      && this.room.darkness > 0 && !this.item?.light) this.statuses.apply('darkness');
    else this.statuses.remove('darkness');
  }

  hasAccessCard(level: number) { return this.belongings.hasAccessCard(level); }
  receiveStoredItem(item: Item) { this.belongings.receiveStoredItem(item); }
  storeItem() { return this.belongings.storeItem(); }
  retrieveItem(item: Item) { this.belongings.retrieveItem(item); }
  pickUpItem(item: Item) { this.belongings.pickUpItem(item); }
  dropItem() { return this.belongings.dropItem(); }
  receiveItem(item: Item) { this.belongings.receiveItem(item); }
  takeAllItems() { return this.belongings.takeAllItems(); }
  consumeItem() { return this.belongings.consumeItem(); }

  get busy() {
    return this.statuses.blocksActions || this.held || !!this.insideProp || !this.task?.interruptible || !!this.conversation ||
      this.leaving || !!this.staffEscort || this.meetingNeeds;
  }

  /** Still part of the facility's staff on camera: alive, not swallowed, and neither gone nor on the way out. */
  get active() {
    return !this.removed && !this.dead && !this.swallowed && !this.leaving;
  }

  /** The task being run, or the next one queued while between tasks. */
  private get currentOrNextTask(): Task | undefined {
    return this.task ?? this.plan[0];
  }

  /** On a room's floor in full view: not removed, held, swallowed, hidden in a prop, in transit between layers or fading. */
  private get onRoomFloor() {
    return !this.removed && !this.held && !this.swallowed && !this.insideProp && this.layer === 'room' && this.alpha >= 1;
  }

  /** The current or next queued task can be dropped for something more pressing. */
  get interruptible() {
    return this.currentOrNextTask?.interruptible ?? true;
  }

  /** Extra clearance granted by current duties: recapturing a creature or a maintenance work order. */
  get dutyClearance(): number {
    return Math.max(this.security?.containmentClearance ?? -1, this.workOrderClearance ?? -1);
  }

  get disposingRemains() {
    return !!this.currentOrNextTask?.remainsDisposal;
  }

  /** Animation time while actually performing a disposal activity. */
  get disposalActivityTime(): number | undefined {
    return this.task?.remainsDisposal === 'activity' && this.exposed && !this.dead && !this.statuses.blocksActions &&
      !this.staffEscort && !this.statuses.has('scared') ? this.taskElapsed : undefined;
  }

  get urgent() {
    return !!this.currentOrNextTask?.urgent;
  }

  get meetingNeeds() {
    return !!this.currentOrNextTask?.needs;
  }

  get canJoinReceptionQueue() {
    const task = this.currentOrNextTask;
    return !task || task.reception === 'customer';
  }

  get queuingAtReception() {
    return this.task?.reception === 'customer';
  }

  get workingReception() {
    return this.task?.reception === 'operator';
  }

  get needsExertion(): Exertion {
    if (this.dead || this.held || this.swallowed || this.statuses.blocksActions) return 'idle';
    return this.motion.ranThisFrame ? 'running' : this.moving ? 'walking' : this.task?.exertion ?? 'idle';
  }

  get transporting() {
    return !!this.task?.transport || !!this.plan[0]?.transport;
  }

  /** Standing on a room's floor where others can get at them, not in transit, held, escorted, leaving or swallowed. */
  get exposed() {
    return this.onRoomFloor && !this.leaving &&
      this.staffEscort?.target !== this && !this.task?.transport && !this.task?.falling && !this.plan[0]?.falling;
  }

  get draggable() {
    const task = this.currentOrNextTask;
    return !this.incapacitated && !this.security?.target && !this.staffEscort && this.onRoomFloor &&
      !this.task?.falling && !this.plan[0]?.falling &&
      ((!this.leaving && !task?.transport) || (task?.transport === true && task.draggable === true));
  }

  get sitting() {
    return !this.held && !!this.task?.sitting && !this.moving;
  }

  get tripping() {
    return !!this.task?.tripping;
  }

  /** Full-opacity floor approaches count, even when the destination is a door or lift. */
  get crowdBody(): boolean {
    const task = this.currentOrNextTask;
    return this.onRoomFloor && !this.dead && !this.ghost && !this.sitting && !task?.falling &&
      this.staffEscort?.target !== this && (!task?.transport || task.draggable === true);
  }

  get canTripInCrowd(): boolean {
    return this.crowdBody && !this.tripping && !this.statuses.blocksActions && !this.staffEscort &&
      this.security?.target?.escort !== this;
  }

  get repairTarget(): RepairTarget | undefined {
    return this.task?.repairTarget ?? this.plan.find((task) => task.repairTarget)?.repairTarget;
  }

  get caringForCreatures() {
    return !!this.task?.creatureCare || this.plan.some((task) => task.creatureCare);
  }

  get careTarget() {
    return this.task?.careTarget ?? this.plan.find((task) => task.careTarget)?.careTarget;
  }

  get passageDoor(): Door | undefined {
    return this.task?.passageDoor;
  }

  get frame(): { name: FrameName; flip: boolean } {
    if (this.statuses.blocksActions) {
      const cycle = this.sitting ? SIT_CYCLES[this.facing] : IDLE_CYCLES[this.facing];
      const index = this.incapacitated ? 0 : Math.floor(this.idleElapsed / IDLE_FRAME_SECONDS) % cycle.length;
      return { name: cycle[index], flip: this.facing === 'left' };
    }
    const speaking = !this.held && this.conversation && isSpeaking(this.conversation, this);
    const walking = this.moving && !this.held;
    const tripping = !this.held && this.tripping;
    const usingItem = !this.held && this.item !== null && this.task?.usingItem === this.item;
    const cycle = tripping ? TRIP_CYCLE
      : usingItem ? USE_ITEM_CYCLE
      : walking ? WALK_CYCLES[this.facing]
      : this.sitting ? SIT_CYCLES[this.facing]
      : speaking && (this.facing === 'left' || this.facing === 'right') ? TALK_RIGHT_CYCLE
      : this.item ? HOLD_ITEM_CYCLE
      : IDLE_CYCLES[this.facing];
    const phase = tripping || usingItem ? this.taskElapsed / IDLE_FRAME_SECONDS
      : walking ? this.walkDistance / WALK_STRIDE : this.idleElapsed / IDLE_FRAME_SECONDS;
    return { name: cycle[Math.floor(phase) % cycle.length], flip: this.facing === 'left' };
  }

  get height() {
    return CHARACTER_FRAMES.idleRight1.h * this.character.scale;
  }

  say(bubble: Bubble, seconds = 2) {
    this.bubble = bubble;
    this.bubbleTimer = seconds;
  }

  face(target: Point) {
    if (Math.abs(target.x - this.x) < 2) return;
    this.facing = target.x < this.x ? 'left' : 'right';
  }

  /** Replaces whatever the agent is doing. */
  setPlan(world: World, tasks: Task[], preservePropTrip = false) {
    this.statuses.wake();
    breakOffConversation(this, world);
    this.task?.end?.(this, world);
    this.insideProp?.leave(this);
    for (const queued of this.plan) queued.cancel?.(this, world);
    this.task = undefined;
    this.taskElapsed = 0;
    this.spot = undefined;
    this.curiousAbout = undefined;
    if (!preservePropTrip) this.propTrip = undefined;
    this.plan = tasks;
  }

  /** Pauses the current task to run another one first, then resumes. */
  interrupt(world: World, task: Task) {
    if (this.dead) return;
    if (this.task) this.plan.unshift(this.task);
    this.task = task;
    this.taskElapsed = 0;
    task.start?.(this, world);
    if (this.task === task) this.activity = task.activity;
  }

  moveToward(target: Point, dt: number, speedMul = 1, crowd?: Crowd): boolean {
    return this.motion.moveToward(this, target, dt, speedMul, crowd);
  }

  movementSpeed(speedMul = 1): number {
    return this.motion.movementSpeed(this, speedMul);
  }

  /** Consumes reached waypoints, carrying unused frame time into the next segment. */
  moveAlongPath(path: Point[], dt: number, speedMul = 1, crowd?: Crowd): boolean {
    return this.motion.moveAlongPath(this, path, dt, speedMul, crowd);
  }

  /** Counts down the speech bubble and the shake and eye-flash effects. */
  private fadeEffects(dt: number) {
    if (this.bubbleTimer > 0) {
      this.bubbleTimer -= dt;
      if (this.bubbleTimer <= 0) this.bubble = null;
    }
    this.shake = Math.max(0, this.shake - dt);
    this.eyeFlash = Math.max(0, this.eyeFlash - dt);
  }

  /** Tasks whose reserved spot or target has gone are ended (the active one) or cancelled (the queued ones). */
  private dropLostReservations(world: World) {
    const active = this.task;
    if (active?.reservationValid?.(this, world) === false) {
      this.task = undefined;
      this.taskElapsed = 0;
      active.end?.(this, world);
    }
    for (let i = this.plan.length - 1; i >= 0; i--) {
      const queued = this.plan[i];
      if (queued.reservationValid?.(this, world) === false) {
        this.plan.splice(i, 1);
        queued.cancel?.(this, world);
      }
    }
  }

  private startNextTask(world: World) {
    if (!this.plan.length) this.plan = planNext(this, world);
    this.task = this.plan.shift();
    this.taskElapsed = 0;
    this.task?.start?.(this, world);
    if (this.task) this.activity = this.task.activity;
  }

  /** Validate workstation duty and task reservations without advancing or replacing the plan. */
  checkReservations(world: World) {
    const trip = this.workTrip;
    if ((this.workStint || trip) && !onWorkDuty(this, world)) {
      this.workStint = undefined;
      if (trip) this.propTrip = undefined;
    }
    this.dropLostReservations(world);
  }

  update(world: World, dt: number, blockedSeconds = 0) {
    this.updateDarkness();
    this.finishDeath(world);
    this.moving = false;
    if (this.removed || this.swallowed) return;
    // Running happens inside task updates, so recover based on whether the last frame ran.
    if (!this.motion.ranThisFrame && !this.dead) recoverStamina(this.stats, dt);
    this.motion.ranThisFrame = false;
    this.fadeEffects(dt);
    this.checkReservations(world);

    if (this.statuses.blocksActions || (dt > 0 && blockedSeconds >= dt)) {
      if (!this.incapacitated) this.idleElapsed = (this.idleElapsed + Math.max(0, dt)) % (IDLE_FRAME_SECONDS * 2);
      return;
    }
    dt = Math.max(0, dt - blockedSeconds);

    const interrupt = planInterrupt(this, world, this.task);
    if (interrupt) this.setPlan(world, interrupt, !!this.workTrip);
    if (!this.task) this.startNextTask(world);
    if (this.statuses.blocksActions) return;
    const task = this.task;
    // Tasks can replace themselves (trips) or remove the agent, so only end the one that ran.
    if (task && task.update(this, world, dt) && this.task === task) {
      this.task = undefined;
      task.end?.(this, world);
    }
    if (task && this.task === task && !this.statuses.blocksActions) this.taskElapsed += Math.max(0, dt);
    this.idleElapsed = this.moving ? 0 : (this.idleElapsed + Math.max(0, dt)) % (IDLE_FRAME_SECONDS * 2);
    this.updateDarkness();
  }

  /** World also calls this for held agents and off-camera riders. */
  finishDeath(world: World) {
    if (!this.dead || this.deathHandled) return;
    this.deathHandled = true;
    this.releaseStaffEscort(world);
    this.setPlan(world, []);
    this.releaseTarget();
    const duty = this.security;
    if (duty && !duty.relieved && world.elevatorFor(duty.post)) {
      world.staffSecurityPost(duty.post);
      world.log(`${this.character.name} died in the ${this.room.name}. A replacement was called to the ${duty.post.name} elevator on ${duty.post.label}.`, 'warn');
    }
  }

  /** End a staff escort without leaving either person tied to the other. */
  releaseStaffEscort(world: World) {
    const escort = this.staffEscort;
    if (!escort) return;
    const { leader, target } = escort;
    leader.staffEscort = undefined;
    target.staffEscort = undefined;
    target.moving = false;
    if (!world.isRiding(target) && world.agents.includes(target)) {
      const point = target.room.nearestWalkable(target);
      target.x = point.x;
      target.y = point.y;
      target.alpha = 1;
      target.layer = 'room';
    }
    target.setPlan(world, []);
  }

  /** A guard lets go of the creature it is chasing or escorting. */
  releaseTarget() {
    const duty = this.security;
    if (!duty) return;
    if (duty.target?.escort === this) duty.target.releaseEscort();
    duty.target = undefined;
  }
}
