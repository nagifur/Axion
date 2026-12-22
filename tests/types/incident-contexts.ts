import type { Creature } from '../../src/lib/sim/actors/creature.ts';
import type { Incident, IncidentTracker } from '../../src/lib/sim/events/incidents.ts';
import type { Room } from '../../src/lib/sim/rooms/room.ts';

// Checked by npm run typecheck; never called by the simulation or runtime tests.
export function checkIncidentContexts(
  incidents: IncidentTracker,
  creature: Creature,
  room: Room,
  incident: Incident,
  transfer: 'escaped' | 'roamed',
  ingestion: 'swallowed' | 'absorbed',
  mixed: 'escaped' | 'failure-started',
) {
  const guard = { character: { name: 'Guard' } };
  const ambiguousContext = { level: 3, creature };
  incidents.record('escaped', { creature, room });
  incidents.record('escaped', { creature });
  incidents.record('fled', { creature });
  incidents.record('failure-started', { level: 3 });
  incidents.record('failure-ended', { level: 3 }, incident);
  incidents.record('captured', { creature, other: guard, room });
  incidents.record('recontained', { creature });
  incidents.record('recontained', { creature, other: guard });
  incidents.record(transfer, { creature, room });
  incidents.record(ingestion, { creature, other: guard });
  incidents.record(`${ingestion}-someone`, { creature, other: guard, room }, incident);

  // @ts-expect-error An escape needs a subject.
  incidents.record('escaped', {});
  // @ts-expect-error A floor number is not a subject.
  incidents.record('escaped', { level: 3 });
  // @ts-expect-error A failure needs a floor.
  incidents.record('failure-started', {});
  // @ts-expect-error A subject is not a floor number.
  incidents.record('failure-ended', { creature });
  // @ts-expect-error Floor events cannot have a creature subject, even with a level.
  incidents.record('failure-started', ambiguousContext);
  // @ts-expect-error A linked floor event still cannot have a creature subject.
  incidents.record('failure-ended', ambiguousContext, incident);
  // @ts-expect-error Capture needs the captor.
  incidents.record('captured', { creature });
  // @ts-expect-error A sighting needs the room.
  incidents.record('roamed', { creature });
  // @ts-expect-error Dispatch needs the room as well as both actors.
  incidents.record('dispatched', { creature, other: guard });
  // @ts-expect-error An attack needs the subject as well as the target.
  incidents.record('attacked', { other: guard });
  // @ts-expect-error Only registered step IDs are accepted.
  incidents.record('unknown-event', { creature });
  // @ts-expect-error The transfer may be a sighting, which needs the room.
  incidents.record(transfer, { creature });
  // @ts-expect-error The unknown branch may need a floor instead of a subject.
  incidents.record(mixed, { creature });
  // @ts-expect-error No context can both require and forbid a creature subject.
  incidents.record(mixed, ambiguousContext);
  // @ts-expect-error Explicitly widening the ID must not permit incomplete context.
  incidents.record<'escaped' | 'captured'>('captured', { creature });
}
