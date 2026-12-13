import type { Room } from './room.ts';
import type { RoomType } from './roomTypes.ts';

// Who owns which personal room. Ownership itself lives on each Room (see Room.assignOwner);
// this module enforces the facility-wide rule that a character owns at most one room.

type Facility = { readonly rooms: readonly Room[] };

/** The personal room a character owns, if they have checked in. */
export const ownedRoom = (world: Facility, characterId: string): Room | undefined =>
  world.rooms.find((room) => room.personal && room.ownerId === characterId);

/** The first unassigned personal room of a type, in facility order. */
export const vacantRoom = (world: Facility, roomType: RoomType): Room | undefined =>
  world.rooms.find((room) => room.personal && room.roomType === roomType && room.ownerId === null);

/** Gives the character a vacant room of the type, or nothing if they already own one or none is free. */
export function assignRoom(world: Facility, characterId: string, roomType: RoomType): Room | undefined {
  if (ownedRoom(world, characterId)) return undefined;
  const room = vacantRoom(world, roomType);
  room?.assignOwner(characterId);
  return room;
}
