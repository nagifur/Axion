import { MAX_PARTICLES } from '../src/lib/sim/rooms/particles.ts';

function actorDetails(actor) {
  return {
    actor: actor.character?.name ?? actor.name ?? 'unknown',
    id: actor.uid ?? actor.character?.id ?? actor.id ?? null,
    room: actor.room?.id ?? null,
    position: { x: actor.x, y: actor.y },
    activity: actor.activity ?? null,
    spot: actor.spot?.id ?? null,
  };
}

function finding(code, message, actor, severity = 'failure') {
  return { code, message, severity, ...(actor ? actorDetails(actor) : {}) };
}

function actorsOf(world) {
  return [...world.everyone(), ...world.creatures];
}

function checkFiniteActorState(world, roomIds, findings) {
  const active = actorsOf(world);
  const seen = new Set();
  for (const actor of active) {
    if (seen.has(actor)) {
      findings.push(finding('duplicate-actor-registration', 'Actor instance appears more than once in active actor collections.', actor));
      continue;
    }
    seen.add(actor);
    if (actor.removed) {
      findings.push(finding('removed-actor-active', 'Removed actor remains in an active simulation collection.', actor));
    }
    if (!roomIds.has(actor.room)) {
      findings.push(finding('invalid-room-reference', 'Active actor references a room outside this world.', actor));
    }
    if (!Number.isFinite(actor.x) || !Number.isFinite(actor.y)) {
      findings.push(finding('non-finite-position', 'Active actor position must be finite.', actor));
    }
    if (!actor.stats) continue;
    for (const [name, stat] of Object.entries(actor.stats)) {
      if (!Number.isFinite(stat.current) || !Number.isFinite(stat.max) ||
        stat.current < 0 || stat.current > stat.max) {
        findings.push(finding('invalid-stat', `${name} must be finite and between 0 and its maximum.`, actor));
      }
    }
  }
}

function checkRegistration(world, findings) {
  const camera = world.agents;
  const cameraSeen = new Set();
  const ordinaryIds = new Set();
  const active = world.everyone();
  for (const actor of camera) {
    if (cameraSeen.has(actor)) {
      findings.push(finding('duplicate-camera-registration', 'Actor is registered in the camera collection more than once.', actor));
    }
    cameraSeen.add(actor);
    if (world.isRiding?.(actor)) {
      findings.push(finding('incompatible-camera-and-elevator-state', 'Actor is both on camera and in an elevator ride.', actor));
    }
  }
  for (const actor of active) {
    if (!actor.impostor && !actor.removed) {
      const id = actor.character.id;
      if (ordinaryIds.has(id)) {
        findings.push(finding('duplicate-personnel', `Ordinary personnel ID "${id}" is active more than once.`, actor));
      }
      ordinaryIds.add(id);
    }
  }
}

function checkReservations(world, findings) {
  const reserved = new Map();
  for (const actor of actorsOf(world)) {
    const spot = actor.spot;
    if (!spot) continue;
    if (!actor.room?.spots?.includes(spot) || !actor.room.props.includes(spot.prop)) {
      findings.push(finding('invalid-seat-reference', 'Actor reserves a seat not owned by its current room.', actor));
      continue;
    }
    const previous = reserved.get(spot);
    if (previous && previous !== actor) {
      findings.push(finding('duplicate-seat-reservation', 'Exclusive seat is reserved by more than one actor.', actor));
    } else {
      reserved.set(spot, actor);
    }
  }
}

function checkPropOccupancy(world, findings) {
  const actors = actorsOf(world);
  const actorSet = new Set(actors);
  for (const room of world.rooms) {
    for (const prop of room.props) {
      if (prop.occupant && (!actorSet.has(prop.occupant) ||
        prop.occupant.insideProp !== prop || prop.occupant.room !== room)) {
        findings.push(finding('invalid-prop-occupancy', 'Prop occupant and actor insideProp references are inconsistent.', prop.occupant));
      }
    }
  }
  for (const actor of actors) {
    const prop = actor.insideProp;
    if (prop && (!actor.room?.props?.includes(prop) || prop.occupant !== actor)) {
      findings.push(finding('invalid-inside-prop-reference', 'Actor insideProp does not match an occupancy relationship in its room.', actor));
    }
  }
}

function checkVoreOwnership(world, findings) {
  const known = new Set(actorsOf(world));
  const seenIngestions = new Set();
  for (const ingestion of world.vore.active) {
    if (seenIngestions.has(ingestion) ||
      !known.has(ingestion.predator) || !known.has(ingestion.prey) ||
      !ingestion.predator.vore.contents.includes(ingestion) ||
      ingestion.prey.vore.inside !== ingestion) {
      findings.push(finding('invalid-vore-ownership', 'Swallowing relationship is not registered consistently.', ingestion.prey));
    }
    seenIngestions.add(ingestion);
  }
}

function checkItemsAndRemains(world, findings) {
  const owners = new Map();
  const trackItem = (item, owner) => {
    if (![item.x, item.y, item.w, item.h].every(Number.isFinite) || item.w < 0 || item.h < 0) {
      findings.push(finding('invalid-item-quantity', 'Item coordinates and dimensions must be finite and non-negative.'));
    }
    const previous = owners.get(item);
    if (previous) {
      findings.push(finding('duplicate-item-ownership', `Item is owned by both ${previous} and ${owner}.`));
    } else {
      owners.set(item, owner);
    }
  };
  const remainsSeen = new Set();
  const trackRemains = (remains, owner) => {
    if (remainsSeen.has(remains)) {
      findings.push(finding('duplicate-remains-registration', `Remains are registered more than once (${owner}).`));
    } else {
      remainsSeen.add(remains);
    }
    if (remains.actor?.vore?.ownRemains !== remains) {
      findings.push(finding('invalid-remains-owner', 'Remains do not match their source actor ownRemains reference.'));
    }
    remains.items.forEach((item) => trackItem(item, `remains ${remains.id ?? remains.name ?? 'unknown'}`));
  };

  for (const room of world.rooms) {
    room.items.forEach((item) => trackItem(item, `room ${room.id}`));
    room.remains.forEach((remains) => trackRemains(remains, `room ${room.id}`));
  }
  for (const actor of actorsOf(world)) {
    if (actor.item) trackItem(actor.item, `hand of ${actor.character.name}`);
    actor.inventory?.forEach((item) => trackItem(item, `inventory of ${actor.character.name}`));
    actor.vore.remains.forEach((remains) => trackRemains(remains, `carried by ${actor.character.name}`));
  }
}

function checkFacilityState(world, findings) {
  const knownRooms = new Set(world.rooms);
  if (!Number.isFinite(world.time) || world.time < 0) {
    findings.push(finding('invalid-world-time', 'World simulation time must be finite and non-negative.'));
  }
  for (const room of world.rooms) {
    if (!['normal', 'off', 'backup'].includes(room.power)) {
      findings.push(finding('invalid-room-power', `Room "${room.id}" has unsupported power state "${room.power}".`));
    }
    for (const prop of room.props) {
      if (![prop.x, prop.y, prop.w, prop.h, prop.stock, prop.stockCapacity].every(Number.isFinite) ||
        prop.stock < 0 || prop.stock > prop.stockCapacity) {
        findings.push(finding('invalid-prop-state', `Prop "${prop.type}" in ${room.id} has invalid geometry or stock.`));
      }
      if (prop.occupant && !knownRooms.has(prop.occupant.room)) {
        findings.push(finding('invalid-prop-occupant-room', 'Prop occupant references a room outside this world.', prop.occupant));
      }
    }
    for (const door of room.doors) {
      const state = world.passageDoorFor(door);
      if (state && (!Number.isFinite(state.open) || state.open < 0 || state.open > 1)) {
        findings.push(finding('invalid-door-state', `Door "${door.id}" has an invalid open fraction.`));
      }
    }
  }
  if (world.particles.particles.length > MAX_PARTICLES) {
    findings.push(finding('particle-pool-overflow', `Particle pool exceeds its ${MAX_PARTICLES}-particle bound.`));
  }
  for (const particle of world.particles.particles) {
    if (![particle.x, particle.y, particle.vx, particle.vy, particle.age, particle.lifetime,
      particle.floor, particle.angle, particle.angularVelocity].every(Number.isFinite) ||
      particle.age < 0 || particle.lifetime <= 0) {
      findings.push(finding('invalid-particle-state', 'Particle motion and lifetime values must be finite and valid.'));
    }
  }
  const events = [
    ...world.events.activeEvents,
    ...[...new Set(world.rooms.map((room) => world.level(room.level)).filter(Boolean))]
      .flatMap((level) => level.activeEvents),
  ];
  for (const event of events) {
    if (!Number.isFinite(event.startedAt) || event.startedAt < 0 ||
      (event.endsAt !== null && (!Number.isFinite(event.endsAt) || event.endsAt < event.startedAt))) {
      findings.push(finding('invalid-event-state', `Active event "${event.id}" has invalid timing.`));
    }
  }
  const creatures = new Set(world.creatures);
  for (const incident of world.incidents.active) {
    const subjects = [...incident.subjects];
    if (!Number.isFinite(incident.openedAt) || incident.openedAt < 0 ||
      [...incident.pending].some((subject) => !incident.subjects.has(subject)) ||
      subjects.some((subject) => !creatures.has(subject)) ||
      incident.steps.some((step) => !Number.isFinite(step.time) ||
        (step.room && !knownRooms.has(step.room)) || (step.subject && !creatures.has(step.subject)) ||
        !Number.isFinite(step.at?.getTime?.()))) {
      findings.push(finding('invalid-incident-state', `Active incident "${incident.id}" has invalid references or timing.`));
    }
  }
}

function checkActorRelationships(world, findings) {
  const agents = new Set(world.everyone());
  for (const actor of world.everyone()) {
    if (actor.swallowed && world.agents.includes(actor)) {
      findings.push(finding('incompatible-swallowed-state', 'Swallowed actor remains in the camera collection.', actor));
    }
    if (actor.security && !world.rooms.includes(actor.security.post)) {
      findings.push(finding('invalid-security-post', 'Security duty references a post outside this world.', actor));
    }
    if (actor.security?.target && !world.creatures.includes(actor.security.target)) {
      findings.push(finding('invalid-creature-security-target', 'Security duty targets an unregistered creature.', actor));
    }
    const escort = actor.staffEscort;
    if (escort && (!agents.has(escort.leader) || !agents.has(escort.target) ||
      escort.leader.staffEscort !== escort || escort.target.staffEscort !== escort ||
      !world.rooms.includes(escort.destination))) {
      findings.push(finding('invalid-escort-reference', 'Security escort references are not registered consistently.', actor));
    }
    if (actor.curiousAbout && !actor.room?.items?.includes(actor.curiousAbout)) {
      findings.push(finding('stale-item-target', 'Actor references a loose item that is no longer in its room.', actor, 'warning'));
    }
    if (actor.propTrip && (!world.rooms.includes(actor.propTrip.room) ||
      !actor.propTrip.room.props.includes(actor.propTrip.prop))) {
      findings.push(finding('stale-prop-target', 'Actor references a prop trip whose room or prop was removed.', actor, 'warning'));
    }
    const repair = actor.repairTarget;
    if (repair && (!world.rooms.includes(repair.room) ||
      (repair.kind === 'passage'
        ? !repair.room.doors.includes(repair.door) || world.passageDoorFor(repair.door) !== repair.state
        : !repair.room.props.includes(repair.prop)))) {
      findings.push(finding('stale-repair-target', 'Actor task references a removed prop or passage.', actor, 'warning'));
    }
  }
  for (const creature of world.creatures) {
    if (!world.rooms.includes(creature.home) ||
      (creature.home.cell && creature.home.cell.creatureId !== creature.character.id)) {
      findings.push(finding('invalid-creature-home', 'Creature home cell is not registered for this creature.', creature));
    }
    if (creature.escort && !agents.has(creature.escort)) {
      findings.push(finding('invalid-creature-escort', 'Creature escort references an inactive agent.', creature));
    }
    if (creature.escort && creature.escort.security?.target !== creature) {
      findings.push(finding('invalid-creature-escort-target', 'Creature escort is not claimed by its guard.', creature));
    }
  }
}

function checkDoorLinks(world, findings) {
  for (const room of world.rooms) {
    for (const door of room.doors) {
      if (!door.to) continue;
      const destination = world.room(door.to.room);
      if (!destination || !destination.doors.some((other) => other.id === door.to.door)) {
        findings.push(finding('invalid-door-reference', `Door "${door.id}" points to a missing room or door.`));
      }
    }
  }
}

export function inspectCriticalWorld(world) {
  const findings = [];
  checkFiniteActorState(world, new Set(world.rooms), findings);
  checkRegistration(world, findings);
  return findings;
}

export function inspectWorld(world) {
  const findings = inspectCriticalWorld(world);
  checkReservations(world, findings);
  checkPropOccupancy(world, findings);
  checkVoreOwnership(world, findings);
  checkItemsAndRemains(world, findings);
  checkFacilityState(world, findings);
  checkActorRelationships(world, findings);
  checkDoorLinks(world, findings);
  return findings;
}

export function summarizeResources(world) {
  const actors = actorsOf(world);
  const groundItems = world.rooms.reduce((sum, room) => sum + room.items.length, 0);
  const inventoryItems = actors.reduce((sum, actor) => sum + (actor.inventory?.length ?? 0) + (actor.item ? 1 : 0), 0);
  const particles = world.rooms.reduce((sum, room) => sum + world.particles.in(room).length, 0);
  const remains = world.rooms.reduce((sum, room) => sum + room.remains.length, 0) +
    actors.reduce((sum, actor) => sum + actor.vore.remains.length, 0);
  const reservations = actors.reduce((sum, actor) => sum + (actor.spot ? 1 : 0), 0);
  const elevatorPassengers = world.everyone().filter((actor) => world.isRiding(actor)).length;
  const levels = [...new Set(world.rooms.map((room) => world.level(room.level)).filter(Boolean))];
  const activeEvents = levels.reduce((sum, level) => sum + level.activeEvents.length, 0) +
    world.events.activeEvents.length;

  return {
    personnel: world.everyone().length,
    creatures: world.creatures.length,
    visibleCreatures: world.creatures.filter((creature) => creature.onCamera).length,
    elevatorPassengers,
    reservations,
    groundItems,
    inventoryItems,
    remains,
    particles,
    incidents: world.incidents.active.length,
    activeEvents,
  };
}

export { MAX_PARTICLES };
