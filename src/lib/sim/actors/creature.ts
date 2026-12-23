import { chance, pick, range } from '../random.ts';
import type { SimCreature } from './roster.ts';
import type { Door, Facing, Point, Room } from '../rooms/room.ts';
import type { World } from '../world.ts';
import { distance } from '../rooms/navMap.ts';
import { CHARACTER_FRAMES } from '../rendering/characterSprites.ts';
import { CreatureMotion, type ChaseRules } from './creatureMotion.ts';
import type { Agent } from './agent.ts';
import type { Prop } from '../props/prop.ts';
import { fallMotion, wait } from './tasks.ts';
import { createLiveStats, hasMagic, recoverStamina, type LiveStats } from './stats.ts';
import { StatusEffects } from './statusEffects.ts';
import { VORE_TUNING, type VoreActor, type VoreType } from '../vore/vore.ts';
import { VoreState, insideActivity } from '../vore/voreState.ts';
import { canContinueDisposal } from '../vore/remainsDisposal.ts';
import { canUseDoor, headFor, planActivity, planCreatureDisposal, planCreatureProvision, planFlight, planIdle, watchFor, type CreaturePlan as Plan } from './creaturePlanning.ts';
import { replenishNeed, type Exertion } from './needs.ts';
import { containmentTier } from './creatureCareTuning.ts';
import {
  ATTACK_CHANCE, CREATURE_TUNING, ERRAND_PAUSE_SECONDS, escapeChance, PROVISION_REACH, PROVISION_SEARCH_SECONDS, RESIST_CHANCE,
  SETTLE_SECONDS,
} from './creatureTuning.ts';
import { ATTACK_URGE, changeSatisfaction, ESCAPE_URGE, moodOf, recordSatisfaction, urgeOdds } from './satisfaction.ts';

// Built per call because tuning tables are live-editable.
const attackChase = (): ChaseRules => ({
  reach: CREATURE_TUNING.attack.reach, rerouteSeconds: CREATURE_TUNING.attack.rerouteSeconds, live: true, giveUp: false,
});
const swallowChase = (): ChaseRules => ({
  reach: VORE_TUNING.reach, rerouteSeconds: VORE_TUNING.rerouteSeconds.creature, live: false, giveUp: true,
});

export class Creature {
  readonly actorKind = 'creature' as const;
  readonly statuses = new StatusEffects({ kind: 'creature', entity: this });
  readonly character: SimCreature;
  readonly stats: LiveStats;
  /** Swallowing and being swallowed; see vore.ts and voreSystem.ts. */
  readonly vore = new VoreState();
  /** The cell the creature is assigned to; it stays reserved while the creature is out. */
  readonly home: Room;
  /** Where the creature is now: its cell, or wherever it roamed to after a breach. */
  room: Room;
  x: number;
  y: number;
  facing: Facing = 'front';
  alpha = 1;
  held = false;
  insideProp?: Prop;
  private falling?: ReturnType<typeof fallMotion>;
  /** A disguised resident keeps its cell reservation but is not present on this camera. */
  away = false;
  /** Fled off camera through a way out of the facility; only `World.recontain` brings it back. */
  escaped = false;
  /** Fully absorbed by a predator, until the remains form is removed. */
  consumed = false;
  escort?: Agent;
  private riding = false;
  private currentPlan: Plan = watchFor(range(1, 5));
  private nextProvisionSearch = 0;
  private readonly motion = new CreatureMotion();
  private attackCooldown = 0;
  private layout: Room['props'];
  /** Doors already seen standing fully open, so each opening is only considered once. */
  private readonly noticed = new Set<Door>();

  constructor(character: SimCreature, room: Room) {
    this.character = character;
    this.stats = createLiveStats(character.stats, () => this.statuses.apply('dead'), () => this.dead);
    this.home = room;
    this.room = room;
    this.layout = room.props;
    const point = room.randomFloorPoint();
    if (!room.isWalkable(point)) throw new Error(`${room.id}: no walkable floor for ${character.name}.`);
    this.x = point.x;
    this.y = point.y;
  }

  /** Inside a predator, off the floor until spat out or absorbed. */
  get swallowed() {
    return this.vore.inside !== null;
  }

  /** In its own cell (possibly on its way out of the door). */
  get contained() {
    return !this.escort && !this.escaped && !this.swallowed && !this.consumed && this.room === this.home;
  }

  /** Physically on some camera: not disguised, swallowed, riding an elevator, or gone from the facility. */
  get onCamera() {
    return !this.riding && !this.away && !this.escaped && !this.swallowed && !this.consumed;
  }

  /** An escorted creature shares its guard's elevator position and rendering layer. */
  get layer() {
    return this.escort?.layer ?? 'room';
  }

  /** On its own two feet on some camera: not held, falling, dead, escorted or inside a prop. */
  private get afoot() {
    return !this.held && !this.falling && !this.dead && this.onCamera && !this.escort && !this.insideProp;
  }

  /** On the floor where others can get at it: not dead, escorted, slipping through a doorway or fading in. */
  get exposed() {
    return this.afoot && !this.escaping && this.alpha >= 1;
  }

  get crowdBody(): boolean {
    const plan = this.plan;
    return this.afoot && this.alpha >= 1 && plan.action !== 'enter' &&
      !((plan.action === 'escape' || plan.action === 'disposalDoor') && plan.crossing);
  }

  get draggable() {
    return this.exposed && !this.incapacitated;
  }

  get height() {
    return CHARACTER_FRAMES.idleRight1.h * this.character.scale;
  }

  /** Free to start something new (a hunt): exposed, and neither fleeing, attacking nor already hunting. */
  get idle() {
    return this.exposed && !this.statuses.blocksActions &&
      this.plan.action !== 'flee' && this.plan.action !== 'attack' && this.plan.action !== 'swallow';
  }

  private get plan() { return this.currentPlan; }

  private set plan(next: Plan) {
    if (this.currentPlan.action === 'provision') this.currentPlan.prop.setUser(this, false);
    this.currentPlan = next;
  }

  get meetingNeeds() { return this.plan.action === 'provision'; }

  get needsExertion(): Exertion {
    if (this.held || this.dead || !this.onCamera || this.statuses.blocksActions) return 'idle';
    return this.motion.walking ? (this.motion.dashed ? 'running' : 'walking') : 'idle';
  }

  get hasMagic() {
    return hasMagic(this.stats);
  }

  get dead(): boolean {
    return this.statuses.has('dead');
  }

  get incapacitated(): boolean {
    return this.statuses.incapacitated;
  }

  get loose() {
    return this.afoot && !this.contained;
  }

  get escaping() {
    return !this.dead && (this.plan.action === 'escape' || this.plan.action === 'enter' ||
      (this.plan.action === 'disposalDoor' && this.plan.crossing));
  }

  get disposingRemains() {
    return this.plan.action === 'dispose' || this.plan.action === 'disposalDoor';
  }

  /** Animation time while actually performing a disposal activity. */
  get disposalActivityTime(): number | undefined {
    return this.plan.action === 'dispose' && !this.plan.path.length && !this.motion.walking && this.exposed && !this.statuses.blocksActions
      ? this.plan.remaining : undefined;
  }

  get activity() {
    if (this.vore.inside) return insideActivity(this.vore.inside);
    if (this.consumed) return 'Consumed';
    const status = this.statuses.activity;
    if (status) return status;
    if (this.away) return 'Away from cell';
    if (this.escaped) return 'Escaped the facility';
    if (this.falling) return 'Falling';
    if (this.escort) return `Being escorted to ${this.home.name}`;
    return planActivity(this.plan, this.contained);
  }

  get frame() {
    return this.motion.frame(this, !!this.falling);
  }

  /** Puts the creature back in its cell, e.g. when security recaptures it. */
  returnHome(world: World, at?: Point) {
    if (this.dead) return;
    const delivered = this.escort && this.room === this.home;
    this.releaseEscort();
    this.reposition(this.home, at ?? (delivered ? this.home.nearestWalkable(this) : this.home.randomFloorPoint()), range(2, 6));
    this.escaped = false;
    // The guard's open door is not a new opportunity to escape.
    for (const door of this.home.doors) if (world.passageDoorFor(door)?.open === 1) this.noticed.add(door);
  }

  reposition(room: Room, point: Point, watchSeconds = SETTLE_SECONDS) {
    this.insideProp?.leave(this);
    if (room !== this.room) this.noticed.clear();
    this.room = room;
    this.layout = room.props;
    this.x = point.x;
    this.y = point.y;
    this.alpha = 1;
    this.motion.walking = false;
    this.falling = room.isFloor(point.x, point.y) ? undefined : fallMotion();
    this.plan = watchFor(watchSeconds);
  }

  releaseEscort() {
    if (!this.escort) return;
    if (this.escort.security?.target === this) this.escort.security.target = undefined;
    this.escort = undefined;
    this.riding = false;
    const point = this.room.nearestWalkable(this);
    this.x = point.x;
    this.y = point.y;
    this.alpha = 1;
    this.motion.walking = false;
    this.plan = watchFor(SETTLE_SECONDS);
  }

  private breakFree(world: World, guard: Agent) {
    this.releaseEscort();
    this.layout = this.room.props;
    this.noticed.clear();
    this.injure(world, guard);
    world.log(`${this.character.name} broke free from ${guard.character.name}'s grasp in the ${this.room.name}, injuring the guard!`, 'alert');
    world.incidents.record('broke-free', { creature: this, other: guard, room: this.room });

    const plan = planFlight(this, world, guard);
    if (plan) this.plan = plan;
  }

  /** A happy creature seldom takes a chance to get away; an unhappy one is quick to. */
  private getawayOdds(probability: number, seconds = 1): number {
    return urgeOdds(probability, ESCAPE_URGE[containmentTier(this.character.containmentClass)][moodOf(this)], seconds);
  }

  private injure(world: World, target: Agent) {
    const { damage, cooldown, recoverySeconds } = CREATURE_TUNING.attack;
    this.attackCooldown = cooldown;
    const hp = target.stats.hp;
    const before = hp.current;
    hp.current = Math.max(0, before - damage);
    if (hp.current < before) {
      const { x, y, height } = target;
      const size = height * 0.1;
      world.particles.burst(target.room, 'blood', {
        x: x - size / 2, y: y - height * 0.45, w: size, h: size, floorY: y,
      }, y + 0.5);
    }
    recordSatisfaction(target, 'attacked');
    target.finishDeath(world);
    target.moving = false;
    if (!target.dead) {
      const activity = `Recovering from ${this.character.name}'s attack`;
      target.shake = 0.6;
      target.say('!', recoverySeconds);
      target.setPlan(world, [{ ...wait(recoverySeconds, activity), interruptible: false }]);
      target.activity = activity;
    }
  }

  /** Shared eligibility for selection and pursuit; future attack triggers can build on this. */
  private canAttack(target: Agent) {
    return !target.dead && target.exposed && !target.impostor && !target.ghost && target.room === this.room &&
      this.room.isWalkable(target) && this.room.canReach(this, target);
  }

  private noticeAgents(world: World, dt: number) {
    if (dt <= 0 || this.alpha < 1 || this.escaping || !this.idle) return;
    const tier = containmentTier(this.character.containmentClass);
    const probability = ATTACK_CHANCE[tier];
    if (probability <= 0) return;
    const targets = world.agentsIn(this.room).filter((target) => this.canAttack(target));
    if (!targets.length || !chance(urgeOdds(probability, ATTACK_URGE[tier][moodOf(this)], dt))) return;
    const target = pick(targets);
    this.plan = { action: 'attack', target, path: [], reroute: 0, remaining: CREATURE_TUNING.attack.pursuitSeconds };
    world.log(`${this.character.name} is attacking ${target.character.name} in the ${this.room.name}!`, 'alert');
  }

  private pursueAttack(world: World, plan: Extract<Plan, { action: 'attack' }>, dt: number) {
    plan.remaining -= dt;
    if (!this.canAttack(plan.target) || plan.remaining <= 0) {
      this.attackCooldown = CREATURE_TUNING.attack.cooldown;
      this.plan = watchFor(SETTLE_SECONDS);
      return;
    }
    if (this.motion.closeIn(this, world, plan, plan.target, attackChase(), dt) === 'reached') {
      this.injure(world, plan.target);
      world.log(`${this.character.name} attacked ${plan.target.character.name} in the ${this.room.name}, causing ${CREATURE_TUNING.attack.damage} HP damage!`, 'alert');
      world.incidents.record('attacked', { creature: this, other: plan.target, room: this.room });
      this.plan = watchFor(SETTLE_SECONDS);
    }
  }

  /** Goes after `target`; the swallowing itself happens in VoreSystem once it is within reach. */
  startHunt(target: VoreActor, type: VoreType) {
    this.insideProp?.leave(this);
    this.motion.walking = false;
    this.plan = { action: 'swallow', target, type, path: [], reroute: 0, remaining: VORE_TUNING.huntTimeout };
  }

  /** Abandon an interrupted occupation without losing any carried remains. */
  stopPropUse() {
    this.insideProp?.leave(this);
    if (this.plan.action === 'dispose') this.plan = watchFor(ERRAND_PAUSE_SECONDS);
  }

  private pursueSwallow(world: World, plan: Extract<Plan, { action: 'swallow' }>, dt: number) {
    const { target } = plan;
    plan.remaining -= dt;
    if (!world.vore.eligible(this, target) || plan.remaining <= 0) {
      this.plan = watchFor(SETTLE_SECONDS);
      return;
    }
    const step = this.motion.closeIn(this, world, plan, target, swallowChase(), dt);
    if (step === 'unreachable') {
      this.plan = watchFor(SETTLE_SECONDS);
    } else if (step === 'reached') {
      world.vore.swallow(this, target, plan.type);
      this.plan = watchFor(SETTLE_SECONDS);
    }
  }

  /** Spat back out into `room` at `point` (VoreSystem clears the swallowed state first). */
  emerge(room: Room, point: Point) {
    this.reposition(room, point);
  }

  /** Stops to eye someone up close (e.g. a staff member reaching out to pet it). Never interrupts a dash. */
  hold(seconds: number, toward: Point) {
    if (!this.exposed || this.statuses.blocksActions || this.meetingNeeds ||
      this.plan.action === 'flee' || this.plan.action === 'attack' || this.plan.action === 'swallow') return;
    this.motion.walking = false;
    this.plan = watchFor(seconds);
    if (Math.abs(toward.x - this.x) >= 2) this.facing = toward.x < this.x ? 'left' : 'right';
  }

  canSqueezeThrough(world: World, door: Door): boolean {
    return world.passageDoorFor(door)?.passableAt(CREATURE_TUNING.squeezeOpening) ?? true;
  }

  private disposeRemains(world: World, plan: Extract<Plan, { action: 'dispose' }>, dt: number) {
    if (canContinueDisposal(this, world, plan.site)) {
      if (plan.path.length) {
        if (this.motion.followPath(this, world, plan.path, dt)) return;
      } else {
        const { remains, prop } = plan.site;
        if (prop && !this.insideProp) {
          if (!prop.enter(this)) {
            this.plan = watchFor(ERRAND_PAUSE_SECONDS);
            return;
          }
          this.facing = prop.interactionFacing;
        }
        const from = remains.disposal.seconds - plan.remaining;
        plan.remaining -= dt;
        if (!prop) world.vore.disposalProgress(this, remains, from, remains.disposal.seconds - plan.remaining);
        if (plan.remaining > 0) return;
        world.vore.finishDisposal(this, remains, prop);
      }
    }
    this.insideProp?.leave(this);
    this.plan = watchFor(ERRAND_PAUSE_SECONDS);
  }

  /** Watches the room's doors; a door swinging fully open is a chance to get out. */
  private noticeDoors(world: World) {
    for (const door of this.room.doors) {
      if (world.passageDoorFor(door)?.open !== 1) {
        this.noticed.delete(door);
        continue;
      }
      const failure = this.contained && world.passageDoorFor(door)?.forcedOpen;
      if (this.noticed.has(door) && !failure) continue;
      this.noticed.add(door);
      if (this.escaping || this.plan.action === 'attack' || this.plan.action === 'swallow' || !canUseDoor(this, world, door)) continue;
      if (!failure && !chance(this.contained ? this.getawayOdds(escapeChance(this.character.containmentClass)) : CREATURE_TUNING.looseNoticeChance)) continue;
      const plan = headFor(this, door);
      if (!plan) continue;
      this.plan = plan;
      if (this.contained) world.log(`Warning: ${this.character.name} is moving toward the open door of ${this.room.name}.`, 'warn');
    }
  }

  /** Reached the far side of a doorway: into the linked room, or out of the facility altogether. */
  private cross(world: World, door: Door) {
    const from = this.room;
    const { name, nickname } = this.character;
    const link = door.to;
    const room = link && world.room(link.room);
    const arrival = link && room?.doors.find((other) => other.id === link.door);
    if (!room || !arrival) {
      this.escaped = true;
      this.motion.walking = false;
      this.plan = watchFor(0);
      world.log(`Containment breach: ${name} "${nickname}" fled the facility through the ${door.id} door in the ${from.name}. Security team notified.`, 'alert');
      world.incidents.record('fled', { creature: this, room: from });
      return;
    }
    this.room = room;
    this.layout = room.props;
    this.x = arrival.outside.x;
    this.y = arrival.outside.y;
    this.alpha = 0;
    this.noticed.clear();
    this.plan = { action: 'enter', door: arrival };
    if (from === this.home) {
      world.log(`Containment breach: ${name} "${nickname}" escaped ${from.name} into the ${room.name}! Security team notified.`, 'alert');
      world.incidents.record('escaped', { creature: this, room });
    } else {
      world.log(`${name} "${nickname}" slipped into the ${room.name}.`, 'warn');
      world.incidents.record('roamed', { creature: this, room });
    }
  }

  private syncEscort(world: World) {
    const guard = this.escort;
    this.riding = !!guard && world.isRiding(guard);
    if (!guard) return;
    this.room = guard.room;
    if (this.riding) {
      this.motion.walking = false;
      return;
    }
    const point = this.room.escortSpot(guard);
    this.x = point.x;
    this.y = point.y;
    this.alpha = guard.alpha;
    this.facing = guard.facing;
    this.motion.walking = guard.moving;
    this.motion.distance = guard.walkDistance;
  }

  /** A provision it was heading for or using is lost if it can no longer act there or the serving is gone. */
  private dropSpoiledProvision() {
    if (this.plan.action === 'provision' && (!this.exposed || this.statuses.blocksActions ||
      !this.room.props.includes(this.plan.prop) || !this.plan.prop.creatureServing)) {
      this.plan = watchFor(ERRAND_PAUSE_SECONDS);
    }
  }

  update(world: World, dt: number, blockedSeconds = 0) {
    this.dropSpoiledProvision();
    if (this.held) return;
    this.syncEscort(world);
    if (!dt) return;
    if (this.statuses.blocksActions || !this.onCamera) {
      this.motion.walking = false;
      if (this.onCamera && !this.incapacitated) {
        this.motion.elapsed += dt;
        recoverStamina(this.stats, dt);
      }
      return;
    }
    dt = Math.max(0, dt - blockedSeconds);
    if (dt === 0) {
      this.motion.walking = false;
      return;
    }
    this.motion.dashed = false;
    if (this.falling) {
      if (this.falling(this, world, dt)) {
        this.falling = undefined;
        if (!this.room.isWalkable(this)) Object.assign(this, this.room.nearestWalkable(this));
      }
      return;
    }
    this.act(world, dt);
    if (!this.motion.dashed) recoverStamina(this.stats, dt);
  }

  /** Held by a guard it may break free of, but only once the escort is on open floor. */
  private struggleInGrasp(world: World, guard: Agent, dt: number) {
    // Keep doorway fades and completed deliveries atomic.
    if (this.room !== this.home && guard.alpha === 1 && guard.layer === 'room' && this.room.isWalkable(guard) &&
      chance(this.getawayOdds(RESIST_CHANCE[containmentTier(this.character.containmentClass)], dt))) {
      this.breakFree(world, guard);
    }
  }

  /** Live prop edits invalidate both the path and potentially the current standing point. */
  private refreshLayout(world: World) {
    if (this.layout === this.room.props || this.escaping) return;
    this.layout = this.room.props;
    if (!this.room.isWalkable(this)) {
      const point = this.room.nearestWalkable(this);
      this.x = point.x;
      this.y = point.y;
    }
    this.plan = planIdle(this, world, CREATURE_TUNING.roamChance);
  }

  /** An idle or wandering creature may drop everything for remains to dispose of or something to eat or drink. */
  private startErrand(world: World, plan: Plan): boolean {
    if (plan.action !== 'attack' && plan.action !== 'swallow' && plan.action !== 'provision' && !this.disposingRemains) {
      const disposal = planCreatureDisposal(this, world);
      if (disposal) {
        this.plan = disposal;
        return true;
      }
    }
    if ((plan.action === 'rest' || plan.action === 'watch' || plan.action === 'pace') && world.time >= this.nextProvisionSearch) {
      const provision = planCreatureProvision(this);
      if (provision) {
        this.plan = provision;
        return true;
      }
      this.nextProvisionSearch = world.time + PROVISION_SEARCH_SECONDS;
    }
    return false;
  }

  private act(world: World, dt: number) {
    this.motion.elapsed += dt;
    if (!this.escort) this.motion.walking = false;
    const attackDt = Math.max(0, dt - this.attackCooldown);
    this.attackCooldown = Math.max(0, this.attackCooldown - dt);
    if (this.escort) {
      this.struggleInGrasp(world, this.escort, dt);
      return;
    }
    this.refreshLayout(world);
    if (!this.insideProp && this.plan.action !== 'flee') this.noticeDoors(world);
    this.noticeAgents(world, attackDt);
    const plan = this.plan;
    if (!this.startErrand(world, plan)) this.runPlan(world, plan, dt);
  }

  private runPlan(world: World, plan: Plan, dt: number) {
    switch (plan.action) {
      case 'attack': return this.pursueAttack(world, plan, dt);
      case 'swallow': return this.pursueSwallow(world, plan, dt);
      case 'provision': return this.useProvision(world, plan, dt);
      case 'dispose': return this.disposeRemains(world, plan, dt);
      case 'rest':
      case 'watch':
        plan.remaining -= dt;
        if (plan.remaining <= 0) this.plan = planIdle(this, world, CREATURE_TUNING.roamChance);
        return;
      case 'pace':
      case 'flee':
        if (!this.motion.followPath(this, world, plan.path, dt, plan.action === 'flee') || !plan.path.length) {
          this.plan = watchFor(range(1, 4));
        }
        return;
      case 'enter': return this.enterRoom(plan.door, dt);
      case 'escape':
      case 'disposalDoor': return this.leaveRoom(world, plan, dt);
    }
  }

  private useProvision(world: World, plan: Extract<Plan, { action: 'provision' }>, dt: number) {
    const { prop, point } = plan;
    if (plan.path.length) {
      if (!this.motion.followPath(this, world, plan.path, dt)) this.plan = watchFor(ERRAND_PAUSE_SECONDS);
      return;
    }
    if (distance(this, point) <= PROVISION_REACH) {
      this.facing = prop.interactionFacing;
      prop.setUser(this, true);
      plan.remaining -= dt;
      if (plan.remaining > 0) return;
      const serving = prop.takeCreatureServing();
      if (serving) {
        replenishNeed(this, serving.need, this.stats[serving.need].max * serving.fraction);
        changeSatisfaction(this, serving.satisfaction);
        if (prop.empty) world.log(`The ${prop.type.replaceAll('_', ' ')} in the ${this.room.name} needs a refill.`, 'warn');
      }
    }
    this.plan = watchFor(ERRAND_PAUSE_SECONDS);
  }

  private enterRoom(door: Door, dt: number) {
    const total = Math.max(1, distance(door.outside, door.inside));
    const reached = this.motion.stepToward(this, door.inside, this.motion.dashSpeed(this, dt), dt);
    this.alpha = Math.min(1, 1 - distance(door.inside, this) / total);
    if (reached) {
      this.alpha = 1;
      this.layout = this.room.props;
      this.plan = watchFor(range(1, 3));
    }
  }

  private leaveRoom(world: World, plan: Extract<Plan, { action: 'escape' | 'disposalDoor' }>, dt: number) {
    const { door } = plan;
    if (!plan.crossing && !plan.path.length) {
      if (!this.canSqueezeThrough(world, door)) {
        this.motion.face(this, door.outside.x - this.x, door.outside.y - this.y);
        plan.waited += dt;
        if (plan.waited >= CREATURE_TUNING.doorWaitSeconds) {
          this.plan = watchFor(range(2, 5));
          if (plan.action === 'escape' && this.contained) {
            world.log(`${this.character.name}'s cell door in ${this.room.name} closed just in time.`, 'ok');
          }
        }
        return;
      }
      plan.crossing = true;
    }
    if (!plan.crossing) {
      if (!this.motion.followPath(this, world, plan.path, dt, plan.action === 'escape')) this.plan = watchFor(range(1, 4));
      return;
    }
    const speed = plan.action === 'disposalDoor' ? CREATURE_TUNING.paceSpeed : this.motion.dashSpeed(this, dt);
    const total = Math.max(1, distance(door.outside, door.inside));
    const reached = this.motion.stepToward(this, door.outside, speed, dt);
    this.alpha = Math.max(0, distance(door.outside, this) / total);
    if (reached) this.cross(world, door);
  }
}
