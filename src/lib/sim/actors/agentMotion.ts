import type { Agent } from './agent.ts';
import type { Point } from '../rooms/room.ts';
import type { Crowd } from './crowd.ts';
import { spendStamina } from './stats.ts';

/** Walking speed in room pixels per second, before the character's own speed multiplier. */
const BASE_SPEED = 28;

/** Floor movement for an agent: the stamina cost of running, crowd avoidance and walking along a path. */
export class AgentMotion {
  /** Set when the agent ran this frame; Agent.update clears it and recovers stamina when it did not. */
  ranThisFrame = false;

  moveToward(agent: Agent, target: Point, dt: number, speedMul = 1, crowd?: Crowd): boolean {
    return Number.isFinite(this.step(agent, target, dt, this.runningSpeed(agent, speedMul, dt), crowd));
  }

  movementSpeed(agent: Agent, speedMul = 1): number {
    return BASE_SPEED * agent.character.behavior.speed * speedMul * agent.statuses.speedMultiplier;
  }

  /** Consumes reached waypoints, carrying unused frame time into the next segment. */
  moveAlongPath(agent: Agent, path: Point[], dt: number, speedMul = 1, crowd?: Crowd): boolean {
    speedMul = this.runningSpeed(agent, speedMul, dt);
    const speed = this.movementSpeed(agent, speedMul);
    let remaining = Math.max(0, dt);
    while (path.length) {
      const spent = this.step(agent, path[0], remaining, speedMul, crowd);
      if (!Number.isFinite(spent)) return false;
      path.shift();
      if (spent > 0) remaining = Math.max(0, remaining - spent / speed);
      if (remaining === 0) break;
    }
    return path.length === 0;
  }

  /** Running (speedMul above 1) costs stamina; an `exhausted` agent drops to walking pace. */
  private runningSpeed(agent: Agent, speedMul: number, dt: number): number {
    if (speedMul <= 1 || agent.statuses.blocksActions || dt <= 0) return speedMul;
    if (!spendStamina(agent, dt)) return 1;
    this.ranThisFrame = true;
    return speedMul;
  }

  /** Returns the spent movement budget when the waypoint was reached, Infinity otherwise. */
  private step(agent: Agent, target: Point, dt: number, speedMul: number, crowd?: Crowd): number {
    if (agent.statuses.blocksActions) return Infinity;
    const dx = target.x - agent.x;
    const dy = target.y - agent.y;
    const distance = Math.hypot(dx, dy);
    const speed = this.movementSpeed(agent, speedMul);
    const budget = speed * Math.max(0, dt);
    const move = crowd?.move(agent, target, budget, speedMul > 1 && this.ranThisFrame ? speed : 0);
    const travelled = move?.travelled ?? Math.min(budget, distance);
    if (travelled > 0) {
      agent.walkDistance += travelled;
      agent.moving = true;
      const mx = move ? move.end.x - agent.x : dx;
      const my = move ? move.end.y - agent.y : dy;
      agent.facing = Math.abs(mx) >= Math.abs(my) ? (mx < 0 ? 'left' : 'right') : (my < 0 ? 'back' : 'front');
    }
    if (move) {
      agent.x = move.end.x;
      agent.y = move.end.y;
      return move.end === target ? move.spent : Infinity;
    }
    if (distance <= budget) {
      agent.x = target.x;
      agent.y = target.y;
      return distance;
    }
    agent.x += (dx / distance) * budget;
    agent.y += (dy / distance) * budget;
    return Infinity;
  }
}
