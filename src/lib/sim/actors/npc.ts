import { pick, range } from '../random.ts';
import { behaviorFromTraits, heightToScale, type SimCharacter } from './roster.ts';
import { resolveStats } from './stats.ts';
import { createVoreProfile } from '../vore/vore.ts';

const GIVEN_NAMES = ['Alex', 'Cleo', 'Ellis', 'Iris', 'Jules', 'Kai', 'Mika', 'Morgan', 'Ren', 'Sam', 'Tess', 'Vale'];
const SURNAMES = ['Aster', 'Bell', 'Chen', 'Diaz', 'Finch', 'Hart', 'Imai', 'Lane', 'Moss', 'Reed', 'Shaw', 'Voss'];

/** Session-local personnel. The caller supplies a unique badge number and the job, not a database entry. */
export function generateNpc(badge: number, job: Pick<SimCharacter, 'position' | 'accessLevel' | 'schedule'>,
  generatedStaff: NonNullable<SimCharacter['generatedStaff']>): SimCharacter {
  const species = 'Feline';
  const traits = [pick(['Observant', 'Quick on their feet', 'Friendly', 'Patient']),
    pick(['Reserved', 'Shy', 'Always tired', 'Stubborn'])];
  return {
    ...job, generatedStaff,
    id: `npc:${badge}`, employeeID: `NPC-${String(badge).padStart(4, '0')}`,
    name: `${pick(GIVEN_NAMES)} ${pick(SURNAMES)}`,
    species, tint: pick(['#9bc4ff', '#a7dbdb', '#c4b7ee']), scale: heightToScale(null), weight: 1,
    traits, behavior: behaviorFromTraits(traits, species),
    // Generated staff and guards have a prey role; team and creature rules still apply.
    vore: createVoreProfile('prey', { species }),
    stats: resolveStats({
      hp: Math.round(range(85, 120)), stamina: Math.round(range(85, 125)),
      hunger: Math.round(range(85, 115)), thirst: Math.round(range(85, 115)),
    }),
  };
}
