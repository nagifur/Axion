import { entityDisplayName } from '../actors/roster.ts';
import type { Room } from '../rooms/room.ts';
import { roomTitle } from '../rooms/roomTitles.ts';
import type { CameraActor, World } from '../world.ts';
import { followCameraRoom } from './monitorFollow.ts';

type DirectoryDestination =
  | { kind: 'floor'; level: number }
  | { kind: 'room'; room: Room }
  | { kind: 'personnel' | 'creature'; actor: CameraActor };

export type DirectoryKind = DirectoryDestination['kind'];
export type DirectoryEntry = DirectoryDestination & {
  key: string;
  title: string;
  detail: string;
  aliases: string[];
};

const cameraLocation = (room: Room) => `${room.label} · ${room.camera}`;
const actorLocation = (world: World, actor: CameraActor) => {
  const room = followCameraRoom(world, actor);
  return room ? `${cameraLocation(room)} · ${roomTitle(world, room)}` : 'Off camera';
};

/** Project only identities the operator is allowed to see, using the same titles as the feed. */
export function facilityDirectory(world: World): DirectoryEntry[] {
  const floors = new Map<number, number>();
  const rooms = world.rooms.map((room): DirectoryEntry => {
    floors.set(room.level, (floors.get(room.level) ?? 0) + 1);
    return {
      kind: 'room', key: `room:${room.id}`, room, title: roomTitle(world, room),
      detail: cameraLocation(room), aliases: [room.name, room.id, room.camera, room.label, `L${room.level}`],
    };
  });
  const entries = [...floors].sort(([a], [b]) => a - b).map(([level, count]): DirectoryEntry => ({
    kind: 'floor', key: `floor:${level}`, level, title: `Level ${level}`,
    detail: `${count} camera${count === 1 ? '' : 's'} · Live floor plan`,
    aliases: [`L${level}`, `Floor ${level}`, String(level)],
  }));
  for (const actor of world.everyone()) {
    if (actor.removed) continue;
    const location = actorLocation(world, actor);
    const revealed = actor.revealed && actor.impostor;
    if (revealed) {
      entries.push({
        kind: 'creature', key: `agent:${actor.uid}`, actor, title: entityDisplayName(revealed),
        detail: `${revealed.name} · ${location}`, aliases: [revealed.id, revealed.name, actor.character.name],
      });
    } else {
      const { name, id, employeeID } = actor.character;
      const badge = /[\p{L}\p{N}]/u.test(employeeID) && !/^none$/i.test(employeeID.trim()) ? employeeID : '';
      entries.push({
        kind: 'personnel', key: `agent:${actor.uid}`, actor, title: name,
        detail: badge ? `${badge} · ${location}` : location, aliases: [id, badge],
      });
    }
  }
  for (const actor of world.creatures) {
    if (actor.away || (actor.consumed && !actor.vore.ownRemains)) continue;
    const { id, name } = actor.character;
    entries.push({
      kind: 'creature', key: `creature:${id}`, actor, title: entityDisplayName(actor.character),
      detail: `${name} · ${actor.escaped ? 'Outside facility' : actorLocation(world, actor)}`, aliases: [id, name],
    });
  }
  return [...entries, ...rooms];
}

const normalize = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const compact = (text: string) => text.replaceAll(' ', '');

/** A missing, extra, swapped or mistyped letter in a longer word. Never fuzz badge/camera numbers. */
function nearWord(query: string, word: string) {
  if (query.length < 4 || !/^\p{L}+$/u.test(query) || !/^\p{L}+$/u.test(word)) return false;
  if (Math.abs(query.length - word.length) > 1) return false;
  let first = 0;
  while (first < query.length && query[first] === word[first]) first++;
  if (first === query.length) return word.length === query.length + 1;
  if (query.length > word.length) return query.slice(first + 1) === word.slice(first);
  if (word.length > query.length) return word.slice(first + 1) === query.slice(first);
  return query.slice(first + 1) === word.slice(first + 1) ||
    (query[first] === word[first + 1] && query[first + 1] === word[first] &&
      query.slice(first + 2) === word.slice(first + 2));
}

function relevance(entry: DirectoryEntry, query: string, terms: string[], joined: string) {
  const fields = [entry.title, ...entry.aliases].map(normalize).filter(Boolean);
  if (fields.includes(query) || fields.some((field) => compact(field) === joined)) return 0;
  if (fields.some((field) => field.startsWith(query))) return 1;
  const words = fields.flatMap((field) => field.split(' '));
  if (terms.every((term) => words.some((word) => word.startsWith(term)))) return 2;
  if (terms.every((term) => words.some((word) => word.includes(term)))) return 3;
  if (terms.every((term) => words.some((word) => word.startsWith(term) || nearWord(term, word)))) return 4;
  return Infinity;
}

export function searchFacilityDirectory(entries: readonly DirectoryEntry[], text: string, kind: DirectoryKind | 'all' = 'all') {
  const candidates = kind === 'all' ? entries : entries.filter((entry) => entry.kind === kind);
  const query = normalize(text);
  if (!query) return [...candidates];
  const terms = query.split(' ');
  const joined = compact(query);
  return candidates.map((entry) => ({ entry, rank: relevance(entry, query, terms, joined) }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank)
    .map(({ entry }) => entry);
}
