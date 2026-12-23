// The ways of swallowing and what each leaves behind. Pure data; the profiles and rates that read it are in vore.ts.

export interface VoreDisposal {
  activity: string;
  seconds: number;
  /**
   * Particle set shot out in spurts `every` seconds during the last `seconds` of the activity, from the
   * body's `from` side (default front) at `height` (share of sprite height above the feet, default 0.4).
   */
  release?: { set: string; seconds: number; every: number; from?: 'front' | 'back'; height?: number };
  /**
   * Throws the finished pile from the release point instead of placing it: `speed` sideways toward the
   * release side and `up` upward (room pixels per second), keeping `bounce` of its fall speed on landing.
   */
  toss?: { speed: number; up: number; bounce: number };
}

export interface VoreOutcome {
  /** The remains status prey end up with (see `remains` in STATUS_EFFECTS); it sets the pile's artwork and name. */
  remains: string;
  /** Relative chance among this type's outcomes. */
  weight: number;
  disposal: VoreDisposal;
}

export interface VoreTypeDefinition {
  label: string;
  /** Chance relative to the other types when a profile doesn't list its own. */
  weight: number;
  /** Weighted conversion and disposal outcomes. */
  outcomes: readonly VoreOutcome[];
  /** Per-type quirks, as multipliers on the shared tuning. */
  digestion: number;
  escape: number;
  absorption: number;
}

/** Oral and anal vore end the same way. Each call returns fresh objects so tuning one type never changes the other. */
const bonesOrScat = (): VoreOutcome[] => [
  { remains: 'bones', weight: 1, disposal: {
    activity: 'Defecating', seconds: 12, release: { set: 'bone', seconds: 3, every: 1.4, from: 'back', height: 0.35 },
    toss: { speed: 22, up: 15, bounce: 0.35 },
  } },
  { remains: 'scat', weight: 1, disposal: {
    activity: 'Defecating', seconds: 12, release: { set: 'poo', seconds: 3, every: 1.2, from: 'back', height: 0.35 },
    toss: { speed: 14, up: 0, bounce: 0.2 },
  } },
];

/** One entry per way of swallowing. Add quirks here; everything else reads from this table. */
export const VORE_TYPES = {
  oral: {
    label: 'Oral vore', weight: 6,
    outcomes: bonesOrScat(),
    digestion: 1, escape: 1, absorption: 1,
  },
  cock: {
    label: 'Cock vore', weight: 1,
    outcomes: [
      { remains: 'urine', weight: 5, disposal: {
        activity: 'Urinating', seconds: 12, release: { set: 'pee', seconds: 3, every: 0.1 },
        toss: { speed: 20, up: 15, bounce: 0 },
      } },
      { remains: 'cum', weight: 95, disposal: {
        activity: 'Jerking Off', seconds: 20, release: { set: 'cum', seconds: 3, every: 0.45 },
        toss: { speed: 25, up: 20, bounce: 0 },
      } },
    ],
    digestion: 1, escape: 1, absorption: 1,
  },
  anal: {
    label: 'Anal vore', weight: 1,
    outcomes: bonesOrScat(),
    digestion: 1, escape: 1, absorption: 1,
  },
  breast: {
    label: 'Breast vore', weight: 1,
    outcomes: [
      { remains: 'milk', weight: 1, disposal: {
        activity: 'Milking themselves', seconds: 12, release: { set: 'milk', seconds: 3, every: 0.1, height: 0.6 },
        toss: { speed: 10, up: 0, bounce: 0 },
      } },
    ],
    digestion: 1, escape: 1, absorption: 1,
  },
} satisfies Record<string, VoreTypeDefinition>;
