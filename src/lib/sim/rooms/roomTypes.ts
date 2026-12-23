// Behavioral room types: how appealing a room is during each schedule period, plus the
// room-specific activity weights. Room identities, layout and props stay in room.json.

import type { SchedulePeriod } from '../actors/schedule.ts';

export interface RoomTypeDefinition {
  /** Relative appeal during each part of an employee's own schedule. */
  preference: Record<SchedulePeriod, number>;
  nightFreePreference?: number;
  work?: boolean;
  entranceWeight?: number;
  restroom?: boolean;
  personal?: boolean;
  /** Camera title of an owned personal room; `{name}` is replaced by the owner's name. */
  ownedTitle?: string;
  activityWeights?: Readonly<Record<string, number>>;
  napWeight?: number;
  napMultiplier?: number;
  propUsePriority?: number;
}

/** Behavioral policy only; room identities, layout, and props remain in room.json. */
export const ROOM_TYPES = {
  entrance: {
    preference: { work: 1, lunch: 1, break: 1, free: 1 },
    entranceWeight: 8,
  },
  recreation: {
    preference: { work: 0.5, lunch: 8, break: 8, free: 6 },
    nightFreePreference: 2,
    activityWeights: { chat: 2, 'rest-on-bench': 2, 'rest-on-chair': 2, 'get-from-dispenser': 2 },
  },
  work: {
    preference: { work: 8, lunch: 1, break: 1, free: 1 },
    work: true,
  },
  corridor: {
    preference: { work: 1, lunch: 1, break: 1, free: 1 },
  },
  restroom: {
    preference: { work: 0.25, lunch: 0.5, break: 0.5, free: 0.5 },
    restroom: true,
    propUsePriority: 4,
    activityWeights: { 'use-occupiable-prop': 4, chat: 0.1, stand: 0.2 },
  },
  dorm: {
    personal: true,
    ownedTitle: "{name}'s Room",
    preference: { work: 0.25, lunch: 1, break: 2, free: 6 },
    nightFreePreference: 12,
    napWeight: 3,
    napMultiplier: 3,
    activityWeights: { 'rest-on-bench': 2, 'rest-on-chair': 2 },
  },
} satisfies Record<string, RoomTypeDefinition>;

export type RoomType = keyof typeof ROOM_TYPES;

export const isRoomType = (value: unknown): value is RoomType =>
  typeof value === 'string' && Object.hasOwn(ROOM_TYPES, value);

export function roomTypeDefinition(room: { roomType?: RoomType; restroom?: boolean }): RoomTypeDefinition {
  return ROOM_TYPES[room.roomType ?? (room.restroom ? 'restroom' : 'corridor')];
}

export function roomPreference(room: { roomType?: RoomType; restroom?: boolean }, period: SchedulePeriod, night: boolean): number {
  const definition = roomTypeDefinition(room);
  return period === 'free' && night
    ? definition.nightFreePreference ?? definition.preference.free : definition.preference[period];
}
