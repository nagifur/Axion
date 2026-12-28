import type { Agent, Task } from './agent.ts';
import { generateNpc } from './npc.ts';
import { scheduleAt, scheduleFor, type ScheduleBlock } from './schedule.ts';
import { range } from '../random.ts';
import type { Point, Room } from '../rooms/room.ts';
import { distance } from '../rooms/navMap.ts';
import { stepTowardRoom } from '../facility/routing.ts';
import { exitThroughDoor, leaveFacility, rideElevatorOut } from '../facility/transport.ts';
import { staffedFacing, staffedPosition, reserveStaffedPosition, releaseStaffedPosition } from '../props/staffedInteractions.ts';
import type { Prop } from '../props/prop.ts';
import { wait, walkTo } from './tasks.ts';
import type { World } from '../world.ts';

export const RECEPTION_TUNING = {
  replacementDelay: 8,
  unavailableRetry: 4,
  autoPowerRestoreSeconds: 120,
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
}

interface Customer {
  desk?: Desk;
  joinedAt: number;
  logged: boolean;
  remaining?: number;
}

const isLive = (agent: Agent) => !agent.removed && !agent.dead && !agent.swallowed && !agent.leaving;

function onFoot(agent: Agent) {
  return isLive(agent) && !agent.held && !agent.incapacitated;
}

function routeTask(step: Exclude<ReturnType<typeof stepTowardRoom>, undefined>, activity: string): Task {
  return 'inside' in step ? exitThroughDoor(step, 1, activity) : { ...rideElevatorOut(step), activity };
}

/** Owns reception staffing, FIFO queues and the check-in lifecycle for each staffed prop. */
export class ReceptionSystem {
  private readonly world: World;
  private readonly desks = new Map<Prop, Desk>();
  private readonly customers = new Map<Agent, Customer>();
  private nextBadge = 10000;
  private initialized = false;

  constructor(world: World) {
    this.world = world;
  }

  initialize() {
    this.initialized = true;
    this.syncDesks();
    for (const desk of this.desks.values()) this.ensureStaff(desk, true);
  }

  /** Mark only ordinary arrivals; low-level spawn remains an already-checked-in setup helper. */
  requireCheckIn(agent: Agent) {
    if (!this.initialized) this.initialize();
    agent.receptionCheckIn = 'pending';
    const member = this.customers.get(agent) ?? { joinedAt: this.world.time, logged: false };
    this.customers.set(agent, member);
    this.assignDesk(agent, member);
    if (!member.logged) {
      member.logged = true;
      this.world.log(`${agent.character.name} joined the reception queue.`, 'muted');
    }
  }

  departed(agent: Agent) {
    const member = this.customers.get(agent);
    if (member) this.releaseCustomer(agent, member);
    agent.receptionCheckIn = undefined;
  }

  /** Per-frame lifecycle update. Runs before agents so staffing and queues stay coherent. */
  update(dt: number) {
    this.syncDesks();
    if (!this.initialized) return;
    for (const [agent, member] of this.customers) {
      if (!isLive(agent)) {
        this.releaseCustomer(agent, member);
        continue;
      }
      if (!member.desk || !this.desks.has(member.desk.prop)) this.assignDesk(agent, member);
    }
    for (const desk of this.desks.values()) {
      this.ensureStaff(desk, false);
      this.updateDesk(desk, dt);
    }
  }

  needsMaintenanceRecovery() {
    return [...this.desks.values()].some(({ prop }) => prop.broken || !prop.powered);
  }

  private syncDesks() {
    const found = new Map<Prop, Desk>();
    for (const room of this.world.rooms) for (const prop of room.props) {
      if (!prop.kind.receptionDesk || !prop.kind.staffedUse) continue;
      const existing = this.desks.get(prop);
      found.set(prop, existing?.room === room ? existing : { prop, room, remaining: 0 });
    }
    for (const [prop, desk] of this.desks) if (!found.has(prop)) {
      this.resetProcessing(desk);
      if (desk.staff) this.releaseStaff(desk, desk.staff, false);
      for (const [agent, member] of this.customers) if (member.desk === desk) {
        releaseStaffedPosition(prop, 'customer', agent);
        prop.setUser(agent, false);
        member.desk = undefined;
      }
      this.world.log(`Reception desk in the ${desk.room.name} is no longer available.`, 'warn');
    }
    this.desks.clear();
    for (const [prop, desk] of found) this.desks.set(prop, desk);
  }

  private assignDesk(agent: Agent, member: Customer) {
    const candidates = [...this.desks.values()].filter((desk) => desk.room.props.includes(desk.prop));
    candidates.sort((a, b) =>
      Number(this.staffAvailable(b) && b.prop.operating) - Number(this.staffAvailable(a) && a.prop.operating) ||
      this.queueFor(a).length - this.queueFor(b).length);
    member.desk = candidates[0];
    if (member.desk) this.queueFor(member.desk).push(agent);
  }

  private queueFor(desk: Desk): Agent[] {
    return [...this.customers.entries()]
      .filter(([, member]) => member.desk === desk)
      .map(([agent, member]) => ({ agent, joinedAt: member.joinedAt }))
      .sort((a, b) => a.joinedAt - b.joinedAt)
      .map(({ agent }) => agent);
  }

  private ensureStaff(desk: Desk, initial: boolean) {
    const existing = desk.staff;
    if (existing && (!isLive(existing) || scheduleFor(existing.character, this.world.now()) !== 'work')) {
      const shiftEnded = isLive(existing) && scheduleFor(existing.character, this.world.now()) !== 'work';
      this.releaseStaff(desk, existing, shiftEnded);
    }
    if (desk.staff) return;
    if (desk.replaceAt === undefined) desk.replaceAt = this.world.time + (initial ? 0 : RECEPTION_TUNING.replacementDelay);
    if (this.world.time < desk.replaceAt) return;
    const point = staffedPosition(desk.prop, desk.room, 'operator');
    if (!point) {
      desk.replaceAt = this.world.time + RECEPTION_TUNING.unavailableRetry;
      return;
    }
    const character = generateNpc(this.nextBadge++, {
      position: 'Receptionist',
      accessLevel: String(Math.max(desk.room.level, 1)),
      schedule: receptionistSchedule(this.world.now()),
    });
    const receptionist = initial ? this.world.spawn(character, desk.room, point) : this.world.arrive(character, undefined, false);
    if (!receptionist) {
      desk.replaceAt = this.world.time + RECEPTION_TUNING.unavailableRetry;
      return;
    }
    if (!initial) {
      receptionist.receptionCheckIn = 'checked-in';
      receptionist.activity = 'Arriving at reception';
    } else receptionist.activity = 'Working at reception';
    receptionist.receptionist = { prop: desk.prop, room: desk.room, active: false };
    reserveStaffedPosition(desk.prop, desk.room, 'operator', receptionist);
    desk.staff = receptionist;
    desk.replaceAt = undefined;
    this.world.log(initial ? `${character.name} took up the reception post in ${desk.room.name}.`
      : `${character.name} was assigned to replace the receptionist in ${desk.room.name}.`, 'muted');
  }

  private releaseStaff(desk: Desk, agent: Agent, leave: boolean) {
    this.resetProcessing(desk);
    if (desk.staff === agent) desk.staff = undefined;
    releaseStaffedPosition(desk.prop, 'operator', agent);
    if (agent.receptionist?.prop === desk.prop) agent.receptionist = undefined;
    if (leave && isLive(agent)) agent.setPlan(this.world, leaveFacility(agent, this.world));
    desk.replaceAt = this.world.time + RECEPTION_TUNING.replacementDelay;
    desk.remaining = 0;
    if (desk.active) desk.active = undefined;
    desk.prop.setUser(agent, false);
  }

  private staffAvailable(desk: Desk): boolean {
    const agent = desk.staff;
    const duty = agent?.receptionist;
    const point = staffedPosition(desk.prop, desk.room, 'operator');
    return !!agent && !!duty?.active && onFoot(agent) && !agent.statuses.blocksActions &&
      agent.room === desk.room && !!point && distance(agent, point) <= 2 &&
      desk.room.props.includes(desk.prop) && desk.prop.operating &&
      scheduleFor(agent.character, this.world.now()) === 'work';
  }

  private updateDesk(desk: Desk, dt: number) {
    if (desk.prop.powered && desk.prop.switchable && !desk.prop.on && !desk.prop.broken) {
      desk.offlineSince ??= this.world.time;
      if (this.world.time - desk.offlineSince >= RECEPTION_TUNING.autoPowerRestoreSeconds) {
        desk.prop.setOn(true);
        desk.offlineSince = undefined;
        this.world.log('Reception terminal power was restored automatically.', 'warn');
      }
    } else desk.offlineSince = undefined;
    const powered = desk.prop.operating && desk.room.props.includes(desk.prop);
    const available = powered && this.staffAvailable(desk);
    const state = !powered ? 'offline' : available ? 'available' : 'unstaffed';
    if (desk.serviceState !== state) {
      if (state === 'available' && desk.hasBeenAvailable && desk.serviceState) this.world.log('Reception services have resumed.', 'ok');
      else if (state === 'offline') this.world.log('Reception terminal is offline.', 'warn');
      else if (state === 'unstaffed' && desk.serviceState === 'available') this.world.log('Reception is currently unstaffed.', 'warn');
      desk.serviceState = state;
    }
    if (available) desk.hasBeenAvailable = true;
    const queue = this.queueFor(desk);
    const customer = queue[0];
    if (!available || !customer || !onFoot(customer)) {
      this.resetProcessing(desk);
      if (desk.staff?.receptionist?.active) {
        desk.staff.activity = powered ? 'Working at reception' : 'Waiting for terminal repairs';
      }
      return;
    }
    const customerPoint = staffedPosition(desk.prop, desk.room, 'customer');
    if (!customerPoint || customer.room !== desk.room || distance(customer, customerPoint) > 3) {
      this.resetProcessing(desk);
      if (desk.staff) desk.staff.activity = 'Working at reception';
      return;
    }
    const member = this.customers.get(customer)!;
    if (desk.active !== customer) {
      this.resetProcessing(desk);
      desk.active = customer;
      desk.remaining = range(desk.prop.kind.staffedUse!.seconds.min, desk.prop.kind.staffedUse!.seconds.max);
    }
    customer.activity = `Checking in at reception`;
    if (desk.staff) desk.staff.activity = `Checking in ${customer.character.name}`;
    customer.facing = staffedFacing(desk.prop, 'customer') ?? 'back';
    desk.staff && (desk.staff.facing = staffedFacing(desk.prop, 'operator') ?? 'front');
    desk.prop.setUser(customer, true);
    if (desk.staff) desk.prop.setUser(desk.staff, true);
    desk.remaining -= dt;
    member.remaining = desk.remaining;
    if (desk.remaining <= 0) {
      customer.receptionCheckIn = 'checked-in';
      this.world.log(`${desk.staff?.character.name ?? 'Receptionist'} checked in ${customer.character.name}.`, 'ok');
      customer.say('♥', 1.5);
      this.releaseCustomer(customer, member);
      this.resetProcessing(desk);
    }
  }

  private resetProcessing(desk: Desk) {
    if (desk.active) desk.prop.setUser(desk.active, false);
    if (desk.staff) desk.prop.setUser(desk.staff, false);
    desk.active = undefined;
    desk.remaining = 0;
  }

  private releaseCustomer(agent: Agent, member: Customer) {
    if (member.desk) releaseStaffedPosition(member.desk.prop, 'customer', agent);
    member.desk && member.desk.prop.setUser(agent, false);
    this.customers.delete(agent);
  }

  /** The protected idle plan for receptionists: walk back to the operator position and hold station. */
  planReceptionist(agent: Agent): Task[] {
    const duty = agent.receptionist;
    const desk = duty && this.desks.get(duty.prop);
    if (!duty || !desk || desk.staff !== agent) return [wait(1, 'Waiting for a reception assignment')];
    if (agent.room !== desk.room) {
      const step = stepTowardRoom(this.world, agent, desk.room, staffedPosition(desk.prop, desk.room, 'operator') ?? desk.prop);
      return step ? [routeTask(step, 'Returning to reception')] : [wait(2, 'Waiting for a route to reception')];
    }
    const point = staffedPosition(desk.prop, desk.room, 'operator');
    if (!point) return [wait(2, 'Waiting for a reception station')];
    return [this.stationTask(agent, desk, point)];
  }

  private stationTask(agent: Agent, desk: Desk, point: Point): Task {
    let walking: Task | undefined;
    const worldRef = this.world;
    return {
      activity: 'Working at reception',
      interruptible: true,
      start(actor) {
        if (distance(actor, point) > 2) {
          walking = walkTo(point, 'Returning to reception');
          walking.start?.(actor, worldRef);
        }
      },
      update(actor, world, dt) {
        const current = staffedPosition(desk.prop, desk.room, 'operator');
        if (!current || !desk.room.props.includes(desk.prop) || desk.staff !== actor) {
          actor.receptionist && (actor.receptionist.active = false);
          return true;
        }
        if (walking && !walking.update(actor, world, dt)) {
          actor.receptionist && (actor.receptionist.active = false);
          return false;
        }
        if (distance(actor, current) > 2) {
          walking = walkTo(current, 'Returning to reception');
          walking.start?.(actor, world);
          return false;
        }
        actor.moving = false;
        actor.facing = staffedFacing(desk.prop, 'operator') ?? 'front';
        if (actor.receptionist) actor.receptionist.active = scheduleFor(actor.character, world.now()) === 'work';
        actor.activity = desk.prop.operating ? (desk.active ? `Checking in ${desk.active.character.name}` : 'Working at reception')
          : 'Waiting for terminal repairs';
        return false;
      },
      end(actor) {
        if (actor.receptionist) actor.receptionist.active = false;
        walking?.end?.(actor, worldRef);
      },
      cancel(actor) {
        if (actor.receptionist) actor.receptionist.active = false;
      },
      reservationValid(actor) {
        return actor.receptionist?.prop === desk.prop && desk.room.props.includes(desk.prop);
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
    if (!member.desk || !this.desks.has(member.desk.prop)) {
      return [wait(2, 'Waiting for reception')];
    }
    const desk = member.desk;
    if (agent.room !== desk.room) {
      const point = staffedPosition(desk.prop, desk.room, 'customer');
      const step = point && stepTowardRoom(this.world, agent, desk.room, point);
      return step ? [routeTask(step, 'Heading to reception')] : [wait(2, 'Waiting for a route to reception')];
    }
    const queue = this.queueFor(desk);
    const index = queue.indexOf(agent);
    if (index < 0) return [wait(1, 'Waiting for reception')];
    let point: Point | undefined;
    let role: 'customer' | undefined;
    if (index === 0) {
      point = reserveStaffedPosition(desk.prop, desk.room, 'customer', agent);
      role = 'customer';
    } else point = this.queuePoint(desk, index);
    if (!point) return [wait(1, 'Waiting in the reception queue')];
    const activity = index === 0 ? 'Heading to reception' : 'Waiting in the reception queue';
    let walking: Task | undefined;
    let arrived = distance(agent, point) <= 2;
    let customerReserved = role === 'customer';
    const system = this;
    const release = () => {
      if (customerReserved) releaseStaffedPosition(desk.prop, 'customer', agent);
      walking?.end?.(agent, this.world);
    };
    return [{
      activity,
      interruptible: true,
      start(actor, world) {
        if (!arrived) {
          walking = walkTo(point!, activity);
          walking.start?.(actor, world);
        }
      },
      update(actor, world, dt) {
        if (actor.receptionCheckIn !== 'pending' || !isLive(actor) || system.customers.get(agent)?.desk !== desk) return true;
        const currentQueue = system.queueFor(desk);
        const currentIndex = currentQueue.indexOf(agent);
        const target = currentIndex === 0
          ? system.reserveCustomer(desk, agent)
          : system.queuePoint(desk, currentIndex);
        customerReserved = currentIndex === 0;
        if (!target) return false;
        if (distance(point!, target) > 2) return true;
        if (!arrived && walking) {
          if (!walking.update(actor, world, dt)) return false;
          arrived = true;
        }
        if (distance(actor, target) > 2) return true;
        actor.facing = currentIndex === 0 ? staffedFacing(desk.prop, 'customer') ?? 'back' : actor.facing;
        actor.activity = desk.active === actor ? 'Checking in at reception' : 'Waiting in the reception queue';
        return false;
      },
      end: release,
      cancel: release,
      reservationValid(actor) {
        return actor.receptionCheckIn === 'pending' && isLive(actor) && system.customers.get(actor)?.desk === desk;
      },
    }];
  }

  private reserveCustomer(desk: Desk, agent: Agent) {
    return reserveStaffedPosition(desk.prop, desk.room, 'customer', agent);
  }

  private queuePoint(desk: Desk, index: number): Point | undefined {
    const customer = staffedPosition(desk.prop, desk.room, 'customer');
    if (!customer) return undefined;
    const offsets = desk.prop.kind.staffedUse?.queueOffsets ?? [];
    const queue = this.queueFor(desk);
    const used = new Set<string>();
    for (const agent of queue.slice(0, index)) {
      if (agent.room === desk.room) used.add(`${Math.round(agent.x)},${Math.round(agent.y)}`);
    }
    const candidates: Point[] = [];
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
        !used.has(`${Math.round(candidate.x)},${Math.round(candidate.y)}`) &&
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
      return member?.desk ? 'Awaiting reception check-in' : 'Waiting for reception availability';
    }
    if (agent.receptionCheckIn === 'checked-in') return 'Checked in';
    return undefined;
  }
}

