export type ContainmentTier = 'maximum' | 'containment' | 'safe';

export function containmentTier(containmentClass: string): ContainmentTier {
  const name = containmentClass.trim().toLowerCase().replace(/^class\s+/, '');
  if (name === 'm' || name.startsWith('maximum')) return 'maximum';
  if (name === 's' || name.startsWith('safe')) return 'safe';
  return 'containment';
}

export const CREATURE_CARE = {
  position: 'caretaker',
  refillAt: 0.25,
  searchSeconds: 4,
  visitInterval: 180,
  /** Unhappy residents are due sooner, and are visited before anyone else. */
  unhappyVisitInterval: 60,
  reach: 18,
  /** `satisfaction` is the fraction of capacity the creature gains from a finished visit. */
  visits: [
    { activity: 'Socializing with', completed: 'socialized with', seconds: 5, satisfaction: 0.2 },
    { activity: 'Brushing', completed: 'brushed', seconds: 8, satisfaction: 0.25 },
  ],
  /** Multiplier on spontaneous creature hunts per eligible caretaker, not immunity. */
  huntMultiplier: { maximum: 0.02, containment: 0.004, safe: 0.001 } satisfies Record<ContainmentTier, number>,
};

export const isCaretaker = (staff: { character: { position?: string }; impostor?: unknown }) =>
  !staff.impostor && staff.character.position?.trim().toLowerCase() === CREATURE_CARE.position;
