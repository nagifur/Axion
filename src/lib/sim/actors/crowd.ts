import { Agent } from './agent.ts';
import { trip } from './tasks.ts';
import { chance } from '../random.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { CameraActor, World } from '../world.ts';

/** Feet, not sprite bounds: tall sprites can overlap without their occupants touching. */
const CROWD = {
  radius: { base: 5, min: 4, max: 11 },
  squeeze: { min: 0.24, max: 0.42 },
  sidestepPace: 0.8,
  pressureStep: 2,
  impact: { minSpeed: 30, fullSpeed: 62, cooldown: 2.5, runnerChance: 0.26, otherChance: 0.18 },
};
const EPSILON = 1e-6;
const SIDESTEPS = [[0.6, 0.8], [0, 1]] as const;

interface Body {
  actor: CameraActor;
  radius: number;
}

interface Contact {
  body: Body;
  entry: number;
  radius: number;
  normal: number;
}

interface Move {
  end: Point;
  /** Spent walking budget, including the cost of moving through pressure. */
  spent: number;
  travelled: number;
}

function radius(actor: CameraActor) {
  return Math.max(CROWD.radius.min, Math.min(CROWD.radius.max, CROWD.radius.base * actor.character.scale));
}

function offset(from: Point, nx: number, ny: number, length: number): Point {
  return { x: from.x + nx * length, y: from.y + ny * length };
}

/** Swept foot circles: even a long frame has to pay for entering a crowd. */
function firstContact(room: Room, bodies: readonly Body[], from: Point, nx: number, ny: number,
  length: number, moverRadius: number): Contact | undefined {
  let first: Contact | undefined;
  for (const body of bodies) {
    const dx = body.actor.x - from.x;
    const dy = body.actor.y - from.y;
    const ahead = dx * nx + dy * ny;
    const lateral = dx * ny - dy * nx;
    const combined = moverRadius + body.radius;
    if (ahead <= EPSILON || Math.abs(lateral) >= combined || ahead - combined > length) continue;
    const chord = Math.sqrt(combined ** 2 - lateral ** 2);
    const entry = Math.max(0, ahead - chord);
    if (entry >= length || (first && entry >= first.entry)) continue;
    // Staff across a wall or on the other side of a counter aren't in this lane.
    if (!room.lineClear(offset(from, nx, ny, entry), body.actor)) continue;
    first = { body, entry, radius: combined, normal: Math.min(ahead, chord) / combined };
  }
  return first;
}

function sidestep(room: Room, bodies: readonly Body[], from: Point, target: Point, nx: number, ny: number,
  length: number, moverRadius: number): Point | undefined {
  // Both walkers prefer their own right; a wall or a second body can force the left lane instead.
  for (const side of [1, -1]) {
    for (const [forward, across] of SIDESTEPS) {
      const sx = nx * forward - ny * across * side;
      const sy = ny * forward + nx * across * side;
      // Check enough floor to commit to a lane, not just this frame's fraction of a pixel.
      const probe = Math.max(length, CROWD.pressureStep);
      if (!room.lineClear(from, offset(from, sx, sy, probe)) ||
        firstContact(room, bodies, from, sx, sy, probe, moverRadius)) continue;
      const end = offset(from, sx, sy, length);
      if (room.lineClear(end, target)) return end;
    }
  }
  return undefined;
}

/** Room-local avoidance, separate from static navigation, tasks and authored crossings. */
export class Crowd {
  private readonly rooms = new Map<Room, Body[]>();
  private readonly lastImpact = new WeakMap<CameraActor, number>();
  private readonly trips = new Map<Agent, { room: Room; other: CameraActor }>();
  private time = 0;

  beginFrame(world: World) {
    this.time = world.time;
    this.rooms.clear();
    for (const actor of [...world.agents, ...world.creatures]) {
      // Check eligibility at contact time: an actor can sit, fall or cross earlier in the frame.
      const body = { actor, radius: radius(actor) };
      const room = this.rooms.get(actor.room);
      if (room) room.push(body);
      else this.rooms.set(actor.room, [body]);
    }
  }

  /** Undefined leaves the ordinary (unobstructed or scripted) motion untouched. */
  move(actor: CameraActor, target: Point, budget: number, sprintSpeed: number): Move | undefined {
    const room = actor.room;
    const group = this.rooms.get(room);
    if (!group || group.length < 2 || !actor.crowdBody || budget <= 0) return;
    const moverRadius = radius(actor);
    let remaining = budget;
    let from: Point = actor;
    let travelled = 0;
    let contacted = false;
    const bodies = group.filter(({ actor: other }) => other !== actor && other.room === room && other.crowdBody);
    if (!bodies.length) return;

    while (remaining > EPSILON) {
      const dx = target.x - from.x;
      const dy = target.y - from.y;
      const distance = Math.hypot(dx, dy);
      if (distance <= EPSILON) {
        from = target;
        break;
      }
      const nx = dx / distance;
      const ny = dy / distance;
      const length = Math.min(distance, remaining);
      const hit = firstContact(room, bodies, from, nx, ny, length, moverRadius);
      if (!hit) {
        if (!contacted) return;
        from = length === distance ? target : offset(from, nx, ny, length);
        remaining -= length;
        travelled += length;
        break;
      }

      contacted = true;
      const other = hit.body.actor;
      if (hit.entry > 0) {
        from = offset(from, nx, ny, hit.entry);
        remaining -= hit.entry;
        travelled += hit.entry;
      }
      if (this.impact(actor, other, from, hit, sprintSpeed)) break;

      const sideLength = Math.min(CROWD.pressureStep, remaining * CROWD.sidestepPace);
      const pass = distance - hit.entry > hit.radius * 1.5 &&
        sidestep(room, bodies, from, target, nx, ny, sideLength, moverRadius);
      if (pass) {
        from = pass;
        remaining -= sideLength / CROWD.sidestepPace;
        travelled += sideLength;
        continue;
      }

      // No lane: compress instead of locking up opposing traffic or shared destinations.
      const pace = moverRadius >= hit.body.radius * 1.4 ? CROWD.squeeze.max : CROWD.squeeze.min;
      const left = distance - hit.entry;
      const step = Math.min(left, CROWD.pressureStep, remaining * pace);
      from = step === left ? target : offset(from, nx, ny, step);
      remaining -= step / pace;
      travelled += step;
    }
    return contacted ? { end: from, spent: budget - remaining, travelled } : undefined;
  }

  private impact(runner: CameraActor, other: CameraActor, at: Point, hit: Contact, speed: number): boolean {
    const { minSpeed, fullSpeed, cooldown, runnerChance, otherChance } = CROWD.impact;
    const strength = Math.min(1, (speed * hit.normal - minSpeed) / (fullSpeed - minSpeed));
    if (strength <= 0 || Math.hypot(other.x - at.x, other.y - at.y) < hit.radius - EPSILON ||
      this.time - (this.lastImpact.get(runner) ?? -Infinity) < cooldown) return false;
    this.lastImpact.set(runner, this.time);

    const tryTrip = (victim: CameraActor, source: CameraActor, probability: number) => {
      if (!(victim instanceof Agent) || !victim.canTripInCrowd || this.trips.has(victim) ||
        (victim !== runner && this.time - (this.lastImpact.get(victim) ?? -Infinity) < cooldown)) return false;
      const footing = victim.character.behavior.clumsy || victim.statuses.tripChancePerSecond > 0 ? 1.6 : 1;
      if (!chance(strength * probability * footing)) return false;
      this.lastImpact.set(victim, this.time);
      this.trips.set(victim, { room: victim.room, other: source });
      return true;
    };

    const weight = radius(runner) / hit.body.radius;
    if (tryTrip(runner, other, runnerChance * Math.min(1.5, 1 / weight))) return true;
    tryTrip(other, runner, otherChance * Math.min(1.5, weight));
    return false;
  }

  finishFrame(world: World) {
    this.rooms.clear();
    for (const [agent, { room, other }] of this.trips) {
      // A doorway crossing, knock-out or swallow later in the frame takes precedence.
      if (agent.room === room && agent.canTripInCrowd) {
        agent.moving = false;
        agent.interrupt(world, trip({ bumpedInto: other.character.name }));
      }
    }
    this.trips.clear();
  }
}
