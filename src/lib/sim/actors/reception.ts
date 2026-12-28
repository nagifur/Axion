import type { Agent, Task } from './agent.ts';
import { generateNpc } from './npc.ts';
import { scheduleAt, scheduleFor, type ScheduleBlock } from './schedule.ts';
import { range } from '../random.ts';
import type { Point, Room } from '../rooms/room.ts';
import { distance } from '../rooms/navMap.ts';
import { stepTowardRoom } from '../facility/routing.ts';
import { exitThroughDoor, leaveFacility, rideElevatorOut } from '../facility/transport.ts';
import { staffedFacing, staffedPosition, staffedReservation, reserveStaffedPosition, releaseStaffedPosition } from '../props/staffedInteractions.ts';
import type { Prop } from '../props/prop.ts';
import { wait, walkTo } from './tasks.ts';
import type { CameraActor, World } from '../world.ts';

export const RECEPTION_TUNING = {
  replacementDelay: 8,
  unavailableRetry: 4,
  autoPowerRestoreSeconds: 120,
  headWaitSeconds: 25,
  headRetrySeconds: 12,
  queueSpacing: 36,
  dayShift: { start: '06:00', end: '18:00' },
  nightShift: { start: '18:00', end: '06:00' },
};

function receptionistSchedule(date: Date): readonly ScheduleBlock[] {
  const dayShift: readonly ScheduleBlock[] = [{ ...RECEPTION_TUNING.dayShift, period: 'work' }];
  const nightShift: readonly ScheduleBlock[] = [{ ...RECEPTION_TUNING.nightShift, period: 'work' }];
  return scheduleAt(dayShift, date) === 'work' ? dayShift : nightShift;
}

interface Desk {
  prop: Prop;
  room: Room;
  staff?: Agent;
  replaceAt?: number;
  serviceState?: 'available' | 'offline' | 'unstaffed';
  hasBeenAvailable?: boolean;
  active?: Agent;
  remaining: number;
  offlineSince?: number;
  queue: Agent[];
  head?: Agent;
  headSince: number;
  points: Point[];
  operatorPoint?: Point;
  customerPoint?: Point;
}

interface Customer {
  desk?: Desk;
  index?: number;
  retryAt?: number;
}

const isLive = (agent: Agent) => !agent.removed && !agent.dead && !agent.swallowed && !agent.leaving;

function onFoot(agent: Agent) {
  return isLive(agent) && agent.exposed && !agent.transporting && !agent.statuses.blocksActions &&
    !agent.staffEscort && !agent.conversation && !agent.sitting;
}

const queueWait = (activity: string): Task => ({ ...wait(1, activity), reception: 'customer' });

function routeTask(step: Exclude<ReturnType<typeof stepTowardRoom>, undefined>, activity: string): Task {
  return 'inside' in step ? exitThroughDoor(step, 1, activity) : { ...rideElevatorOut(step), activity };
}

/** Owns reception staffing, FIFO queues and the check-in lifecycle for each staffed prop. */
export class ReceptionSystem {
  private readonly world: World;
  private readonly desks = new Map<Prop, Desk>();
  private readonly desksByRoom = new Map<Room, Set<Prop>>();
  private readonly customers = new Map<Agent, Customer>();
  private nextBadge = 10000;
  private initialized = false;

  constructor(world: World) {
    this.world = world;
  }

  initialize() {
    if (this.initialized) return;
    this.initialized = true;
    for (const room of this.world.rooms) {
      this.syncRoomDesks(room);
      room.onPropsChanged(() => this.syncRoomDesks(room));
    }
    for (const desk of this.desks.values()) this.ensureStaff(desk, true);
  }

  /** Mark only ordinary arrivals; low-level spawn remains an already-checked-in setup helper. */
  requireCheckIn(agent: Agent) {
    if (!this.initialized) this.initialize();
    agent.receptionCheckIn = 'pending';
    if (this.customers.has(agent)) return;
    this.customers.set(agent, {});
    this.world.log(`${agent.character.name} joined the reception queue.`, 'muted');
  }

  departed(agent: Agent) {
    const member = this.customers.get(agent);
    if (member) this.releaseCustomer(agent, member);
    const desk = agent.receptionist && this.desks.get(agent.receptionist.prop);
    if (desk?.staff === agent) this.releaseStaff(desk, agent);
    agent.receptionCheckIn = undefined;
  }

  /** Per-frame lifecycle update. Runs before agents so staffing and queues stay coherent. */
  update() {
    for (const desk of this.desks.values()) {
      this.ensureStaff(desk, false);
      this.updateDesk(desk);
      if (desk.active && (desk.serviceState !== 'available' || !this.customerAtCounter(desk, desk.active))) {
        this.resetProcessing(desk);
      }
      desk.queue.length = 0;
    }
    // Map insertion order is arrival order, including customers temporarily out of line.
    for (const [agent, member] of this.customers) {
      if (!isLive(agent)) {
        this.releaseCustomer(agent, member);
        continue;
      }
      member.index = undefined;
      if (!onFoot(agent) || !agent.canJoinReceptionQueue) continue;
      if (!this.reachableHere(agent, member.desk) || member.desk?.serviceState !== 'available') {
        member.desk = this.findDesk(agent, true) ?? member.desk;
      }
      if (this.reachableHere(agent, member.desk) && (member.retryAt ?? 0) <= this.world.time) {
        member.index = member.desk.queue.length;
        member.desk.queue.push(agent);
      }
    }
    for (const desk of this.desks.values()) {
      const active = desk.active && this.customers.get(desk.active);
      if (active?.desk === desk && active.index !== undefined && active.index > 0) {
        const [customer] = desk.queue.splice(active.index, 1);
        desk.queue.unshift(customer);
        desk.queue.forEach((agent, index) => { this.customers.get(agent)!.index = index; });
      }
      this.updateHead(desk);
    }
  }

  process(dt: number, blockedSeconds: ReadonlyMap<CameraActor, number>) {
    for (const desk of this.desks.values()) this.processDesk(desk, dt, blockedSeconds);
  }

  needsPowerFrom(room: Room, prop: Prop) {
    return [...this.desks.values()].some((desk) => desk.room.power !== 'normal' &&
      this.world.level(room.level)?.power.suppliesRoom(prop, desk.room));
  }

  needsMaintenanceRecovery() {
    for (const { prop, room } of this.desks.values()) if (prop.broken || room.power !== 'normal') return true;
    return false;
  }

  needsTerminalRepair() {
    for (const { prop } of this.desks.values()) if (prop.broken) return true;
    return false;
  }

  private syncRoomDesks(room: Room) {
    const found = new Set(room.props.filter((prop) => prop.kind.receptionDesk && prop.kind.staffedUse));
    const previous = this.desksByRoom.get(room) ?? [];
    for (const prop of previous) if (!found.has(prop)) {
      const desk = this.desks.get(prop)!;
      if (desk.staff) this.releaseStaff(desk, desk.staff);
      for (const [agent, member] of this.customers) if (member.desk === desk) {
        releaseStaffedPosition(prop, 'customer', agent);
        member.desk = undefined;
      }
      this.desks.delete(prop);
    }
    for (const prop of found) {
      const desk: Desk = this.desks.get(prop) ?? { prop, room, remaining: 0, queue: [], points: [], headSince: this.world.time };
      desk.points.length = 0;
      desk.operatorPoint = staffedPosition(prop, room, 'operator');
      desk.customerPoint = staffedPosition(prop, room, 'customer');
      this.desks.set(prop, desk);
    }
    if (found.size) this.desksByRoom.set(room, found);
    else this.desksByRoom.delete(room);
    // Reuse eligible operators immediately for replacement props, before an idle operator plans an exit.
    for (const prop of found) {
      const desk = this.desks.get(prop)!;
      if (!desk.staff) this.reuseStaff(desk);
    }
  }

  private reachableHere(agent: Agent, desk?: Desk): desk is Desk {
    if (!desk || agent.room !== desk.room) return false;
    const point = desk.customerPoint;
    return !!point && desk.room.canReach(agent, point, agent.ghost);
  }

  private findDesk(agent: Agent, localOnly: boolean): Desk | undefined {
    let best: Desk | undefined;
    for (const desk of this.desks.values()) {
      if (best) {
        const service = Number(desk.serviceState === 'available') - Number(best.serviceState === 'available');
        if (service < 0 || (service === 0 && best.queue.length <= desk.queue.length)) continue;
      }
      if (!this.reachableHere(agent, desk) && (localOnly || !this.stepToDesk(agent, desk, 'customer'))) continue;
      best = desk;
    }
    return best;
  }

  private stepToDesk(agent: Agent, desk: Desk, role: 'operator' | 'customer') {
    const point = role === 'operator' ? desk.operatorPoint : desk.customerPoint;
    return point && stepTowardRoom(this.world, agent, desk.room, point);
  }

  private updateHead(desk: Desk) {
    const previous = desk.head;
    desk.head = desk.queue[0];
    if (desk.head !== previous || desk.serviceState !== 'available' || desk.active) {
      desk.headSince = this.world.time;
    } else if (desk.head && this.world.time - desk.headSince >= RECEPTION_TUNING.headWaitSeconds) {
      const member = this.customers.get(desk.head)!;
      member.retryAt = this.world.time + RECEPTION_TUNING.headRetrySeconds;
      member.index = undefined;
      desk.queue.shift();
      desk.queue.forEach((agent, index) => { this.customers.get(agent)!.index = index; });
      desk.head = desk.queue[0];
      desk.headSince = this.world.time;
    }
    if (previous && previous !== desk.head) releaseStaffedPosition(desk.prop, 'customer', previous);
  }

  private ensureStaff(desk: Desk, initial: boolean) {
    const existing = desk.staff;
    if (existing && (existing.receptionist?.prop !== desk.prop || !isLive(existing) ||
      scheduleFor(existing.character, this.world.now()) !== 'work')) {
      this.releaseStaff(desk, existing);
    }
    if (desk.staff || this.reuseStaff(desk)) return;
    if (desk.replaceAt === undefined) desk.replaceAt = this.world.time + (initial ? 0 : RECEPTION_TUNING.replacementDelay);
    if (this.world.time < desk.replaceAt) return;
    const point = desk.operatorPoint;
    if (!point) {
      desk.replaceAt = this.world.time + RECEPTION_TUNING.unavailableRetry;
      return;
    }
    const character = generateNpc(this.nextBadge++, {
      position: 'Receptionist',
      accessLevel: String(Math.max(desk.room.level, 1)),
      schedule: receptionistSchedule(this.world.now()),
    }, 'reception');
    const receptionist = initial ? this.world.spawn(character, desk.room, point) : this.world.arrive(character, undefined, false);
    if (!receptionist) {
      desk.replaceAt = this.world.time + RECEPTION_TUNING.unavailableRetry;
      return;
    }
    if (!initial) {
      receptionist.receptionCheckIn = 'checked-in';
      receptionist.activity = 'Arriving at reception';
    } else receptionist.activity = 'Working at reception';
    this.assignStaff(desk, receptionist);
    this.world.log(initial ? `${character.name} took up the reception post in ${desk.room.name}.`
      : `${character.name} was assigned to replace the receptionist in ${desk.room.name}.`, 'muted');
  }

  private assignStaff(desk: Desk, agent: Agent) {
    agent.receptionist = { prop: desk.prop, room: desk.room };
    reserveStaffedPosition(desk.prop, desk.room, 'operator', agent);
    desk.staff = agent;
    desk.replaceAt = undefined;
  }

  private reuseStaff(desk: Desk) {
    const point = desk.operatorPoint;
    const agent = point && this.world.agents.find((agent) =>
      agent.character.generatedStaff === 'reception' && !agent.receptionist && onFoot(agent) &&
      agent.room === desk.room && desk.room.canReach(agent, point) &&
      scheduleFor(agent.character, this.world.now()) === 'work');
    if (!agent) return false;
    agent.setPlan(this.world, []);
    this.assignStaff(desk, agent);
    return true;
  }

  private releaseStaff(desk: Desk, agent: Agent) {
    this.resetProcessing(desk);
    desk.staff = undefined;
    releaseStaffedPosition(desk.prop, 'operator', agent);
    if (agent.receptionist?.prop === desk.prop) agent.receptionist = undefined;
    desk.replaceAt = this.world.time + RECEPTION_TUNING.replacementDelay;
  }

  private staffAvailable(desk: Desk): boolean {
    const agent = desk.staff;
    const duty = agent?.receptionist;
    const point = desk.operatorPoint;
    return !!agent && duty?.prop === desk.prop && onFoot(agent) && agent.workingReception &&
      agent.room === desk.room && !!point && distance(agent, point) <= 2 &&
      desk.prop.operating &&
      scheduleFor(agent.character, this.world.now()) === 'work';
  }

  private updateDesk(desk: Desk) {
    if (desk.prop.powered && desk.prop.switchable && !desk.prop.on && !desk.prop.broken) {
      desk.offlineSince ??= this.world.time;
      if (this.world.time - desk.offlineSince >= RECEPTION_TUNING.autoPowerRestoreSeconds) {
        desk.prop.setOn(true);
        desk.offlineSince = undefined;
        this.world.log('Reception terminal power was restored automatically.', 'warn');
      }
    } else desk.offlineSince = undefined;
    const powered = desk.prop.operating;
    const available = powered && this.staffAvailable(desk);
    const state = !powered ? 'offline' : available ? 'available' : 'unstaffed';
    if (desk.serviceState !== state) {
      if (state === 'available' && desk.hasBeenAvailable && desk.serviceState) this.world.log('Reception services have resumed.', 'ok');
      else if (state === 'offline') this.world.log('Reception terminal is offline.', 'warn');
      else if (state === 'unstaffed' && desk.serviceState === 'available') this.world.log('Reception is currently unstaffed.', 'warn');
      desk.serviceState = state;
    }
    if (available) desk.hasBeenAvailable = true;
  }

  private processDesk(desk: Desk, dt: number, blockedSeconds: ReadonlyMap<CameraActor, number>) {
    const { head: customer, staff } = desk;
    if (!staff || !this.staffAvailable(desk) || !customer || !this.customerAtCounter(desk, customer)) {
      this.resetProcessing(desk);
      return;
    }
    const member = this.customers.get(customer)!;
    if (desk.active !== customer || (blockedSeconds.get(customer) ?? 0) > 0 || (blockedSeconds.get(staff) ?? 0) > 0) {
      this.resetProcessing(desk);
      desk.active = customer;
      desk.remaining = range(desk.prop.kind.staffedUse!.seconds.min, desk.prop.kind.staffedUse!.seconds.max);
    } else desk.remaining -= dt;
    customer.activity = `Checking in at reception`;
    staff.activity = `Checking in ${customer.character.name}`;
    customer.facing = staffedFacing(desk.prop, 'customer') ?? 'back';
    staff.facing = staffedFacing(desk.prop, 'operator') ?? 'front';
    desk.prop.setUser(customer, true);
    desk.prop.setUser(staff, true);
    if (desk.remaining <= 0) {
      customer.receptionCheckIn = 'checked-in';
      this.world.log(`${staff.character.name} checked in ${customer.character.name}.`, 'ok');
      customer.say('♥', 1.5);
      this.releaseCustomer(customer, member);
    }
  }

  private customerAtCounter(desk: Desk, customer: Agent) {
    return onFoot(customer) && customer.queuingAtReception && customer.room === desk.room &&
      !!desk.customerPoint && distance(customer, desk.customerPoint) <= 2 &&
      staffedReservation(desk.prop, 'customer') === customer;
  }

  private resetProcessing(desk: Desk) {
    if (!desk.active) return;
    desk.prop.setUser(desk.active, false);
    if (desk.staff) desk.prop.setUser(desk.staff, false);
    desk.active = undefined;
    desk.remaining = 0;
  }

  private releaseCustomer(agent: Agent, member: Customer) {
    if (member.desk) {
      releaseStaffedPosition(member.desk.prop, 'customer', agent);
      if (member.desk.active === agent) this.resetProcessing(member.desk);
    }
    this.customers.delete(agent);
  }

  /** The protected idle plan for receptionists: walk back to the operator position and hold station. */
  planReceptionist(agent: Agent): Task[] {
    const duty = agent.receptionist;
    const desk = duty && this.desks.get(duty.prop);
    if (!duty || !desk || desk.staff !== agent) return leaveFacility(agent, this.world);
    if (agent.room !== desk.room) {
      const step = this.stepToDesk(agent, desk, 'operator');
      return step ? [routeTask(step, 'Returning to reception')] : [wait(2, 'Waiting for a route to reception')];
    }
    const point = desk.operatorPoint;
    if (!point) return [wait(2, 'Waiting for a reception station')];
    if (!desk.room.canReach(agent, point)) return [wait(2, 'Waiting for a route to reception')];
    return [this.stationTask(desk, point)];
  }

  private stationTask(desk: Desk, point: Point): Task {
    let walking: Task | undefined;
    const worldRef = this.world;
    return {
      activity: 'Working at reception',
      interruptible: true,
      exertion: 'working',
      reception: 'operator',
      start(actor) {
        if (distance(actor, point) > 2) {
          walking = walkTo(point, 'Returning to reception');
          walking.start?.(actor, worldRef);
        }
      },
      update(actor, world, dt) {
        const current = desk.operatorPoint;
        if (!current || actor.room !== desk.room || desk.staff !== actor) return true;
        if (walking) {
          if (!walking.update(actor, world, dt)) return false;
          walking.end?.(actor, world);
          walking = undefined;
        }
        if (distance(actor, current) > 2) {
          if (!desk.room.canReach(actor, current)) return true;
          walking = walkTo(current, 'Returning to reception');
          walking.start?.(actor, world);
          return false;
        }
        actor.moving = false;
        actor.facing = staffedFacing(desk.prop, 'operator') ?? 'front';
        actor.activity = desk.prop.operating ? (desk.active ? `Checking in ${desk.active.character.name}` : 'Working at reception')
          : 'Waiting for terminal repairs';
        return false;
      },
      end: (actor) => {
        if (desk.staff === actor) this.resetProcessing(desk);
        walking?.end?.(actor, worldRef);
      },
      reservationValid(actor) {
        return actor.receptionist?.prop === desk.prop && desk.staff === actor;
      },
    };
  }

  /** Queue plan for an arriving employee. It cannot choose ordinary activities until checked in. */
  planCustomer(agent: Agent): Task[] {
    let member = this.customers.get(agent);
    if (!member) {
      this.requireCheckIn(agent);
      member = this.customers.get(agent)!;
    }
    const reachableHere = this.reachableHere(agent, member.desk);
    if (!reachableHere || member.desk?.serviceState !== 'available') {
      const next = this.findDesk(agent, false);
      if (next !== member.desk && (!reachableHere || next?.serviceState === 'available')) {
        member.desk = next;
        member.index = undefined;
      }
    }
    const desk = member.desk;
    if (!desk) return [queueWait('Waiting for a route to reception')];
    if (!this.reachableHere(agent, desk)) {
      const step = this.stepToDesk(agent, desk, 'customer');
      return [step ? routeTask(step, 'Heading to reception') : queueWait('Waiting for a route to reception')];
    }
    const index = member.index;
    if (index === undefined) return [queueWait('Waiting for reception')];
    const point = index === 0 ? reserveStaffedPosition(desk.prop, desk.room, 'customer', agent) : this.queuePoint(desk, index);
    if (!point) return [queueWait('Waiting in the reception queue')];
    const activity = index === 0 ? 'Heading to reception' : 'Waiting in the reception queue';
    const reconsiderAt = this.world.time + RECEPTION_TUNING.unavailableRetry;
    const walking = distance(agent, point) > 2 ? walkTo(point, activity) : undefined;
    let arrived = !walking;
    const valid = () => agent.receptionCheckIn === 'pending' && member.desk === desk &&
      agent.room === desk.room && member.index === index;
    return [{
      activity,
      interruptible: true,
      reception: 'customer',
      start(actor, world) {
        walking?.start?.(actor, world);
      },
      update: (actor, world, dt) => {
        if (desk.serviceState !== 'available' && world.time >= reconsiderAt) return true;
        const target = index === 0 ? desk.customerPoint : this.queuePoint(desk, index);
        if (!target || distance(point, target) > 2) return true;
        if (!arrived && walking) {
          if (!walking.update(actor, world, dt)) return false;
          arrived = true;
        }
        if (distance(actor, target) > 2) return true;
        if (index === 0) actor.facing = staffedFacing(desk.prop, 'customer') ?? 'back';
        actor.activity = desk.active === actor ? 'Checking in at reception' : 'Waiting in the reception queue';
        return false;
      },
      end: (actor, world) => {
        if (index === 0) releaseStaffedPosition(desk.prop, 'customer', actor);
        if (desk.active === actor) this.resetProcessing(desk);
        walking?.end?.(actor, world);
      },
      reservationValid: valid,
    }];
  }

  private queuePoint(desk: Desk, index: number): Point | undefined {
    const customer = desk.customerPoint;
    if (!customer) return undefined;
    const offsets = desk.prop.kind.staffedUse?.queueOffsets ?? [];
    if (desk.points[index - 1]) return desk.points[index - 1];
    const candidates = desk.points;
    const farthestConfigured = Math.max(0, ...offsets.map(({ x }) => Math.abs(x)));
    for (let attempt = 0; attempt < Math.max(offsets.length, index * 3, 8) && candidates.length < index; attempt++) {
      const configured = offsets[attempt];
      const extension = attempt - offsets.length;
      const sign = extension % 2 ? -1 : 1;
      const desired = configured
        ? { x: customer.x + configured.x, y: customer.y + configured.y }
        : {
          x: customer.x + sign * (farthestConfigured + (Math.floor(extension / 2) + 1) * RECEPTION_TUNING.queueSpacing),
          y: customer.y,
        };
      const point = desk.room.nearbyWalkable(desired, 12, (candidate) =>
        distance(customer, candidate) >= 18 &&
        candidates.every((other) => distance(other, candidate) >= 18));
      if (point && desk.room.canReach(customer, point)) candidates.push(point);
    }
    return candidates[index - 1];
  }

  /** Exposed to the monitor for a concise, live status row. */
  checkInStatus(agent: Agent): string | undefined {
    if (agent.receptionist) return `Receptionist · ${agent.receptionist.prop.displayName}`;
    if (agent.receptionCheckIn === 'pending') {
      const member = this.customers.get(agent);
      return member?.desk || this.desksByRoom.has(agent.room) ? 'Awaiting reception check-in' : 'Waiting for reception availability';
    }
    if (agent.receptionCheckIn === 'checked-in') return 'Checked in';
    return undefined;
  }
}

