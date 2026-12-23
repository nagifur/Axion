import assert from 'node:assert/strict';
import test from 'node:test';
import { findContainmentDoor } from '../../scripts/stress/disruptions.mjs';
import { parseArgs } from '../../scripts/stress/options.mjs';
import { runScenario } from '../../scripts/stress/runner.mjs';
import { personnelRoster } from '../../scripts/stress/rosters.mjs';
import { toSimCreature } from '../../src/lib/sim/actors/roster.ts';
import { canResetBreaker } from '../../src/lib/sim/facility/repairs.ts';
import { seededRandom, withRandomSource } from '../../src/lib/sim/random.ts';
import { Room } from '../../src/lib/sim/rooms/room.ts';
import { loadFacility } from '../../src/lib/sim/rooms/roomLoader.ts';
import { World } from '../../src/lib/sim/world.ts';

const facility = await loadFacility();
const NOW = () => new Date('2026-01-05T10:00:00Z');

function facilityWorld(creatureRoster = []) {
  return new World({ roster: [], creatureRoster, rooms: facility.map((data) => new Room(data)), now: NOW });
}

/** Breaks an ordinary prop beside a lone employee and reports whether they fixed it. */
function repairsBrokenProp(character, seconds) {
  return withRandomSource(seededRandom(7), () => {
    const world = facilityWorld();
    const room = world.rooms.find((candidate) => !candidate.cell && candidate.level <= 3 &&
      candidate.props.some((prop) => prop.kind.breakable && !prop.kind.gridRole && prop.standPoint(candidate)));
    const prop = room.props.find((candidate) => candidate.kind.breakable && !candidate.kind.gridRole && candidate.standPoint(room));
    world.spawn(character, room, room.randomFloorPoint());
    assert.ok(prop.break());
    for (let time = 0; time < seconds && prop.broken; time += 0.1) world.update(0.1);
    return !prop.broken;
  });
}

test('the representative roster includes staff the repair system treats as maintenance', () => {
  const world = facilityWorld();
  const room = world.rooms.find((candidate) => !candidate.cell);
  const maintenance = personnelRoster().filter((character) => character.position === 'Maintenance');
  assert.ok(maintenance.length > 0);
  for (const character of maintenance) {
    assert.ok(canResetBreaker(world.spawn(character, room, room.randomFloorPoint())));
  }
});

test('a stress-roster maintenance employee completes a repair job', () => {
  const technician = personnelRoster().find((character) => character.position === 'Maintenance');
  assert.ok(repairsBrokenProp(technician, 60));
  assert.equal(repairsBrokenProp({ ...technician, position: 'Maintenance technician' }, 60), false);
});

test('containment-door disruptions find the linked corridor-side cell flag', () => {
  const world = facilityWorld();
  const found = findContainmentDoor(world);
  assert.ok(found, 'expected an intact containment-cell door in the real facility');
  assert.ok(found.room.cell);
  assert.equal(found.state, world.passageDoorFor(found.door));
  assert.equal(found.state.broken, false);
  // The previous lookup required the cell flag on the cell room's own door.
  assert.equal(world.rooms.find((room) => room.cell && room.doors.some((door) => door.cell)), undefined);
});

test('containment-door disruptions prefer occupied cells and skip when every door is broken', () => {
  const creature = toSimCreature({
    id: 'stress-test-creature',
    data: { title: 'C-999', type: 'Creature', containmentClass: 'Containment', species: 'Lizard', nickname: 'C-999' },
  });
  withRandomSource(seededRandom(3), () => {
    const world = facilityWorld([creature]);
    world.populate();
    const resident = world.creatures.find((candidate) => candidate.contained);
    assert.ok(resident);
    const found = findContainmentDoor(world);
    assert.equal(found.occupant, resident);
    assert.equal(found.room, resident.home);

    for (const room of world.rooms.filter((candidate) => candidate.cell)) {
      for (const door of room.doors) world.passageDoorFor(door)?.break();
    }
    assert.equal(findContainmentDoor(world), undefined);
  });
});

test('the disruption scenario breaks a containment door when one is eligible', () => {
  const options = parseArgs(['--scenario=disruptions', '--seconds=60', '--disruption-interval=5']);
  const run = runScenario(facility, options, 11);
  const door = run.interventions.find(({ name }) => name === 'containment-door failure');
  assert.equal(door.status, 'triggered', JSON.stringify(door));
  assert.match(door.detail, /^Broke level-\d+-[\w-]+ \S+ door \((occupied by .+|unoccupied)\)\.$/);
  assert.deepEqual(run.failures, []);
});

test('runs shorter than the invariant interval still end with a full check', () => {
  const run = runScenario(facility, parseArgs(['--seconds=10']), 1);
  assert.deepEqual(run.failures, []);
  assert.equal(run.fullChecks, 1);
  assert.equal(run.finalFullCheck, 'final');
  assert.ok(run.performance.invariantCheckTotalMs > 0);
});

test('a periodic check on the last update is not repeated', () => {
  const run = runScenario(facility, parseArgs(['--seconds=20', '--invariant-interval=10']), 1);
  assert.equal(run.fullChecks, 2);
  assert.equal(run.finalFullCheck, 'periodic');
});

test('durations that are not multiples of the interval get a final check', () => {
  const run = runScenario(facility, parseArgs(['--seconds=25', '--invariant-interval=10']), 1);
  assert.equal(run.fullChecks, 3);
  assert.equal(run.finalFullCheck, 'final');
});

test('early failures keep their diagnostics and skip the final check', () => {
  const update = World.prototype.update;
  let calls = 0;
  World.prototype.update = function (dt) {
    if (++calls === 30) throw new Error('injected failure');
    return update.call(this, dt);
  };
  try {
    const run = runScenario(facility, parseArgs(['--seconds=10']), 1);
    assert.equal(run.fullChecks, 0);
    assert.equal(run.finalFullCheck, 'skipped');
    assert.equal(run.diagnostic.invariant, 'simulation-exception');
    assert.equal(run.diagnostic.updateNumber, 29);
  } finally {
    World.prototype.update = update;
  }
});
