import type { Agent } from '../actors/agent.ts';
import type { Creature } from '../actors/creature.ts';
import type { Room } from './room.ts';
import { roomTypeDefinition } from './roomTypes.ts';
import { entityDisplayName, type SimCharacter } from '../actors/roster.ts';

// What the monitoring UI calls a room. A room's `name` is its fixed identity from room.json; its
// title follows whoever it belongs to, falling back to the name while nobody is assigned.

/** Title of a containment cell with an assigned resident; `{name}` is the creature's display name. */
export const ASSIGNED_CELL_TITLE = '{name}';

type Facility = {
  readonly roster: readonly SimCharacter[];
  readonly creatures: readonly Creature[];
  everyone(): Agent[];
};

const fill = (template: string, name: string) => template.replaceAll('{name}', name);

/** Owners keep their room while off shift, and generated staff are not on the roster, so check both. */
function characterName(world: Facility, id: string): string | undefined {
  return world.everyone().find((agent) => !agent.impostor && agent.character.id === id)?.character.name
    ?? world.roster.find((character) => character.id === id)?.name;
}

function creatureName(world: Facility, id: string): string | undefined {
  const creature = world.creatures.find((candidate) => candidate.character.id === id);
  return creature && entityDisplayName(creature.character);
}

/** The room's name as shown on camera: its owner's or resident's, else its own. */
export function roomTitle(world: Facility, room: Room): string {
  const residentId = room.cell?.creatureId;
  const resident = residentId ? creatureName(world, residentId) : undefined;
  if (resident) return fill(ASSIGNED_CELL_TITLE, resident);

  const { ownedTitle } = roomTypeDefinition(room);
  const owner = ownedTitle && room.ownerId ? characterName(world, room.ownerId) : undefined;
  return ownedTitle && owner ? fill(ownedTitle, owner) : room.name;
}
