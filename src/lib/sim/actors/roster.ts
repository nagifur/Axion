// Build-time helpers that turn database profiles into simulation characters.
// Kept free of Astro imports so it can be unit tested directly with node:test.
import { resolveStats, type SimStats } from './stats.ts';
import type { ScheduleBlock } from './schedule.ts';
import { DEFAULT_HEIGHT_METERS, createVoreProfile, parseVoreRole, type VoreOverride, type VoreProfile } from '../vore/vore.ts';

/** An entity's nickname for at-a-glance labels, falling back to its ID when it has none. */
export function entityDisplayName({ name, nickname }: { name: string; nickname?: string }): string {
  const nick = nickname?.trim();
  return nick && !/^(?:none|█+)$/i.test(nick) ? nick : name;
}

export interface SimBehavior {
  /** Walking speed multiplier (1 = normal). */
  speed: number;
  /** 0..1 chance to take a nap when resting. */
  napChance: number;
  /** Occasionally trips while walking. */
  clumsy: boolean;
  /** 0..1 how likely they start conversations. */
  social: number;
  /** Rendered translucent and can walk through solid objects. */
  ghost: boolean;
  /** Relative weight of the idle "meow" activity; omitted uses `DEFAULT_BEHAVIOR.meow`. */
  meow?: number;
}

/** Staff who enforce clearance without being assigned to a generated security post. */
export interface TrespassResponse {
  /** Chance of choosing swallowing instead of an escort (0 = always escort). */
  swallowChance: number;
  /** Minimum predator/prey height ratio for this exception to the usual staff rules. */
  sizeRatio: number;
}

export interface SimCharacter {
  id: string;
  name: string;
  readonly generatedStaff?: 'reception' | 'security';
  /** Generated personnel have a live badge but no database file. */
  href?: string;
  tint: string;
  /** Sprite scale relative to the base character sprite. */
  scale: number;
  /** Profile height in metres; unknown heights are treated as the base sprite. */
  heightMeters?: number;
  /** Who they swallow and who swallows them; see vore.ts. */
  vore?: VoreProfile;
  position: string;
  species: string;
  accessLevel: string;
  employeeID: string;
  traits: string[];
  image?: string;
  /** Relative chance of showing up compared to other staff (1 = normal). */
  weight: number;
  behavior: SimBehavior;
  trespassResponse?: TrespassResponse;
  stats: SimStats;
  schedule?: readonly ScheduleBlock[];
  /** Additional item types placed in personal storage on each spawn, alongside the access card. */
  startingItems?: readonly string[];
}

export interface SimImpostor {
  id: string;
  name: string;
  nickname: string;
  href: string;
  image?: string;
  /** Relative chance of being picked when an impostor event triggers. */
  weight: number;
  stats: SimStats;
  heightMeters?: number;
  vore?: VoreProfile;
}

export interface SimCreature {
  id: string;
  name: string;
  nickname: string;
  containmentClass: string;
  species: string;
  href: string;
  image?: string;
  tint: string;
  scale: number;
  heightMeters?: number;
  vore?: VoreProfile;
  stats: SimStats;
}

/** Unknown or redacted clearances use level 1; Admin has unrestricted access. */
export function clearanceLevel(accessLevel: string): number {
  const clearance = accessLevel.trim();
  return /^admin$/i.test(clearance) ? Infinity : /^\d+$/.test(clearance) ? Number(clearance) : 1;
}

/** Staff keep to their clearance and below; unknown clearances use level 1. */
export function canVisitLevel(character: SimCharacter, level: number): boolean {
  return level <= clearanceLevel(character.accessLevel);
}

export interface SimOverride {
  exclude?: boolean;
  weight?: number;
  startingItems?: readonly string[];
  /** Adjusts the vore profile read from `vorePreference`: allowed types, size rules, capacity. */
  vore?: VoreOverride;
  behavior?: Partial<SimBehavior>;
  trespassResponse?: TrespassResponse;
}

// Per-character tweaks for things the profile data doesn't express yet.
export const SIM_OVERRIDES: Record<string, SimOverride> = {
  // Stays in her BioCare hive and has to be fed by her workers.
  mellisa: { exclude: true },
  // "Very few people have seen him in person."
  sypher: { weight: 0.15 },
  reef: { trespassResponse: { swallowChance: 0.1, sizeRatio: 1 } },
};

const DEFAULT_TINT = '#7ef5ff';
const BASE_HEIGHT_M = DEFAULT_HEIGHT_METERS;
/** Sprite scale of an average-height character; remains artwork is drawn 1:1 at this size. */
export const DEFAULT_SCALE = 0.85;
const MIN_SCALE = 0.5;
const MAX_SCALE = 1.2;

/** Parses profile heights like `{{5'7"|1.70 m}}`, `172 cm`, or `5'5` into metres. */
export function parseHeightMeters(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/[{}]/g, ' ');

  // Prefer the last metric value; ranges like "5cm up to 2.1m" end with the adult size.
  const metric = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(cm|m)\b/gi)].at(-1);
  if (metric) {
    const value = Number(metric[1]);
    return metric[2].toLowerCase() === 'cm' ? value / 100 : value;
  }

  const imperial = text.match(/(\d+)\s*'\s*(\d+(?:\.\d+)?)?/);
  if (imperial) {
    const feet = Number(imperial[1]);
    const inches = Number(imperial[2] ?? 0);
    return (feet * 12 + inches) * 0.0254;
  }

  return null;
}

export function heightToScale(meters: number | null): number {
  if (!meters || !Number.isFinite(meters)) return DEFAULT_SCALE;
  const scale = (meters / BASE_HEIGHT_M) * DEFAULT_SCALE;
  return Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)) * 100) / 100;
}

/** Heights written as "Variable" or "{{Varies | ...}}" belong to shapeshifters who can be any size. */
function heightVaries(raw: unknown): boolean {
  return typeof raw === 'string' && /\bvari(?:es|able|ous|ation)\b/i.test(raw);
}

function voreProfile(id: string, vorePreference: readonly string[] | undefined, species: string, height: unknown) {
  return createVoreProfile(
    parseVoreRole(vorePreference),
    { species, heightMeters: parseHeightMeters(height) ?? undefined, heightVaries: heightVaries(height) },
    SIM_OVERRIDES[id]?.vore,
  );
}

const has = (traits: string[], pattern: RegExp) => traits.some((trait) => pattern.test(trait));

export const DEFAULT_BEHAVIOR: Readonly<Required<SimBehavior>> = {
  speed: 1, napChance: 0.08, clumsy: false, social: 0.4, ghost: false, meow: 0.1,
};

export interface BehaviorRule {
  traits?: RegExp;
  species?: RegExp;
  values: Partial<SimBehavior>;
}

/** Matching rules apply in order; later rules win (e.g. slow beats fast, shy beats friendly). */
export const BEHAVIOR_RULES: BehaviorRule[] = [
  { traits: /\bfast\b|very active|hyperactive|quick on/i, values: { speed: 1.35 } },
  { traits: /\bslow\b/i, values: { speed: 0.75 } },
  { traits: /sleepy|always tired|unmotivated/i, values: { napChance: 0.85 } },
  { traits: /clumsy/i, values: { clumsy: true } },
  { traits: /friendly|cheerful|humorist|positive attitude|charismatic/i, values: { social: 0.8 } },
  { traits: /anti-?social|unsocial|uncooperative|\bshy\b/i, values: { social: 0.1 } },
  { species: /^\s*(feline|cat)\s*$/i, values: { meow: 1 } },
  { species: /ghost/i, values: { ghost: true } },
  { traits: /phase through/i, values: { ghost: true } },
];

/** Maps free-text profile traits onto simulation behaviour. */
export function behaviorFromTraits(traits: string[], species = ''): SimBehavior {
  const behavior = { ...DEFAULT_BEHAVIOR };
  for (const rule of BEHAVIOR_RULES) {
    if (rule.traits && !has(traits, rule.traits)) continue;
    if (rule.species && !rule.species.test(species)) continue;
    Object.assign(behavior, rule.values);
  }
  return behavior;
}

export interface PersonnelInput {
  id: string;
  data: {
    title: string;
    colorTint?: string;
    position: string;
    species: string;
    height: string;
    accessLevel: string | number;
    employeeID: string | number;
    positiveTraits: string[];
    negativeTraits: string[];
    wanted?: unknown;
    /** Trophic role from the profile: Predator, Prey, Switch or None. */
    vorePreference?: string[];
    stats?: Partial<SimStats>;
  };
}

export function toSimCharacter(entry: PersonnelInput, base = '', image?: string): SimCharacter | null {
  const id = entry.id.replace(/\.md$/, '');
  const override = SIM_OVERRIDES[id] ?? {};
  // Wanted characters (e.g. fired staff) no longer badge in for shifts.
  if (override.exclude || entry.data.wanted) return null;

  const traits = [...entry.data.positiveTraits, ...entry.data.negativeTraits];
  const heightMeters = parseHeightMeters(entry.data.height);
  return {
    id,
    name: entry.data.title,
    href: `${base}/Personnel/${id}`,
    tint: entry.data.colorTint ?? DEFAULT_TINT,
    scale: heightToScale(heightMeters),
    heightMeters: heightMeters ?? undefined,
    vore: voreProfile(id, entry.data.vorePreference, entry.data.species, entry.data.height),
    position: entry.data.position.trim(),
    species: entry.data.species.trim(),
    accessLevel: String(entry.data.accessLevel),
    employeeID: String(entry.data.employeeID),
    traits,
    image,
    weight: override.weight ?? 1,
    behavior: { ...behaviorFromTraits(traits, entry.data.species), ...override.behavior },
    trespassResponse: override.trespassResponse && { ...override.trespassResponse },
    stats: resolveStats(entry.data.stats),
    startingItems: override.startingItems,
  };
}

export interface EntityInput {
  id: string;
  data: {
    title: string;
    nickname: string;
    usefulAbilities: string[];
    noteableEvents: string[];
    stats?: Partial<SimStats>;
    species?: string;
    height?: string;
    vorePreference?: string[];
  };
}

interface CreatureInput {
  id: string;
  data: {
    title: string;
    type: string;
    containmentClass: string;
    species: string;
    nickname: string;
    colorTint?: string;
    height?: string;
    vorePreference?: string[];
    stats?: Partial<SimStats>;
  };
}

/** Containment classes that mark an entity as an ally rather than a contained creature. */
const ALLY_CLASS = /^(?:ally|a|class a(?:\s*-\s*ally)?)$/i;

export function toSimCreature(entry: CreatureInput, base = '', image?: string): SimCreature | null {
  const { data } = entry;
  const containmentClass = data.containmentClass.trim();
  if (!/^creature$/i.test(data.type.trim()) || ALLY_CLASS.test(containmentClass)) return null;
  const id = entry.id.replace(/\.md$/, '');
  const heightMeters = parseHeightMeters(data.height);
  return {
    id, name: data.title, nickname: data.nickname, containmentClass, species: data.species,
    href: `${base}/Entities/${id}`, image, tint: data.colorTint ?? DEFAULT_TINT,
    scale: heightToScale(heightMeters),
    heightMeters: heightMeters ?? undefined,
    vore: voreProfile(id, data.vorePreference, data.species, data.height),
    stats: resolveStats(data.stats),
  };
}

/** Entities that can shapeshift are able to sneak in disguised as staff. */
export function toSimImpostor(entry: EntityInput, base = '', image?: string): SimImpostor | null {
  const { usefulAbilities, noteableEvents } = entry.data;
  if (!has(usefulAbilities, /shapeshift/i)) return null;

  const id = entry.id.replace(/\.md$/, '');
  return {
    id,
    name: entry.data.title,
    nickname: entry.data.nickname,
    href: `${base}/Entities/${id}`,
    image,
    // Repeat escapees show up far more often than one-off breaches.
    weight: has(noteableEvents, /keeps escaping/i) ? 1 : 0.15,
    stats: resolveStats(entry.data.stats),
    heightMeters: parseHeightMeters(entry.data.height) ?? undefined,
    vore: voreProfile(id, entry.data.vorePreference, entry.data.species ?? '', entry.data.height),
  };
}
