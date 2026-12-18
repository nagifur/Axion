import type { Task } from '../actors/agent.ts';
import { distance } from '../rooms/navMap.ts';
import type { Point } from '../rooms/room.ts';
import { wait } from '../actors/tasks.ts';
import { VORE_TUNING, type HuntReason, type VoreActor, type VoreType } from './vore.ts';

// What an agent does once VoreSystem has picked someone for it to swallow.

/** Follows `prey` until within reach, then swallows them. Gives up after a while or once they can't be had. */
export function stalk(prey: VoreActor, type: VoreType, reason: HuntReason = 'ordinary'): Task {
  let path: Point[] = [];
  let reroute = 0;
  let elapsed = 0;
  return {
    activity: `Stalking ${prey.character.name}`,
    interruptible: false,
    update(agent, world, dt) {
      elapsed += dt;
      if (elapsed > VORE_TUNING.huntTimeout || !world.vore.eligible(agent, prey, reason)) return true;
      if (distance(agent, prey) <= VORE_TUNING.reach) {
        agent.face(prey);
        if (world.vore.swallow(agent, prey, type, reason)) {
          agent.setPlan(world, [{ ...wait(VORE_TUNING.gulpSeconds, `Swallowing ${prey.character.name}`), interruptible: false }]);
          return false;
        }
        return true;
      }
      reroute -= dt;
      if (!path.length || reroute <= 0) {
        reroute = VORE_TUNING.rerouteSeconds.agent;
        path = agent.room.route(agent, { x: prey.x, y: prey.y }, agent.ghost) ?? [];
        if (!path.length) return true;
      }
      agent.moveAlongPath(path, dt, VORE_TUNING.stalkSpeed, world.crowd);
      return false;
    },
  };
}
