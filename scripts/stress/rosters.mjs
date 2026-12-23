import { toSimCharacter, toSimCreature, toSimImpostor } from '../../src/lib/sim/actors/roster.ts';

// Positions and traits must match production rules: repairs.ts recognizes the exact roles
// "Maintenance", "Security" and "Security guard"; creature care recognizes "Caretaker".
// BEHAVIOR_RULES in roster.ts parses the traits.
export function personnelRoster() {
  const roles = [
    ['Researcher', '3', ['friendly'], 'Human'],
    ['Researcher', '5', ['fast', 'clumsy'], 'Human'],
    ['Intern', '1', ['shy'], 'Human'],
    ['Maintenance', '3', ['slow'], 'Human'],
    ['Security guard', '5', ['phase through walls'], 'Ghost'],
    ['Medical officer', '4', ['sleepy'], 'Human'],
    ['Caretaker', '3', ['friendly'], 'Human'],
    ['Lab assistant', '3', ['anti-social'], 'Feline'],
  ];
  return Array.from({ length: 32 }, (_, index) => {
    const [position, accessLevel, traits, species] = roles[index % roles.length];
    return toSimCharacter({
      id: `stress-personnel-${index + 1}`,
      data: {
        title: `Stress Personnel ${String(index + 1).padStart(2, '0')}`,
        position,
        species,
        height: index % 4 === 0 ? '1.8 m' : '1.7 m',
        accessLevel,
        employeeID: index + 1,
        positiveTraits: traits,
        negativeTraits: [],
        stats: { hunger: 100 - index % 3, thirst: 100 },
      },
    });
  }).filter(Boolean);
}

export function creatureRoster() {
  return [
    ['stress-creature-safe', 'C-101', 'Safe', 'Moth'],
    ['stress-creature-containment', 'C-202', 'Containment', 'Lizard'],
    ['stress-creature-maximum', 'C-303', 'Maximum Containment', 'Shapeshifter'],
  ].map(([id, title, containmentClass, species]) => toSimCreature({
    id,
    data: { title, type: 'Creature', containmentClass, species, nickname: title },
  })).filter(Boolean);
}

export function impostorRoster() {
  return [toSimImpostor({
    id: 'stress-creature-maximum',
    data: {
      title: 'Stress Shapeshifter',
      nickname: 'Mimic',
      usefulAbilities: ['shapeshifting'],
      noteableEvents: ['keeps escaping'],
    },
  })].filter(Boolean);
}
