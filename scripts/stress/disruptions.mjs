/**
 * The intact passage door of a containment cell, preferring cells whose creature is inside.
 * The cell flag sits on the corridor-side door linked to the cell, so both sides are checked.
 */
export function findContainmentDoor(world) {
  const candidates = [];
  for (const room of world.rooms.filter((candidate) => candidate.cell)) {
    for (const door of room.doors) {
      const link = door.to;
      const linked = link && world.room(link.room)?.doors.find((other) => other.id === link.door);
      if (!door.cell && !linked?.cell) continue;
      const state = world.passageDoorFor(door);
      if (!state || state.broken) continue;
      const occupant = world.creatures.find((creature) => creature.home === room && creature.contained);
      candidates.push({ room, door, state, occupant });
    }
  }
  return candidates.find(({ occupant }) => occupant) ?? candidates[0];
}

function breakProp(prop, label) {
  const ok = prop.break();
  return { ok, reason: ok ? '' : `${label} break operation was rejected.` };
}

/**
 * Deterministic interventions for the `disruptions` scenario: one every `interval` seconds, in order, through the
 * same event, prop, impostor and door APIs the game uses. A callback returns `{ ok, reason | detail }`.
 */
export function disruptionPlan(world, director, interval) {
  const action = (name, at, callback) => ({ name, at, callback, done: false });
  const props = () => world.rooms.flatMap((room) => room.props);
  return [
    action('floor blackout', interval, () => {
      const level = [...new Set(world.rooms.map((room) => world.level(room.level)))]
        .find((candidate) => candidate?.power.hasBreakers && candidate.power.breakersReady && !candidate.hasEvent('blackout'));
      if (!level) return { ok: false, reason: 'No floor has a ready breaker-backed power system.' };
      return { ok: level.startEvent('blackout'), reason: level.hasEvent('blackout') ? '' : 'Blackout was already active.' };
    }),
    action('facility earthquake', interval * 2, () => {
      const ok = world.events.startEvent('earthquake', interval);
      return { ok, reason: ok ? '' : 'Earthquake is already active.' };
    }),
    action('broken furniture or equipment', interval * 3, () => {
      const prop = props().find((candidate) => candidate.kind.breakable && !candidate.kind.gridRole && !candidate.broken);
      if (!prop) return { ok: false, reason: 'No intact, non-grid breakable prop is available.' };
      return breakProp(prop, prop.type);
    }),
    action('impostor activity', interval * 4, () => {
      const active = world.everyone().some((agent) => agent.impostor && !agent.removed);
      if (active) return { ok: false, reason: 'An impostor is already active.' };
      const ok = director.triggerImpostor(world);
      return { ok, reason: ok ? '' : 'The director found no eligible staff, impostor, or entrance.' };
    }),
    action('transformer failure', interval * 5, () => {
      const transformer = props().find((candidate) => candidate.kind.gridRole === 'transformer' && !candidate.broken);
      if (!transformer) return { ok: false, reason: 'No intact transformer is available.' };
      return breakProp(transformer, 'Transformer');
    }),
    action('containment-door failure', interval * 6, () => {
      const found = findContainmentDoor(world);
      if (!found) return { ok: false, reason: 'No intact containment-cell passage door is available.' };
      const ok = found.state.break();
      const occupant = found.occupant ? `occupied by ${found.occupant.character.name}` : 'unoccupied';
      return ok
        ? { ok, detail: `Broke ${found.room.id} ${found.door.id} door (${occupant}).` }
        : { ok, reason: `${found.room.id} cell door break operation was rejected.` };
    }),
  ];
}
