// Per-update room effects: occupancy lights, prop flicker and breakage debris, and sparks from
// damaged props and door panels.

import { passagePartBounds } from '../facility/door.ts';
import type { Rect } from './navMap.ts';
import type { Prop } from '../props/prop.ts';
import { range } from '../random.ts';
import type { Room } from './room.ts';
import type { World } from '../world.ts';

const SPARK_PAUSE_SECONDS = { min: 1.2, max: 3 };

/** Room lighting and particles emitted by damaged props and door panels. */
export class RoomEffects {
  private readonly sparkDelays = new WeakMap<object, number>();

  update(world: World, dt: number) {
    const occupied = this.occupiedRooms(world);
    for (const room of world.rooms) {
      room.updateLights(occupied.has(room), dt);
      for (const prop of room.props) {
        prop.updateFlicker(dt);
        prop.updateConfirmation(dt);
        this.emitBreakDebris(world, room, prop);
        this.updateSparks(world, prop, room, prop.sparkArea, dt, prop.depth, prop);
      }
      for (const door of room.doors) {
        const art = door.appearance;
        if (!art) continue;
        const state = world.passageDoorFor(door);
        const bounds = passagePartBounds(door.side, art, state?.open);
        const panel = state?.powered && state.panelBroken && bounds.panel.w > 0 ? bounds.panel : null;
        this.updateSparks(world, door, room, panel, dt, bounds.door.y + bounds.door.h);
      }
    }
  }

  /** Rooms holding an agent, or a creature that is on camera. */
  private occupiedRooms(world: World): Set<Room> {
    const occupied = new Set<Room>(world.agents.map((agent) => agent.room));
    for (const creature of world.creatures) if (creature.onCamera) occupied.add(creature.room);
    return occupied;
  }

  /** One debris burst for each break the prop suffered since the last update. */
  private emitBreakDebris(world: World, room: Room, prop: Prop) {
    const breaks = prop.takeBreaks();
    const debris = breaks ? prop.breakParticles : undefined;
    if (!debris) return;
    for (let i = 0; i < breaks; i++) {
      world.particles.burst(room, debris.set, debris.area, debris.depth, prop, world.time);
    }
  }

  private updateSparks(world: World, source: object, room: Room, area: Rect | null, dt: number, depth?: number, emitter?: Prop) {
    if (!area) {
      this.sparkDelays.delete(source);
      return;
    }
    if (!Number.isFinite(dt) || dt < 0) return;
    const remaining = (this.sparkDelays.get(source) ?? 0) - dt;
    if (remaining <= 0) {
      world.particles.burst(room, 'sparks', area, depth, emitter, world.time);
      // Emit at most once per update rather than replaying missed bursts after a long frame.
      this.sparkDelays.set(source, range(SPARK_PAUSE_SECONDS.min, SPARK_PAUSE_SECONDS.max));
    } else {
      this.sparkDelays.set(source, remaining);
    }
  }
}
