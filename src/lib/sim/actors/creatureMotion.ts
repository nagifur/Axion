import type { Creature } from './creature.ts';
import type { Point } from '../rooms/room.ts';
import type { World } from '../world.ts';
import { distance } from '../rooms/navMap.ts';
import { IDLE_CYCLES, IDLE_FRAME_SECONDS, WALK_CYCLES, WALK_STRIDE } from '../rendering/characterSprites.ts';
import type { Crowd } from './crowd.ts';
import { CREATURE_TUNING } from './creatureTuning.ts';
import { spendStamina } from './stats.ts';

/** How a pursuit closes in; see CreatureMotion.closeIn. */
export type ChaseRules = { reach: number; rerouteSeconds: number; live: boolean; giveUp: boolean };

/** Floor movement and the animation phase accumulated while moving or idling. */
export class CreatureMotion {
  elapsed = 0;
  distance = 0;
  walking = false;
  /** Set once the creature has dashed this frame; the owner clears it at the start of each update. */
  dashed = false;

  frame(creature: Creature, falling: boolean) {
    const { facing } = creature;
    if (creature.held || falling || creature.statuses.blocksActions) {
      const cycle = IDLE_CYCLES[facing];
      const index = creature.held || falling || creature.incapacitated ? 0 : Math.floor(this.elapsed / IDLE_FRAME_SECONDS) % cycle.length;
      return { name: cycle[index], flip: facing === 'left' };
    }
    const cycle = (this.walking ? WALK_CYCLES : IDLE_CYCLES)[facing];
    const phase = this.walking ? this.distance / WALK_STRIDE : this.elapsed / IDLE_FRAME_SECONDS;
    return { name: cycle[Math.floor(phase) % cycle.length], flip: facing === 'left' };
  }

  face(creature: Creature, dx: number, dy: number) {
    creature.facing = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'back' : 'front');
  }

  /** Walks along `path` over the floor; false if something now stands in the way. */
  follow(creature: Creature, path: Point[], speed: number, dt: number, crowd?: Crowd, sprintSpeed = 0): boolean {
    let budget = dt * speed;
    while (path.length && budget > 0) {
      const dx = path[0].x - creature.x;
      const dy = path[0].y - creature.y;
      const length = Math.hypot(dx, dy);
      if (length > 0) {
        const step = Math.min(budget, length);
        const move = crowd?.move(creature, path[0], budget, sprintSpeed);
        const next = move?.end ?? { x: creature.x + dx * step / length, y: creature.y + dy * step / length };
        if (!creature.room.isWalkable(next)) return false;
        this.face(creature, next.x - creature.x, next.y - creature.y);
        creature.x = next.x;
        creature.y = next.y;
        this.distance += move?.travelled ?? step;
        this.walking = true;
        budget -= move?.spent ?? step;
        if (move ? move.end !== path[0] : step < length) return true;
      }
      path.shift();
    }
    return true;
  }

  /** Dashing costs stamina; an `exhausted` creature can only manage its pacing speed. */
  dashSpeed(creature: Creature, dt: number): number {
    if (!spendStamina(creature, dt)) return CREATURE_TUNING.paceSpeed;
    this.dashed = true;
    return CREATURE_TUNING.dashSpeed;
  }

  /** Follows `path` at the creature's pacing speed, or at a stamina-draining dash. */
  followPath(creature: Creature, world: World, path: Point[], dt: number, dash = false): boolean {
    const speed = (dash ? this.dashSpeed(creature, dt) : CREATURE_TUNING.paceSpeed) * creature.statuses.speedMultiplier;
    return this.follow(creature, path, speed, dt, world.crowd, this.dashed ? speed : 0);
  }

  /**
   * Dashes along a periodically refreshed route toward `target`, stopping to face it once
   * within reach. `live` routes to the target itself, so a clear-line path keeps homing in
   * between reroutes; otherwise it heads for where the target was. With `giveUp`, an empty
   * fresh route ends the chase ('unreachable'); without it the creature keeps retrying.
   */
  closeIn(creature: Creature, world: World, chase: { path: Point[]; reroute: number }, target: Point, rules: ChaseRules,
    dt: number): 'reached' | 'chasing' | 'unreachable' {
    if (distance(creature, target) > rules.reach) {
      chase.reroute -= dt;
      if (!chase.path.length || chase.reroute <= 0) {
        chase.path = creature.room.route(creature, rules.live ? target : { x: target.x, y: target.y }) ?? [];
        chase.reroute = rules.rerouteSeconds;
        if (!chase.path.length && rules.giveUp) return 'unreachable';
      }
      if (!this.followPath(creature, world, chase.path, dt, true)) chase.path = [];
    }
    if (distance(creature, target) > rules.reach) return 'chasing';
    this.face(creature, target.x - creature.x, target.y - creature.y);
    this.walking = false;
    return 'reached';
  }

  /** Moves straight toward a doorway point, which may lie off the walkable floor. */
  stepToward(creature: Creature, target: Point, speed: number, dt: number): boolean {
    const dx = target.x - creature.x;
    const dy = target.y - creature.y;
    const length = Math.hypot(dx, dy);
    const step = Math.min(length, speed * dt);
    if (step > 0) {
      this.face(creature, dx, dy);
      creature.x += dx * step / length;
      creature.y += dy * step / length;
      this.distance += step;
      this.walking = true;
    }
    return step >= length;
  }
}
