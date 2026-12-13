import { Creature } from '../actors/creature.ts';
import type { Room } from '../rooms/room.ts';
import type { Remains } from '../vore/remains.ts';
import type { CameraActor, World } from '../world.ts';

/** Resolve the visible subject, including carriers and disposed remains, once for both camera and zoom. */
export function followCameraTarget(world: World, actor: CameraActor): { room: Room; subject: CameraActor | Remains } | null {
  const carrier = actor.vore.inside?.predator;
  if (carrier) return followCameraTarget(world, carrier);
  if (actor instanceof Creature ? actor.consumed : actor.removed) {
    const host = [...world.everyone(), ...world.creatures]
      .find((other) => other.vore.remains.some((remains) => remains.actor === actor));
    if (host) return followCameraTarget(world, host);
    for (const room of world.rooms) {
      const subject = room.remains.find((remains) => remains.actor === actor);
      if (subject) return { room, subject };
    }
    return null;
  }
  const visible = actor instanceof Creature ? actor.onCamera : !world.isRiding(actor);
  return visible ? { room: actor.room, subject: actor } : null;
}

/** The current camera for an actor or their remains, or null while they are off camera. */
export function followCameraRoom(world: World, actor: CameraActor): Room | null {
  return followCameraTarget(world, actor)?.room ?? null;
}
