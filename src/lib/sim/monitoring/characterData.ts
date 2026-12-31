import type { LiveStats } from '../actors/stats.ts';
import { seededRandom } from '../random.ts';
import type { Room } from '../rooms/room.ts';

export const CHARACTER_STATS = [
  ['hp', 'HP'], ['stamina', 'Stamina'], ['magic', 'Magic'],
  ['hunger', 'Hunger'], ['thirst', 'Thirst'], ['satisfaction', 'Satisfaction'],
] as const satisfies readonly (readonly [keyof LiveStats, string])[];

export const UNAVAILABLE_STAT = '???';

export function characterDataCapacity(rooms: readonly Room[]) {
  let total = 0;
  let online = 0;
  for (const room of rooms) {
    for (const prop of room.props) {
      if (!prop.kind.characterDataServer) continue;
      total++;
      if (prop.operating) online++;
    }
  }
  return { online, total };
}

function shuffledStats(recordId: string) {
  let hash = 2166136261;
  for (let i = 0; i < recordId.length; i++) hash = Math.imul(hash ^ recordId.charCodeAt(i), 16777619);
  const roll = seededRandom(hash);
  const stats = CHARACTER_STATS.map(([stat]) => stat);
  for (let i = stats.length - 1; i > 0; i--) {
    const j = Math.floor(roll() * (i + 1));
    [stats[i], stats[j]] = [stats[j], stats[i]];
  }
  return stats;
}

/** Stable per-record ordering: greater outages hide a longer prefix; repairs reveal it in reverse. */
export function unavailableCharacterStats(
  recordId: string,
  { online, total }: ReturnType<typeof characterDataCapacity>,
): ReadonlySet<keyof LiveStats> | undefined {
  if (!total || online === total) return;
  const count = Math.round((total - online) * CHARACTER_STATS.length / total);
  if (!count) return;
  return new Set(shuffledStats(recordId).slice(0, count));
}
