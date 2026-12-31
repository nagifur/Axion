import assert from 'node:assert/strict';
import test from 'node:test';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { NEED_IDS, replenishNeed } from '../src/lib/sim/actors/needs.ts';
import { leaveFacility } from '../src/lib/sim/facility/transport.ts';
import { AGENT_ACTIVITIES } from '../src/lib/sim/actors/agentActivities.ts';
import { planNext } from '../src/lib/sim/actors/planning.ts';
import { wait } from '../src/lib/sim/actors/tasks.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadFacility, loadRoom } from '../src/lib/sim/rooms/roomLoader.ts';
import { postPoint } from '../src/lib/sim/facility/security.ts';
import { DEFAULT_SCHEDULE, SCHEDULE_OVERRIDES, scheduleAt, scheduleFor } from '../src/lib/sim/actors/schedule.ts';
import { World } from '../src/lib/sim/world.ts';
import { seededRandom, withRandomSource } from '../src/lib/sim/random.ts';
import { stepsTowardRooms, stepTowardRoom, wanderFloors, workstationRooms } from '../src/lib/sim/facility/routing.ts';
import { freeStandingSlots, planPropTrip, planWork, useStandingProp } from '../src/lib/sim/props/propUse.ts';
import { dropTarget, placeActor } from '../src/lib/sim/monitoring/agentDrag.ts';
import { PROP_TYPES } from '../src/lib/sim/props/propTypes.ts';
import { startConversation } from '../src/lib/sim/actors/conversation.ts';

const at = (hour, minute = 0) => new Date(2026, 0, 1, hour, minute);
const character = (accessLevel = '3', id = 'staff') => ({
  id, name: id, species: 'Human', scale: 1, accessLevel, weight: 1,
  behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
});
const makeRoom = (id, level, props = [], roomType) => new Room({
  id, name: id, camera: id, level, width: 120, height: 80,
  roomType,
  nav: { floor: Array.from({ length: 80 }, () => [0, 120]), exits: [] },
  props: [{ type: 'light', asset: 'light', x: 0, y: 0, w: 40, h: 17, flip: false }, ...props],
  links: {},
});
const floor = (id, level, roomType, props = []) => new Room({
  id, name: id, camera: id, level, roomType, width: 240, height: 160,
  nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [
    { id: 'elevator', kind: 'elevator', bounds: { x: 100, y: 15, w: 40, h: 40 },
      threshold: { x: 120, y: 67 }, base: { x: 120, y: 55 } },
  ] }, elevator: { shaft: 'staff', big: false },
  props: [{ type: 'light', asset: 'light', x: 0, y: 0, w: 40, h: 17, flip: false }, ...props], links: {},
});
const connect = (from, to) => {
  const door = {
    id: `to-${to.id}`, side: 'east', inside: { x: 100, y: 40 }, outside: { x: 119, y: 40 },
    to: { room: to.id, door: `to-${from.id}` },
  };
  from.doors.push(door);
  to.doors.push({
    id: `to-${from.id}`, side: 'west', inside: { x: 20, y: 40 }, outside: { x: 0, y: 40 },
    to: { room: from.id, door: door.id },
  });
  return door;
};

const workstation = (type = 'work_desk', x = 50) => ({
  type, asset: type, x, y: 5, w: 30, h: 25, flip: false, switchable: true, brokenLook: true,
});

function workplace(t, props = [workstation()]) {
  t.mock.method(Math, 'random', () => 0.5);
  let clock = at(9);
  const room = makeRoom('office', 1, props, 'work');
  const world = new World({ rooms: [room], roster: [], now: () => clock });
  world.arrive = () => undefined;
  const agent = world.spawn(character(), room, { x: 65, y: 65 });
  return { world, room, agent, prop: room.props[1], setTime: (date) => { clock = date; } };
}

test('a completed task can replace the remaining plan without ending itself twice', (t) => {
  const { world, agent } = workplace(t);
  let ended = 0;
  let cancelled = 0;
  const next = wait(30, 'New plan');
  agent.setPlan(world, [{
    activity: 'Finishing', interruptible: false,
    update: () => true,
    end(actor, world) {
      ended++;
      assert.equal(ended, 1, 'completion releases the task before calling its end hook');
      actor.setPlan(world, [next]);
    },
  }, {
    ...wait(30, 'Obsolete plan'),
    cancel() { cancelled++; },
  }]);
  agent.update(world, 0.1);
  assert.equal(ended, 1);
  assert.equal(cancelled, 1);
  agent.update(world, 0.1);
  assert.equal(agent.activity, 'New plan');
});

test('an interruption that cancels itself during start does not claim to be running', (t) => {
  const { world, agent } = workplace(t);
  agent.activity = 'Before interruption';
  agent.interrupt(world, {
    activity: 'Cancelled interruption', interruptible: false,
    start(actor, world) { actor.setPlan(world, []); },
    update() { assert.fail('a cancelled task must not update'); },
  });
  assert.equal(agent.activity, 'Before interruption');
});

test('workstations outrank idle activities and reserve distinct slots from approach through completion', (t) => {
  const { world, room, agent, prop } = workplace(t, [workstation(), workstation('work_panel', 85)]);
  const second = world.spawn(character('3', 'second'), room, agent);
  const third = world.spawn(character('3', 'third'), room, agent);
  agent.setPlan(world, withRandomSource(() => 0, () => planNext(agent, world)));
  assert.equal(freeStandingSlots(prop, room).length, 1, 'queuing does not reserve a slot');
  agent.update(world, 0.1);
  assert.equal(agent.activity, 'Working at a desk');
  assert.equal(agent.needsExertion, 'walking');
  assert.equal(prop.look, undefined, 'approaching does not show in-use artwork');
  assert.equal(freeStandingSlots(prop, room).length, 0);
  assert.deepEqual(agent.workHistory, [], 'reserving a workstation does not count as use');
  second.setPlan(world, planNext(second, world));
  second.update(world, 0.1);
  assert.equal(second.activity, 'Working at a panel');
  assert.equal(planWork(third, world), undefined, 'full stations do not queue overlapping workers');
  assert.ok(planNext(third, world).length, 'full stations retain ordinary planning');
  for (let i = 0; i < 50 && agent.needsExertion !== 'working'; i++) agent.update(world, 0.1);
  assert.equal(agent.needsExertion, 'working');
  assert.equal(agent.insideProp, undefined);
  assert.equal(agent.exposed, true);
  assert.equal(agent.facing, 'back');
  assert.equal(prop.look, 'occupied');
  assert.deepEqual(agent.workHistory, [prop]);
  agent.update(world, 44.9);
  assert.equal(freeStandingSlots(prop, room).length, 0, 'work lasts the configured duration after arrival');
  agent.update(world, 0.11);
  assert.equal(freeStandingSlots(prop, room).length, 1);
  assert.equal(prop.look, undefined);
});

test('workstations outrank a pending leisure prop trip, which survives a failed workstation search', (t) => {
  const { world, room, agent, prop } = workplace(t);
  const washroom = makeRoom('washroom', 1, [workstation('big_sink_f')]);
  connect(room, washroom);
  const leisure = { room: washroom, prop: washroom.props[1] };
  agent.propTrip = leisure;
  assert.equal(planNext(agent, world)[0].activity, 'Working at a desk');

  agent.propTrip = leisure;
  prop.break();
  assert.equal(planWork(agent, world), undefined);
  assert.equal(agent.propTrip, leisure, 'an unrelated leisure trip is kept for later');
});

test('workstations in non-work rooms on the work floor are used, like the Lab corridor panels', async (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const lab = makeRoom('lab', 1, [workstation()], 'work');
  const corridor = makeRoom('corridor', 1, [workstation('work_panel')], 'corridor');
  connect(lab, corridor);
  const world = new World({ rooms: [lab, corridor], roster: [], now: () => at(9) });
  const first = world.spawn(character('3', 'first'), lab, { x: 65, y: 65 });
  const second = world.spawn(character('3', 'second'), lab, { x: 65, y: 65 });
  first.setPlan(world, planNext(first, world));
  first.update(world, 0.1);
  assert.equal(first.activity, 'Working at a desk');
  assert.equal(planNext(second, world)[0].activity, 'Heading to the work panel',
    'a busy desk sends the next worker to the corridor panel instead of idle "Working"');

  const rooms = (await loadFacility()).map((data) => new Room(data));
  const facility = new World({ rooms, roster: [], now: () => at(9) });
  const hall = facility.room('level-3-lab-corridor');
  const panel = hall.props.find((prop) => prop.type === 'work_panel');
  const scientist = facility.spawn(character('3', 'scientist'), hall, panel.standPoint(hall));
  assert.equal(planWork(scientist, facility)?.[0].activity, 'Working at a panel');
});

/** Runs one agent for `seconds` and returns the stations it worked at, in order, without repeats. */
function stationsWorked(world, agent, seconds) {
  const visited = [];
  for (let elapsed = 0; elapsed < seconds; elapsed += 0.5) {
    agent.update(world, 0.5);
    const prop = agent.needsExertion === 'working' ? agent.workStint?.prop : undefined;
    if (prop && visited.at(-1) !== prop) visited.push(prop);
  }
  return visited;
}

test('after a stint, workers gradually use all available desks and panels', (t) => {
  const { world, room, agent } = workplace(t,
    [workstation('work_desk', 20), workstation('work_panel', 50), workstation('work_panel', 80)]);
  const [a, b, c] = room.props.slice(1);
  const order = withRandomSource(seededRandom(107), () => stationsWorked(world, agent, 1000));
  assert.ok(order.length >= 4, `moved between stations: ${order.map((prop) => prop.x)}`);
  assert.deepEqual(new Set(order), new Set([a, b, c]));
  assert.ok(order.some((prop, i) => i >= 2 && prop !== order[i - 2]), 'the worker does not stay in a two-station loop');
});

function sampleWork(world, agent, seed, draws = 600) {
  const counts = new Map();
  withRandomSource(seededRandom(seed), () => {
    for (let i = 0; i < draws; i++) {
      assert.ok(planWork(agent, world));
      const { prop } = agent.workTrip;
      counts.set(prop, (counts.get(prop) ?? 0) + 1);
    }
  });
  return counts;
}

function startWork(world, agent, prop) {
  Object.assign(agent, prop.standPoint(agent.room));
  agent.setPlan(world, [useStandingProp(prop)]);
  agent.update(world, 0.1);
  assert.equal(agent.needsExertion, 'working');
}

test('workstation histories are independent and break ties using simulation randomness', (t) => {
  const { world, room, agent, prop } = workplace(t, [workstation(), workstation('work_panel', 85)]);
  const panel = room.props[2];
  const colleague = world.spawn(character('3', 'colleague'), room, agent);
  startWork(world, agent, prop);
  agent.setPlan(world, []);
  startWork(world, colleague, panel);
  colleague.setPlan(world, []);
  assert.deepEqual(agent.workHistory, [prop]);
  assert.deepEqual(colleague.workHistory, [panel]);
  agent.workStint = colleague.workStint = undefined;
  assert.equal(planWork(agent, world)[0].activity, 'Working at a panel');
  assert.equal(planWork(colleague, world)[0].activity, 'Working at a desk');
  const newcomer = world.spawn(character('3', 'newcomer'), room, agent);
  assert.equal(withRandomSource(() => 0, () => planWork(newcomer, world))[0].activity, 'Working at a desk');
  assert.equal(withRandomSource(() => 0.99, () => planWork(newcomer, world))[0].activity, 'Working at a panel');
});

test('weighted choices strongly favor unused and older stations without locking in the oldest', (t) => {
  const { world, room, agent } = workplace(t,
    [workstation('work_desk', 20), workstation('work_panel', 50), workstation('work_panel', 80)]);
  const [older, recent, unused] = room.props.slice(1);
  startWork(world, agent, older);
  startWork(world, agent, recent);
  agent.setPlan(world, []);
  agent.workStint = undefined;
  const counts = sampleWork(world, agent, 1321, 1500);
  assert.ok(counts.get(recent) > 0);
  assert.ok(counts.get(older) > 1.5 * counts.get(recent));
  assert.ok(counts.get(unused) > 0.85 * 1500);
});

test('an unfinished stint resumes after repeated sessions and an interruption without duplicating history', (t) => {
  const { world, agent, room, prop } = workplace(t, [workstation(), workstation('work_panel', 85)]);
  startWork(world, agent, prop);
  const stint = agent.workStint;
  agent.update(world, 45);
  agent.setPlan(world, [wait(1, 'Talking')]);
  agent.update(world, 1);
  assert.deepEqual(stationsWorked(world, agent, 48), [prop]);
  assert.equal(agent.workStint, stint);
  assert.ok(stint.worked >= 90 && stint.worked < stint.limit, 'work time accumulates across sessions');
  assert.deepEqual(agent.workHistory, [prop]);
  assert.deepEqual(stationsWorked(world, agent, 60), [prop, room.props[2]], 'two free stations can alternate');
});

test('a worker whose stint is over steps away when every other station is taken, freeing theirs', (t) => {
  const { world, room, agent, prop } = workplace(t, [workstation(), workstation('work_panel', 85)]);
  const other = room.props[2];
  const colleague = world.spawn(character('3', 'colleague'), room, other.standPoint(room));
  colleague.setPlan(world, planWork(colleague, world, { room, prop: other }));
  colleague.update(world, 0.1);
  assert.equal(colleague.activity, 'Working at a panel');
  colleague.update = () => {};

  startWork(world, agent, prop);
  agent.setPlan(world, []);
  agent.workStint.worked = 999;
  assert.deepEqual(planWork(agent, world).map((task) => task.activity), ['Stepping away', 'Stretching'],
    'no other station is free, so the worker steps away');
  assert.equal(agent.workStint, undefined);
  const waiting = world.spawn(character('3', 'waiting'), room, { x: 65, y: 65 });
  assert.equal(planWork(waiting, world)?.[0].activity, 'Working at a desk', 'the freed desk goes to a colleague');

  assert.equal(planWork(agent, world)?.[0].activity, 'Working at a desk',
    'after stepping away the worker may return when their old station is the only free one');
  colleague.setPlan(world, []);
  const counts = sampleWork(world, agent, 42);
  assert.ok(counts.get(other) > 0.95 * 600, 'but strongly prefers another free station');
});

function startPlannedChat(world, agent) {
  const speaker = world.spawn({ ...character('3', 'speaker'), schedule: [] }, agent.room, { x: 24, y: 65 });
  const original = [...AGENT_ACTIVITIES];
  AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, {
    id: 'test-chat', weight: () => 1, build: () => startConversation(speaker, agent, world),
  });
  try {
    speaker.update(world, 0.1);
  } finally {
    AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, ...original);
  }
  assert.ok(agent.conversation);
  return speaker;
}

test('normal conversations release reservations and resume the same approach or reselect if claimed', (t) => {
  for (const ending of ['finished', 'cancelled by speaker', 'claimed']) {
    const { world, room, agent, prop } = workplace(t, [workstation(), workstation('work_panel', 85)]);
    agent.setPlan(world, planWork(agent, world, { room, prop }), true);
    agent.update(world, 0.1);
    assert.equal(freeStandingSlots(prop, room).length, 0);
    const target = agent.workTrip;
    const speaker = startPlannedChat(world, agent);
    assert.equal(agent.workTrip, target);
    assert.equal(freeStandingSlots(prop, room).length, 1);
    assert.deepEqual(agent.workHistory, []);
    if (ending === 'claimed') {
      const colleague = world.spawn(character('3', 'claimant'), room, agent);
      startWork(world, colleague, prop);
      assert.equal(freeStandingSlots(prop, room).length, 0);
    } else if (ending === 'cancelled by speaker') {
      speaker.setPlan(world, []);
      assert.equal(agent.workTrip, target);
    }
    for (let i = 0; i < 250 && agent.needsExertion !== 'working'; i++) {
      if (speaker.conversation) speaker.update(world, 0.1);
      agent.update(world, 0.1);
    }
    assert.deepEqual(agent.workHistory, [ending === 'claimed' ? room.props[2] : prop]);
  }
});

test('a conversation during work preserves accumulated stint time and history', (t) => {
  const { world, room, agent, prop } = workplace(t, [workstation(), workstation('work_panel', 85)]);
  startWork(world, agent, prop);
  agent.update(world, 12);
  const stint = agent.workStint;
  const speaker = startPlannedChat(world, agent);
  assert.equal(freeStandingSlots(prop, room).length, 1);
  assert.equal(stint.worked, 12);
  for (let i = 0; i < 250 && agent.needsExertion !== 'working'; i++) {
    if (speaker.conversation) speaker.update(world, 0.1);
    agent.update(world, 0.1);
  }
  assert.equal(agent.needsExertion, 'working');
  assert.equal(agent.workStint, stint);
  assert.equal(stint.worked, 12, 'conversation time does not count as work');
  assert.deepEqual(agent.workHistory, [prop]);
});

test('players can hold staff across a schedule boundary without keeping workstation reservations', (t) => {
  for (const [period, working] of [[at(10), true], [at(12), false], [at(17), true]]) {
    const { world, room, agent, prop, setTime } = workplace(t);
    if (working) startWork(world, agent, prop);
    else {
      agent.setPlan(world, planNext(agent, world), true);
      agent.update(world, 0.1);
      assert.equal(agent.workTrip?.prop, prop);
    }
    agent.held = true;
    const position = [agent.x, agent.y];
    world.update(0.1);
    assert.equal(freeStandingSlots(prop, room).length, 0, 'pick-up alone preserves a valid reservation');
    setTime(period);
    world.update(0.1);
    assert.equal(freeStandingSlots(prop, room).length, 1);
    assert.notEqual(prop.look, 'occupied');
    assert.equal(agent.workStint, undefined);
    assert.equal(agent.workTrip, undefined);
    assert.deepEqual(agent.workHistory, working ? [prop] : []);
    setTime(at(9));
    world.update(0.1);
    assert.equal(freeStandingSlots(prop, room).length, 1, 'held agents do not replan');
    assert.deepEqual([agent.x, agent.y], position);
    agent.held = false;
    assert.deepEqual(stationsWorked(world, agent, 5), [prop]);
  }
});

test('a lone workstation can be used again after the worker stretches', (t) => {
  const { world, room, agent, prop } = workplace(t);
  startWork(world, agent, prop);
  agent.workStint.worked = agent.workStint.limit;
  agent.setPlan(world, []);
  const activities = new Set();
  for (let i = 0; i < 250; i++) {
    agent.update(world, 0.5);
    activities.add(agent.activity);
    if (agent.activity === 'Stretching') assert.equal(freeStandingSlots(prop, room).length, 1);
    if (agent.needsExertion === 'working') break;
  }
  assert.ok(activities.has('Stepping away') && activities.has('Stretching'));
  assert.equal(agent.needsExertion, 'working');
  assert.deepEqual(agent.workHistory, [prop]);
});

test('schedule boundaries reset the stint even during other tasks, but keep history for the return', (t) => {
  const { world, room, agent, prop, setTime } = workplace(t, [workstation(), workstation('work_panel', 85)]);
  startWork(world, agent, prop);
  agent.setPlan(world, [wait(3, 'Taking a break')]);
  setTime(at(12));
  agent.update(world, 1);
  assert.equal(agent.workStint, undefined, 'lunch clears the stint');
  assert.deepEqual(agent.workHistory, [prop]);
  setTime(at(13));
  const panel = room.props[2];
  assert.deepEqual(stationsWorked(world, agent, 8), [panel]);
  assert.deepEqual(agent.workHistory, [panel, prop]);
  world.remove(agent, 'door');
  assert.deepEqual(agent.workHistory, []);
  assert.equal(agent.workStint, undefined);
});

test('a removed workstation is not retried and its replacement counts as a new instance', (t) => {
  const { world, room, agent, prop } = workplace(t);
  startWork(world, agent, prop);
  const original = prop.toData();
  for (let i = 0; i < 9; i++) {
    room.setProps([room.props[0], original]);
    const replacement = room.props[1];
    assert.notEqual(replacement, agent.workStint.prop);
    assert.deepEqual(stationsWorked(world, agent, 2), [replacement]);
    assert.equal(agent.workHistory[0], replacement);
    assert.notEqual(prop.look, 'occupied');
  }
  assert.equal(agent.workHistory.length, 8);
  assert.ok(!agent.workHistory.includes(prop));
});

test('scheduled prop use is capability-driven and supports multiple mirrored interaction slots', (t) => {
  PROP_TYPES.test_workstation = {
    asset: 'test_workstation', interactionSide: 'right',
    standingUse: { purpose: 'work', activity: 'Analyzing samples', positions: [0.2, 0.8], seconds: { min: 2, max: 2 } },
  };
  t.after(() => { delete PROP_TYPES.test_workstation; });
  const { world, room, agent, prop } = workplace(t, [{ ...workstation('test_workstation'), flip: true }]);
  const second = world.spawn(character('3', 'second'), room, agent);
  for (const user of [agent, second]) {
    user.setPlan(world, planNext(user, world));
    for (let i = 0; i < 50 && user.needsExertion !== 'working'; i++) user.update(world, 0.1);
    assert.equal(user.activity, 'Analyzing samples');
    assert.equal(user.needsExertion, 'working');
    assert.equal(user.facing, 'right');
  }
  assert.notDeepEqual([agent.x, agent.y], [second.x, second.y]);
  agent.setPlan(world, [wait(10, 'Interrupted')]);
  assert.equal(prop.look, 'occupied', 'one remaining user keeps the in-use look');
  second.setPlan(world, []);
  assert.equal(freeStandingSlots(prop, room).length, 2);
  assert.equal(prop.look, undefined);
});

test('workstation use and reservations stop at schedule boundaries and on equipment or actor changes', (t) => {
  for (const approach of [true, false]) {
    for (const ending of ['break', 'lunch', 'free', 'off', 'power', 'broken', 'removed', 'dead', 'cancelled']) {
      const { world, room, agent, prop, setTime } = workplace(t);
      if (!approach) Object.assign(agent, prop.standPoint(room));
      agent.setPlan(world, planNext(agent, world));
      agent.update(world, 0.01);
      assert.equal(freeStandingSlots(prop, room).length, 0, ending);
      if (ending === 'break') setTime(at(10));
      if (ending === 'lunch') setTime(at(12));
      if (ending === 'free') setTime(at(17));
      if (ending === 'off') prop.setOn(false);
      if (ending === 'power') prop.setPowerSource(() => 'backup');
      if (ending === 'broken') prop.break();
      if (ending === 'removed') room.setProps([]);
      if (ending === 'dead') agent.statuses.apply('dead');
      if (ending === 'cancelled') agent.setPlan(world, [wait(10, 'Interrupted')]);
      agent.update(world, 0.01);
      assert.notEqual(prop.look, 'occupied', `${ending}: releases active artwork`);
      prop.setOn(true);
      prop.setPowerSource(() => 'normal');
      prop.repair();
      if (ending !== 'removed') assert.equal(freeStandingSlots(prop, room).length, 1, `${ending}: releases slot`);
    }
  }
});

test('off-duty workstation drops leave the original task and position intact', (t) => {
  const { world, room, agent, prop, setTime } = workplace(t);
  setTime(at(12));
  agent.setPlan(world, [wait(30, 'Eating lunch')]);
  world.update(0.1);
  const original = { x: agent.x, y: agent.y };
  const target = dropTarget(world, agent, prop.bounds, null, prop);
  assert.equal(target.kind, 'invalid');
  assert.match(target.label, /not on workstation duty/);
  assert.equal(placeActor(world, agent, target), false);
  world.update(0.1);
  assert.deepEqual({ x: agent.x, y: agent.y }, original);
  assert.equal(agent.activity, 'Eating lunch');
  assert.equal(freeStandingSlots(prop, room).length, 1);
});

test('a queued workstation drop rechecks duty before claiming a slot', (t) => {
  const { world, room, agent, prop, setTime } = workplace(t);
  const target = dropTarget(world, agent, prop.bounds, null, prop);
  assert.equal(target.kind, 'prop');
  assert.equal(placeActor(world, agent, target), true);
  setTime(at(10));
  world.update(0.1);
  assert.notEqual(agent.activity, 'Working at a desk');
  assert.equal(freeStandingSlots(prop, room).length, 1);

  setTime(at(10, 15));
  assert.equal(placeActor(world, agent, dropTarget(world, agent, prop.bounds, null, prop)), true);
  world.update(0.1);
  assert.equal(prop.look, 'occupied', 'an on-duty drop still starts work');
});

test('workstations release when breaks start during shocks or interrupted work', (t) => {
  for (const interruption of ['shock', 'task']) {
    const { world, room, agent, prop, setTime } = workplace(t);
    const colleague = world.spawn({
      ...character('3', 'colleague'),
      schedule: [{ start: '08:00', end: '12:00', period: 'work' }],
    }, room, agent);
    colleague.setPlan(world, [wait(30, 'Waiting')]);
    Object.assign(agent, prop.standPoint(room));
    agent.setPlan(world, planWork(agent, world));
    world.update(0.1);
    assert.equal(prop.look, 'occupied');
    if (interruption === 'shock') agent.statuses.apply('shocked');
    else agent.interrupt(world, wait(2, 'Recovering'));
    world.update(0.1);
    assert.equal(freeStandingSlots(prop, room).length, 0, 'work can resume while still on duty');
    setTime(at(10));
    world.update(0.1);
    if (interruption === 'shock') assert.ok(agent.statuses.has('shocked'));
    else assert.equal(agent.activity, 'Recovering');
    assert.equal(prop.look, undefined);
    assert.equal(freeStandingSlots(prop, room).length, 1);
    assert.equal(planWork(colleague, world)?.[0].activity, 'Working at a desk');
  }
});

test('workstations respect work-room policy, reachability, schedules and ordinary prop trip exclusions', (t) => {
  const { world, room, agent, prop, setTime } = workplace(t);
  assert.equal(planPropTrip(agent, world), undefined, 'workstations are not leisure activities');
  assert.equal(planPropTrip(agent, world, { room, prop }), undefined);
  for (const date of [at(10), at(12), at(17)]) {
    setTime(date);
    agent.propTrip = { room, prop };
    assert.equal(planWork(agent, world, agent.propTrip), undefined);
    assert.equal(agent.propTrip, undefined, 'breaks abandon ongoing workstation trips');
  }
  setTime(at(9));
  agent.character.schedule = [{ start: '22:00', end: '06:00', period: 'work' }];
  assert.equal(planWork(agent, world), undefined, 'personal schedules override facility hours');
  setTime(at(23));
  assert.equal(planWork(agent, world)[0].activity, 'Working at a desk');
  delete agent.character.schedule;
  setTime(at(9));
  const impostor = world.spawn(character('3', 'fake'), room, agent, { id: 'fake' });
  assert.equal(planWork(impostor, world), undefined);
  agent.security = { post: room, relieved: false };
  assert.equal(planWork(agent, world), undefined);
  delete agent.security;
  room.canReach = () => false;
  assert.equal(planWork(agent, world), undefined, 'inaccessible stations do not produce broken plans');

  const lower = makeRoom('lower', 0, [workstation()], 'work');
  const restricted = makeRoom('restricted', 4, [workstation()], 'work');
  const eligible = makeRoom('eligible', 1, [], 'work');
  const policyWorld = new World({ rooms: [lower, restricted, eligible], roster: [], now: () => at(9) });
  const worker = policyWorld.spawn(character('3', 'policy'), lower, { x: 65, y: 65 });
  assert.equal(planWork(worker, policyWorld), undefined, 'no stealing lower-floor or restricted workstations');
});

test('workstation routing persists through doors and reselects an unavailable target', (t) => {
  const { room: office, prop } = workplace(t);
  const hall = makeRoom('hall', 1);
  const annex = makeRoom('annex', 1, [workstation('work_panel')], 'work');
  connect(hall, office);
  connect(office, annex);
  const world = new World({ rooms: [hall, office, annex], roster: [], now: () => at(9) });
  world.arrive = () => undefined;
  const worker = world.spawn(character(), hall, { x: 60, y: 40 });
  worker.setPlan(world, planNext(worker, world), true);
  assert.equal(worker.propTrip.prop, prop);
  prop.break();
  for (let i = 0; i < 800 && worker.needsExertion !== 'working'; i++) world.update(0.1);
  assert.equal(worker.room, annex);
  assert.equal(worker.needsExertion, 'working');
  assert.equal(annex.props[1].look, 'occupied');
  assert.deepEqual(worker.workHistory, [annex.props[1]], 'a failed trip does not count as use');
  assert.equal(worker.propTrip, undefined);
});

test('workers favor unused local stations, then prefer a nearby workroom over a distant one', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const room = floor('office', 1, 'work', [workstation('work_desk', 20), workstation('work_panel', 55)]);
  const prop = room.props[1];
  const near = makeRoom('near', 1, [workstation('work_panel')], 'work');
  const far = makeRoom('far', 1, [workstation()], 'work');
  const upstairs = floor('upstairs', 2, 'work', [workstation()]);
  const disconnected = makeRoom('disconnected', 1, [workstation()], 'work');
  const restricted = makeRoom('restricted', 1, [workstation()], 'work');
  connect(room, near);
  connect(near, far);
  connect(room, restricted);
  t.mock.method(restricted, 'allowsEntry', () => false);
  const world = new World({ rooms: [far, near, room, upstairs, disconnected, restricted], roster: [], now: () => at(9) });
  const worker = world.spawn(character('Admin'), room, { x: 65, y: 65 });
  startWork(world, worker, prop);
  worker.setPlan(world, []);
  worker.workStint.worked = worker.workStint.limit;
  const fresh = sampleWork(world, worker, 206, 1500);
  assert.ok(fresh.get(room.props[2]) > 0.75 * 1500, 'an unused local panel is preferred');
  assert.ok(fresh.get(near.props[1]) > 0.08 * 1500, 'nearby exploration still happens');
  assert.ok(fresh.get(far.props[1]) < 0.65 * fresh.get(near.props[1]));
  assert.ok(fresh.get(upstairs.props[1]) > 0 && fresh.get(upstairs.props[1]) < 0.25 * fresh.get(far.props[1]));
  assert.ok(!fresh.has(disconnected.props[1]) && !fresh.has(restricted.props[1]));
  startWork(world, worker, room.props[2]);
  worker.setPlan(world, []);
  worker.workStint.worked = worker.workStint.limit;
  const recent = sampleWork(world, worker, 206);
  assert.ok(recent.get(near.props[1]) > recent.get(prop), 'a nearby unused station usually beats a recently used local one');
  const blockedPoint = near.props[1].standPoint(near);
  const canReach = near.canReach.bind(near);
  t.mock.method(near, 'canReach', (from, to, ghost) =>
    !(to.x === blockedPoint.x && to.y === blockedPoint.y) && canReach(from, to, ghost));
  assert.ok(!sampleWork(world, worker, 206).has(near.props[1]), 'a reachable entrance is not enough');
});

test('a workstation trip does not reroll when a better station becomes available on the way', (t) => {
  const { room: office } = workplace(t);
  const hall = makeRoom('hall', 1);
  const lobby = makeRoom('lobby', 1, [workstation('work_panel')], 'work');
  const detour = makeRoom('detour', 1, [workstation('work_panel')], 'work');
  connect(lobby, hall);
  connect(hall, office);
  connect(hall, detour);
  lobby.props[1].setOn(false);
  detour.props[1].setOn(false);
  const world = new World({ rooms: [lobby, hall, office, detour], roster: [], now: () => at(9) });
  world.arrive = () => undefined;
  const worker = world.spawn(character(), lobby, { x: 65, y: 65 });
  worker.setPlan(world, planNext(worker, world), true);
  const target = worker.workTrip;
  assert.equal(target.room, office);
  worker.interrupt(world, wait(1, 'Taking a moment'));
  lobby.props[1].setOn(true);
  detour.props[1].setOn(true);
  for (let i = 0; i < 800 && worker.needsExertion !== 'working'; i++) world.update(0.1);
  assert.equal(worker.room, office);
  assert.deepEqual(worker.workHistory, [target.prop]);
});

test('urgent needs and maintenance preempt workstations and release their reservations', (t) => {
  const { world, room, agent } = workplace(t);
  const dispenser = workstation('vending_machine', 5);
  room.setProps([...room.props.map((placed) => placed.toData()), dispenser]);
  const station = room.props[1];
  agent.setPlan(world, planNext(agent, world), true);
  agent.update(world, 0.1);
  assert.equal(freeStandingSlots(station, room).length, 0);
  agent.stats.thirst.current = 1;
  world.update(1);
  assert.equal(agent.meetingNeeds, true);
  assert.equal(freeStandingSlots(station, room).length, 1);
  assert.equal(agent.workTrip?.prop, station, 'a needs detour retains the workstation destination');
  assert.deepEqual(agent.workHistory, [], 'an interrupted approach has not used the station');
  agent.setPlan(world, []);
  replenishNeed(agent, 'thirst', agent.stats.thirst.max);
  agent.character.position = 'Maintenance';
  room.props[2].break();
  const repair = planNext(agent, world);
  assert.match(repair[0].activity, /^Going to repair/);
  agent.setPlan(world, repair);
  assert.equal(station.look, undefined);
});

test('workstation trips survive elevator travel and abandon their destination when the shift ends', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const lobby = floor('lobby', 0, 'entrance');
  const office = floor('office', 1, 'work', [workstation('work_panel')]);
  let clock = at(9);
  const world = new World({ rooms: [lobby, office], roster: [], now: () => clock });
  world.arrive = () => undefined;
  const worker = world.spawn(character(), lobby, { x: 60, y: 100 });
  for (let i = 0; i < 1500 && worker.needsExertion !== 'working'; i++) world.update(0.1);
  assert.equal(worker.room, office);
  assert.equal(worker.needsExertion, 'working');
  assert.equal(office.props[1].look, 'occupied');
  worker.setPlan(world, []);
  worker.room = lobby;
  Object.assign(worker, { x: 60, y: 100 });
  assert.equal(planWork(worker, world)[0].activity, 'Heading to the elevator');
  assert.equal(worker.propTrip.prop, office.props[1]);
  clock = at(17);
  assert.notEqual(planNext(worker, world)[0].activity, 'Working at a panel');
  assert.equal(worker.propTrip, undefined);
});

test('an off-camera rider forgets a workstation destination when a scheduled break starts', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  let clock = at(9);
  const lobby = floor('lobby', 0, 'entrance');
  const office = floor('office', 1, 'work', [workstation()]);
  const world = new World({ rooms: [lobby, office], roster: [], now: () => clock });
  const worker = world.spawn(character(), lobby, { x: 60, y: 100 });
  assert.ok(planWork(worker, world));
  world.elevatorDeparted(worker, office);
  assert.equal(worker.workTrip?.room, office);
  clock = at(10);
  world.update(0.1);
  assert.ok(world.isRiding(worker));
  assert.equal(worker.workTrip, undefined);
  assert.deepEqual(worker.workHistory, []);
});

test('staff use stations in multiple authored lab workrooms while local alternatives remain available', async (t) => {
  const facility = await loadFacility();
  const rooms = facility.filter(({ id }) => id === 'level-3-lab-corridor' || id.startsWith('level-3-lab-0'))
    .map((data) => new Room(data));
  const world = new World({ rooms, roster: [], now: () => at(9) });
  world.arrive = () => undefined;
  const corridor = world.room('level-3-lab-corridor');
  assert.ok(corridor.props.filter((prop) => prop.type === 'work_panel').length >= 2);
  const agent = world.spawn(character(), corridor, corridor.doors.find((door) => door.to?.room === 'level-3-lab-01').inside);
  const visits = [];
  withRandomSource(seededRandom(64), () => {
    for (let i = 0; i < 5000 && visits.length < 10; i++) {
      for (const need of NEED_IDS) replenishNeed(agent, need, agent.stats[need].max);
      world.update(0.5);
      if (agent.needsExertion !== 'working') continue;
      const { room, prop } = agent.workStint;
      assert.match(room.id, /^level-3-lab-(?:0[1-9]|corridor)$/);
      assert.equal(prop.type, room === corridor ? 'work_panel' : 'work_desk');
      assert.equal(prop.look, 'occupied');
      if (visits.at(-1)?.prop !== prop) visits.push({ room, prop });
    }
  });
  const labs = visits.map(({ room }) => room.id);
  assert.equal(visits.length, 10);
  const fromCorridor = labs.slice(1).filter((_, i) => labs[i] === corridor.id);
  assert.ok(fromCorridor.includes(corridor.id), 'sometimes rotates between the corridor panels');
  assert.ok(fromCorridor.some((room) => room !== corridor.id), 'sometimes leaves for a lab even with another local panel');
  t.diagnostic(`Lab visits: ${labs.map((id) => id.replace('level-3-lab-', '')).join(' → ')}`);
});

test('a visiting technician reaches Level 1, uses all eight racks and varies their long-run rotation', async (t) => {
  const rooms = (await loadFacility()).map((data) => new Room(data));
  const world = new World({ rooms, roster: [], now: () => at(9) });
  const start = world.room('level-4-gallery');
  const room = world.room('level-1-server-room-a1');
  const racks = room.props.filter((prop) => prop.type === 'server_rack');
  assert.equal(racks.length, 8);
  world.arrive = () => undefined;
  withRandomSource(seededRandom(421), () => {
    const tech = world.spawn({ ...character('4'), position: 'Technician ' }, start, start.elevator.front);
    const order = [];
    const otherStations = [];
    let lastStation;
    for (let i = 0; i < 8000 && order.length < 15; i++) {
      for (const need of NEED_IDS) replenishNeed(tech, need, tech.stats[need].max);
      world.update(0.5);
      if (tech.needsExertion !== 'working' || !tech.workStint || tech.workStint.prop === lastStation) continue;
      const { prop, limit } = tech.workStint;
      lastStation = prop;
      if (tech.room !== room) {
        otherStations.push(prop);
        continue;
      }
      assert.equal(tech.activity, 'Checking a server rack');
      assert.ok(limit >= 60 && limit <= 180, 'racks have normal timed stints');
      order.push(prop);
    }
    assert.equal(order.length, 15);
    assert.ok(otherStations.length <= 6, `most work stays at the racks (${otherStations.length} other stations)`);
    assert.deepEqual(new Set(order), new Set(racks));
    const indices = order.map((prop) => racks.indexOf(prop));
    assert.ok(indices.slice(8).some((rack, i) => rack !== indices[i]), 'the initial rotation does not repeat');
    assert.ok(order.filter((prop, i) => i >= 2 && prop === order[i - 2]).length <= 4, 'rarely doubles back');
    t.diagnostic(`Rack visits (zero-based): ${indices.slice(0, 8).join(' → ')} | ${indices.slice(8).join(' → ')}`);
    const last = order.at(-1);
    assert.equal(freeStandingSlots(last, room).length, 0);
    world.level(1).startEvent('blackout');
    world.update(0.1);
    assert.equal(last.look, 'off');
    assert.notEqual(tech.needsExertion, 'working');
  });
});

test('visiting technicians skip unavailable racks and cannot claim unrelated desks or bypass clearance', (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const room = makeRoom('servers', 1, [workstation('work_desk'), workstation('server_rack', 15),
    workstation('server_rack', 45), workstation('server_rack', 75)], 'work');
  const world = new World({ rooms: [room, makeRoom('upstairs', 2, [], 'work')], roster: [], now: () => at(9) });
  const tech = world.spawn({ ...character('2'), position: 'Technician' }, room, { x: 65, y: 65 });
  const [, , first, broken, last] = room.props;
  broken.break();
  const order = stationsWorked(world, tech, 170);
  assert.equal(order.length, 2);
  assert.deepEqual(new Set(order), new Set([first, last]));
  tech.workStint.worked = tech.workStint.limit;
  tech.setPlan(world, []);
  first.setOn(false);
  last.setOn(false);
  assert.equal(planWork(tech, world)[0].activity, 'Stepping away');
  assert.equal(planWork(tech, world), undefined);
  first.setOn(true);
  tech.character.accessLevel = '0';
  assert.equal(planWork(tech, world), undefined);
  tech.character.accessLevel = '2';
  tech.character.position = 'Researcher';
  assert.equal(planWork(tech, world), undefined);
});

test('a world keeps its initial room membership when the caller changes its room list', () => {
  const office = makeRoom('office', 1);
  const rooms = [office];
  const world = new World({ rooms, roster: [] });
  const annex = makeRoom('annex', 2);
  rooms.splice(0, 1, annex);
  assert.equal(world.room(office.id), office);
  assert.equal(world.room(annex.id), undefined);
  assert.ok(world.level(office.level));
  assert.equal(world.level(annex.level), undefined);
});

test('arrival draws exclude riders and recent departures, but not genuine staff represented only by a disguise', (t) => {
  const from = makeRoom('from', 1);
  const to = makeRoom('to', 2);
  const roster = ['rider', 'leaver', 'disguised', 'available'].map((id) => character('3', id));
  const [rider, leaver, disguised, available] = roster;
  const world = new World({ rooms: [from, to], roster });
  const at = { x: 60, y: 40 };
  world.elevatorDeparted(world.spawn(rider, from, at), to);
  world.remove(world.spawn(leaver, from, at), 'door');
  world.spawn(disguised, from, at, { id: 'impostor' });

  const random = t.mock.method(Math, 'random', () => 0);
  assert.equal(world.pickArrival(), disguised);
  random.mock.mockImplementation(() => 0.99);
  assert.equal(world.pickArrival(), available);
  assert.equal(random.mock.callCount(), 2);
  world.spawn(disguised, from, at);
  assert.equal(world.pickArrival(), available, 'the next draw sees the new genuine arrival');
});

test('activity definitions can replace ordinary planning without overriding security priority', async (t) => {
  const original = [...AGENT_ACTIVITIES];
  t.after(() => AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, ...original));
  const room = new Room(await loadRoom('level-3-main-entrance'));
  const world = new World({ rooms: [room], roster: [], now: () => at(9) });
  const agent = world.spawn(character(), room, room.elevator.front);
  let builds = 0;
  AGENT_ACTIVITIES.splice(0, AGENT_ACTIVITIES.length, {
    id: 'custom-task',
    weight: ({ working }) => working ? 1 : 0,
    build: ({ agent: selected }) => {
      assert.equal(selected, agent);
      builds++;
      return [wait(4, 'Custom work')];
    },
  });
  assert.equal(planNext(agent, world)[0].activity, 'Custom work');
  world.now = () => at(18);
  assert.equal(planNext(agent, world)[0].activity, 'Standing around', 'zero-weight activities are not built');
  world.now = () => at(9);
  agent.security = { post: room, relieved: false };
  assert.notEqual(planNext(agent, world)[0].activity, 'Custom work');
  assert.equal(builds, 1);
});

test('shared routine covers work, exact break boundaries, lunch, and free time', () => {
  for (const [hour, minute, expected] of [
    [0, 0, 'free'], [7, 59, 'free'], [8, 0, 'work'], [9, 59, 'work'],
    [10, 0, 'break'], [10, 14, 'break'], [10, 15, 'work'],
    [11, 59, 'work'], [12, 0, 'lunch'], [12, 59, 'lunch'], [13, 0, 'work'],
    [15, 0, 'break'], [15, 14, 'break'], [15, 15, 'work'],
    [16, 59, 'work'], [17, 0, 'free'], [23, 59, 'free'],
  ]) assert.equal(scheduleAt(DEFAULT_SCHEDULE, at(hour, minute)), expected, `${hour}:${minute}`);
});

test('custom schedules cross midnight and first matching block takes priority', () => {
  const schedule = [
    { start: '02:00', end: '02:15', period: 'break' },
    { start: '22:00', end: '06:00', period: 'work' },
  ];
  for (const hour of [22, 23, 0, 1, 3, 5]) assert.equal(scheduleAt(schedule, at(hour)), 'work');
  assert.equal(scheduleAt(schedule, at(2)), 'break');
  assert.equal(scheduleAt(schedule, at(2, 15)), 'work');
  assert.equal(scheduleAt(schedule, at(6)), 'free');
  assert.equal(scheduleAt([], at(9)), 'free');
});

test('per-character overrides replace the shared routine without affecting others', (t) => {
  t.after(() => { delete SCHEDULE_OVERRIDES.staff; });
  SCHEDULE_OVERRIDES.staff = [{ start: '22:00', end: '06:00', period: 'work' }];
  assert.equal(scheduleFor(character(), at(9)), 'free');
  assert.equal(scheduleFor(character(), at(23)), 'work');
  assert.equal(scheduleFor(character('3', 'other'), at(9)), 'work');
  assert.equal(scheduleFor(character('3', 'constructor'), at(9)), 'work');
});

test('schedule mistakes fail explicitly, including mistakes in unmatched blocks', () => {
  for (const time of ['8:00', '24:00', '12:60', '-1:00', 'noon']) {
    assert.throws(() => scheduleAt([{ start: time, end: '17:00', period: 'work' }], at(23)), /Invalid schedule time/);
    assert.throws(() => scheduleAt([{ start: '08:00', end: time, period: 'work' }], at(23)), /Invalid schedule time/);
  }
  assert.throws(() => scheduleAt([{ start: '08:00', end: '08:00', period: 'work' }], at(9)), /nonzero duration/);
  assert.throws(() => scheduleAt(DEFAULT_SCHEDULE, new Date(NaN)), /invalid date/);
});

test('each elevator has its own generated watch, even with no roster and across shift changes', async (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  let clock = at(12, 30);
  const world = new World({ rooms: (await loadFacility()).map((data) => new Room(data)), roster: [], now: () => clock });
  const posts = world.rooms.filter((room) => room.elevator);
  world.populate();
  world.populate();
  const firstWatch = world.agents.filter((agent) => agent.security);
  const badges = firstWatch.map((guard) => guard.character.employeeID);
  assert.equal(new Set(badges).size, posts.length);
  assert.equal(firstWatch.length, posts.length, 'populating twice does not double-post guards');
  assert.equal(world.targetPopulation(), 0);
  assert.equal(world.presentCount(), 0);
  for (const room of posts) {
    const [guard] = world.agentsIn(room).filter((agent) => agent.security);
    assert.equal(guard.security.post, room);
    assert.ok(room.canReach(room.elevator.front, guard));
    assert.ok(Math.hypot(guard.x - room.elevator.front.x, guard.y - room.elevator.front.y) <= room.elevator.w / 2 + 12);
    assert.equal(guard.character.href, undefined);
    assert.ok(guard.hasAccessCard(room.level));
    assert.equal(scheduleFor(guard.character, clock), 'work', 'on watch through the ordinary staff lunch');
  }
  const positions = firstWatch.map(({ x, y }) => [x, y]);
  for (let i = 0; i < 100; i++) world.update(0.2);
  assert.deepEqual(firstWatch.map(({ x, y }) => [x, y]), positions, 'guards stand watch rather than wandering');

  for (const hour of [18, 0, 6]) {
    clock = at(hour);
    for (let i = 0; i < 1500; i++) world.update(0.2);
    for (const room of posts) {
      const onPost = world.everyone().filter((agent) => !agent.removed && agent.security?.post === room && !agent.security.relieved);
      assert.equal(onPost.length, 1, 'the relieved guard left and exactly one remains');
      assert.equal(scheduleFor(onPost[0].character, clock), 'work');
      assert.ok(!badges.includes(onPost[0].character.employeeID));
    }
  }
  assert.ok(firstWatch.every((guard) => guard.removed));
});

for (const roomId of ['level-0-main-entrance', 'level-0-lookout']) {
  for (const jump of [false, true]) {
    test(`replacement guards arrive and walk to post in ${roomId} after a ${jump ? 'debug time jump' : 'live shift boundary'}`, async (t) => {
      t.mock.method(Math, 'random', () => 0.5);
      let clock = jump ? at(8) : at(17, 59);
      const rooms = (await loadFacility()).map((data) => new Room(data));
      const world = new World({ rooms, roster: [], now: () => clock });
      const room = world.room(roomId);
      const mainEntrance = world.room('level-0-main-entrance');
      world.staffSecurityPost(room, true);
      world.reception.initialize();
      const outgoing = world.agents.find((agent) => agent.security);
      const tickUntil = (predicate) => {
        for (let i = 0; i < 600 && !predicate(); i++) world.update(0.1);
        assert.ok(predicate(), 'guard did not complete the expected transition');
      };
      tickUntil(() => outgoing.activity === 'Guarding the elevator' && !outgoing.busy);
      clock = at(18);
      if (jump) outgoing.setPlan(world, []);
      tickUntil(() => world.agents.some((agent) => agent !== outgoing && agent.security?.post === room));
      const incoming = world.agents.find((agent) => agent !== outgoing && agent.security?.post === room);
      assert.equal(incoming.receptionCheckIn, 'pending', 'security replacements enter through reception before taking post');
      assert.equal(incoming.room, mainEntrance, 'the replacement enters through the configured facility entrance');
      assert.equal(incoming.alpha, 0);
      assert.ok(world.staffSecurityPost(room) === incoming, 'a queued arrival prevents duplicate dispatch');
      assert.equal(outgoing.security.relieved, false, 'the incumbent covers the post during check-in');
      tickUntil(() => incoming.receptionCheckIn === 'checked-in' && incoming.room === room && incoming.activity === 'Guarding the elevator');
      const point = postPoint(room);
      assert.ok(Math.hypot(incoming.x - point.x, incoming.y - point.y) <= 1);
      tickUntil(() => outgoing.removed);
      assert.deepEqual(world.agents.filter((agent) => agent.security), [incoming]);
      assert.ok(outgoing.removed);
    });
  }
}

test('a guard who dies away from the post is replaced through reception while their body stays', async (t) => {
  t.mock.method(Math, 'random', () => 0.5);
  const rooms = (await loadFacility()).map((data) => new Room(data));
  const world = new World({ rooms, roster: [], now: () => at(12) });
  const post = world.room('level-3-main-entrance');
  const hall = world.room('level-3-heavy-containment-room');
  const mainEntrance = world.room('level-0-main-entrance');
  world.staffSecurityPost(post, true);
  world.reception.initialize();
  const [guard] = world.agentsIn(post);
  guard.room = hall;
  Object.assign(guard, hall.nearestWalkable(guard));
  guard.stats.hp.current = 0;

  world.update(0.1);
  const replacement = world.agents.find((agent) => agent !== guard && agent.security?.post === post);
  assert.ok(replacement, 'the vacant post gets a replacement without waiting for a shift change');
  assert.equal(guard.security.relieved, true);
  assert.notEqual(replacement.character.employeeID, guard.character.employeeID);
  assert.equal(replacement.security.post, post);
  assert.equal(replacement.room, mainEntrance, 'security replacement enters through the designated entrance');
  assert.equal(replacement.receptionCheckIn, 'pending');

  for (let i = 0; i < 4000 && (replacement.activity !== 'Guarding the elevator' || replacement.room !== post); i++) world.update(0.1);
  assert.equal(replacement.activity, 'Guarding the elevator');
  assert.deepEqual(world.agentsIn(post), [replacement], 'only one replacement is sent');
  assert.deepEqual(world.agentsIn(hall), [guard], 'replacement does not remove the body');
  assert.equal(guard.activity, 'Dead');
});

test('a guard travelling between floors still owns their security post', async () => {
  const rooms = (await loadFacility()).map((data) => new Room(data));
  const world = new World({ rooms, roster: [], now: () => at(12) });
  const post = world.room('level-0-main-entrance');
  const destination = world.elevatorStops(post)[0];
  assert.ok(destination);
  const guard = world.staffSecurityPost(post, true);
  world.elevatorDeparted(guard, destination);

  assert.equal(world.isRiding(guard), true);
  assert.equal(world.agents.includes(guard), false);
  assert.equal(world.staffSecurityPost(post), guard);
  assert.equal(guard.security.relieved, false);
  assert.deepEqual(world.everyone().filter((agent) => agent.security?.post === post), [guard]);
});

test('work floors use available clearance levels, including unknown and Admin clearances', () => {
  const rooms = [makeRoom('surface', 0), makeRoom('one', 1), makeRoom('three', 3), makeRoom('five', 5)];
  const world = new World({ rooms, roster: [] });
  for (const [clearance, ids] of [
    ['0', ['surface']], ['2', ['one']], ['3', ['three']], ['99', ['five']],
    ['redacted', ['one']], [' admin ', rooms.map((room) => room.id)],
  ]) assert.deepEqual(world.workRooms(character(clearance)).map((room) => room.id), ids);
  assert.deepEqual(new World({ rooms: [rooms[2]], roster: [] }).workRooms(character('1')), []);
});

test('work routing finds multi-hop door and elevator routes without crossing restricted rooms', () => {
  const rooms = [makeRoom('surface', 0), makeRoom('corridor', 1), makeRoom('work', 3), makeRoom('restricted', 5)];
  const [surface, corridor, work, restricted] = rooms;
  const first = connect(surface, corridor);
  corridor.elevator = { shaft: 'staff' };
  work.elevator = { shaft: 'staff' };
  const world = new World({ rooms, roster: [] });
  assert.equal(world.stepTowardWork(character(), surface), first);
  assert.equal(world.stepTowardWork(character(), corridor), work);
  assert.equal(world.stepTowardWork(character(), work), undefined);
  assert.equal(world.stepTowardWork(character('Admin'), surface), undefined);
  corridor.elevator = undefined;
  connect(surface, restricted);
  connect(restricted, work);
  assert.equal(world.stepTowardWork(character(), surface), undefined, 'no clearance-safe route exists');
});

test('work plans mostly work locally, and strongly prefer returning from another floor', (t) => {
  const home = makeRoom('work', 3);
  const away = makeRoom('away', 1);
  connect(away, home);
  const world = new World({ rooms: [away, home], roster: [], now: () => at(9) });
  const random = t.mock.method(Math, 'random', () => 0);
  const agent = world.spawn(character(), home, { x: 20, y: 40 });
  world.time = 30;
  agent.arrivedAt = 30;
  const countPlans = (room, hour) => {
    agent.room = room;
    world.now = () => at(hour);
    let work = 0;
    let travel = 0;
    for (let i = 0; i < 1000; i++) {
      random.mock.mockImplementation(() => (i + 0.5) / 1000);
      const task = planNext(agent, world)[0];
      if (task.activity === 'Working') work++;
      if (task.activity === 'Heading to the work' || task.activity === 'Heading to the away') travel++;
    }
    return { work, travel };
  };
  assert.ok(countPlans(home, 9).work > 800, 'over 80% of local work plans choose a work task');
  assert.ok(countPlans(away, 9).travel > 800, 'over 80% of off-floor plans return toward work');
  assert.equal(countPlans(home, 18).work, 0, 'no work tasks during free time');
  assert.ok(countPlans(home, 18).travel > countPlans(home, 9).travel * 5, 'free time enables much more wandering');
});

test('chairs use schedule-specific activities and hold their reservation until the plan ends', (t) => {
  const chair = { type: 'chair', asset: 'chair', x: 50, y: 20, w: 25, h: 40, flip: false };
  const room = makeRoom('work', 3, [chair]);
  const world = new World({ rooms: [room], roster: [], now: () => at(9) });
  const agent = world.spawn(character(), room, { x: 20, y: 40 });
  t.mock.method(Math, 'random', () => 0.75);
  for (const [hour, expected] of [[9, 'Working at the table'], [10, 'Taking a break'], [12, 'Having lunch'], [18, 'Relaxing at the table']]) {
    world.now = () => at(hour);
    const tasks = planNext(agent, world);
    assert.equal(tasks[0].activity, 'Grabbing a chair');
    const spot = agent.spot;
    assert.ok(spot);
    assert.equal(world.freeSpot(room, 'chair'), undefined);
    agent.setPlan(world, tasks);
    agent.spot = spot;
    for (let i = 0; i < 600 && !agent.sitting; i++) agent.update(world, 0.1);
    assert.equal(agent.activity, expected);
    assert.equal(agent.sitting, true);
    agent.setPlan(world, []);
    assert.ok(world.freeSpot(room, 'chair'));
  }
});

test('period changes wait for the current plan; the next decision uses the new period', (t) => {
  const room = makeRoom('work', 3);
  let date = at(9, 59);
  const world = new World({ rooms: [room], roster: [], now: () => date });
  const agent = world.spawn(character(), room, { x: 20, y: 40 });
  t.mock.method(Math, 'random', () => 0.9);
  agent.update(world, 0);
  assert.equal(agent.activity, 'Working');
  date = at(10);
  agent.update(world, 1);
  assert.equal(agent.activity, 'Working');
  agent.update(world, 60);
  agent.update(world, 0);
  assert.equal(agent.activity, 'Taking a break');
});

test('initial population still favors work floors; arrivals use only designated doors', (t) => {
  const rooms = Array.from({ length: 4 }, (_, level) => makeRoom(`level-${level}`, level));
  for (const room of rooms) room.doors.push({
    id: 'outer', side: 'west', inside: { x: 20, y: 40 }, outside: { x: 0, y: 40 }, axionEntrance: room.level === 0,
  });
  const roster = Array.from({ length: 100 }, (_, i) => character('3', `staff-${i}`));
  const world = new World({ rooms, roster, now: () => at(9) });
  t.mock.method(Math, 'random', () => 0.5);
  world.populate();
  assert.ok(world.agents.length > 1);
  assert.ok(world.agents.every((agent) => agent.room.level === 3));
  for (const agent of world.agents) world.removeFromCamera(agent);
  assert.equal(world.arrive(roster[0]).room.level, 0);
  for (const agent of world.agents) world.removeFromCamera(agent);
  world.now = () => at(18);
  assert.equal(world.arrive(roster[0]).room.level, 0, 'arrival selection does not fall back to another room');
});

test('staff spend most of a simulated work period on their work floors in the real facility', async (t) => {
  const facility = await loadFacility();
  let seed = 12345;
  t.mock.method(Math, 'random', () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  });
  const workstationActivities = new Set(Object.values(PROP_TYPES)
    .filter((kind) => kind.standingUse?.purpose === 'work').map((kind) => kind.standingUse.activity));
  // Averaged over seeds so one random door accident that strands staff cannot decide the result.
  const occupancy = (hour) => [12345, 1, 2].reduce((sum, start) => sum + occupancyFrom(hour, start), 0) / 3;
  const occupancyFrom = (hour, start) => {
    seed = start;
    const roster = Array.from({ length: 18 }, (_, i) => ({
      ...character(String(i % 6), `staff-${i}`),
      behavior: { speed: 1, napChance: 0.08, clumsy: false, social: 0.4, ghost: false },
    }));
    const world = new World({ rooms: facility.map((data) => new Room(data)), roster, now: () => at(hour) });
    world.populate();
    let onWorkFloor = 0;
    let samples = 0;
    const workFloorRooms = new Map();
    for (let step = 0; step < 4500; step++) {
      world.update(0.2);
      if (world.time < 300) continue;
      for (const agent of world.agents) {
        if (agent.leaving || agent.security) continue;
        samples++;
        let rooms = workFloorRooms.get(agent);
        if (!rooms) {
          rooms = new Set(workstationRooms(world, agent.character));
          workFloorRooms.set(agent, rooms);
        }
        if (rooms.has(agent.room) || workstationActivities.has(agent.activity)) onWorkFloor++;
      }
    }
    assert.ok(samples > 10000, 'measure actual room occupancy after five minutes of warm-up');
    return onWorkFloor / samples;
  };
  const work = occupancy(9);
  const free = occupancy(18);
  assert.ok(work > 0.7, `work-floor occupancy ${(work * 100).toFixed(1)}% must exceed 70%`);
  assert.ok(work > free + 0.25, `work ${work.toFixed(2)} must exceed free-time ${free.toFixed(2)} by 25 points`);
});

test('impostors and emergency exits are not redirected to work floors', (t) => {
  const away = makeRoom('away', 1);
  const work = makeRoom('work', 3);
  connect(away, work);
  away.doors.push({ id: 'outer', side: 'west', inside: { x: 20, y: 40 }, outside: { x: 0, y: 40 } });
  const world = new World({ rooms: [away, work], roster: [], now: () => at(9) });
  t.mock.method(Math, 'random', () => 0.5);
  const impostor = new Agent(character(), away, { x: 20, y: 40 }, {});
  assert.notEqual(planNext(impostor, world)[0].activity, 'Working');
  assert.notEqual(planNext(impostor, world)[0].activity, 'Heading to the work');
  const staff = world.spawn(character(), away, impostor);
  const tasks = leaveFacility(staff, world, true);
  assert.equal(tasks[0].activity, 'Heading out');
  assert.equal(staff.leaving, true);
});

test('authored workplaces take precedence over neutral higher floors and still respect clearance', () => {
  const corridor = makeRoom('corridor', 3);
  const office = makeRoom('office', 1, [], 'work');
  const restricted = makeRoom('restricted', 5, [], 'work');
  const first = connect(corridor, office);
  connect(corridor, restricted);
  const world = new World({ rooms: [corridor, office, restricted], roster: [] });
  assert.deepEqual(world.workRooms(character()), [office]);
  assert.equal(world.stepTowardWork(character(), corridor), first);
  assert.deepEqual(world.workRooms(character('Admin')), [office, restricted]);
  assert.deepEqual(world.workRooms(character('5')), [restricted]);
});

test('batched routine routes preserve first-hop ties and exclude unreachable rooms', () => {
  const start = makeRoom('start', 1);
  const east = makeRoom('east', 1);
  const west = makeRoom('west', 1);
  const destination = makeRoom('destination', 1);
  const restricted = makeRoom('restricted', 5);
  const first = connect(start, east);
  const second = connect(start, west);
  connect(east, destination);
  connect(west, destination);
  connect(start, restricted);
  const world = new World({ rooms: [start, east, west, destination, restricted], roster: [] });
  const agent = world.spawn(character(), start, { x: 60, y: 40 });
  const targets = [destination, west, restricted];
  const routes = stepsTowardRooms(world, agent, targets);
  assert.deepEqual(targets.map((room) => routes.get(room)), [first, second, undefined]);
  assert.deepEqual(targets.map((room) => routes.get(room)), targets.map((room) => stepTowardRoom(world, agent, room)));
});

test('staff actually move between work, recreation, and dorms as their schedule changes', (t) => {
  t.mock.method(Math, 'random', seededRandom(12345));
  const office = makeRoom('office', 1, [], 'work');
  const corridor = makeRoom('hall', 1, [], 'corridor');
  const recreation = makeRoom('recreation', 1, [], 'recreation');
  const dorm = makeRoom('dorm', 1, [], 'dorm');
  dorm.assignOwner('staff');
  for (const room of [office, recreation, dorm]) connect(corridor, room);
  let date = at(9);
  const world = new World({ rooms: [office, corridor, recreation, dorm], roster: [], now: () => date });
  const agent = world.spawn(character(), corridor, { x: 20, y: 40 });
  let napped = false;
  for (const [hour, expected] of [[9, office], [10, recreation], [1, dorm]]) {
    date = at(hour);
    let present = 0;
    let samples = 0;
    for (let step = 0; step < 3000; step++) {
      world.update(0.2);
      if (hour === 1 && agent.room === dorm && agent.napping) napped = true;
      if (step < 600) continue;
      samples++;
      if (agent.room === expected) present++;
    }
    assert.ok(present / samples > 0.65,
      `${hour}:00: ${expected.name} occupancy ${(100 * present / samples).toFixed(1)}% must exceed 65%`);
  }
  assert.ok(napped, 'dorms reuse real napping even without a chair or bench');
  agent.setPlan(world, []);
  assert.equal(agent.napping, false, 'redirecting the agent wakes them normally');
});

test('room routines cannot route through restricted or disconnected rooms, or attract staff into cells', (t) => {
  t.mock.method(Math, 'random', seededRandom(42));
  const hall = makeRoom('hall', 1);
  const restricted = makeRoom('restricted', 5, [], 'recreation');
  const unreachable = makeRoom('unreachable', 1, [], 'recreation');
  const cell = makeRoom('cell', 1, [], 'recreation');
  cell.cell = { creatureId: null };
  connect(hall, restricted);
  connect(restricted, unreachable);
  connect(hall, cell);
  const world = new World({ rooms: [hall, restricted, unreachable, cell], roster: [], now: () => at(10) });
  const agent = world.spawn(character('1'), hall, { x: 20, y: 40 });
  for (let i = 0; i < 100; i++) {
    const task = planNext(agent, world)[0];
    assert.notEqual(task.activity, 'Heading to the restricted');
    assert.notEqual(task.activity, 'Heading to the cell');
  }
});

test('automatic population, arrivals, and fallback workplaces respect personal ownership', (t) => {
  t.mock.method(Math, 'random', () => 0.99);
  const hall = makeRoom('hall', 1);
  const dorm = makeRoom('dorm', 1, [], 'dorm');
  for (const room of [hall, dorm]) room.doors.push({
    id: 'outside', side: 'west', inside: { x: 20, y: 40 }, outside: { x: 0, y: 40 }, axionEntrance: true,
  });
  const roster = Array.from({ length: 10 }, (_, i) => character('1', `staff-${i}`));
  const world = new World({ rooms: [hall, dorm], roster, now: () => at(1) });
  world.populate();
  assert.ok(world.agents.length);
  assert.ok(world.agents.every((agent) => agent.room === hall), 'no initial occupants in unassigned dorms');
  assert.deepEqual(world.workRooms(roster[0]), [hall]);
  assert.equal(world.arrive(character()).room, hall);
  assert.throws(() => world.arriveByDoor(character(), dorm, dorm.outerDoors[0]), /cannot enter/);
  dorm.assignOwner('staff');
  assert.equal(world.arrive(character()).room, dorm, 'the owner can arrive at their room');
  assert.equal(world.arrive(character('Admin', 'visitor'), {}).room, hall, 'impostors cannot bypass ownership');
  assert.deepEqual(world.workRooms(character()), [hall, dorm]);
});

test('routes cannot bypass ownership through elevators or doorless passages', () => {
  const hall = makeRoom('hall', 0);
  const dorm = makeRoom('dorm', 1, [], 'dorm');
  const door = connect(hall, dorm);
  for (const room of [hall, dorm]) room.elevator = {
    shaft: 'personal', big: false, x: 40, y: 0, w: 40, h: 20,
    front: { x: 60, y: 40 }, inside: { x: 60, y: 10 }, thresholdY: 20,
  };
  const world = new World({ rooms: [hall, dorm], roster: [] });
  const agent = world.spawn(character(), hall, { x: 60, y: 40 });
  assert.equal(stepTowardRoom(world, agent, dorm), undefined);
  assert.deepEqual(wanderFloors(world, agent), []);
  dorm.assignOwner(agent.character.id);
  assert.equal(stepTowardRoom(world, agent, dorm), door);
  assert.deepEqual(wanderFloors(world, agent), [dorm]);
  dorm.assignOwner('other');
  assert.equal(stepTowardRoom(world, agent, dorm), undefined);
});

test('night-shift staff follow their own work schedule rather than sleeping in dorms', (t) => {
  t.mock.method(Math, 'random', () => 0);
  const dorm = makeRoom('dorm', 1, [], 'dorm');
  const office = makeRoom('office', 1, [], 'work');
  connect(dorm, office);
  const world = new World({ rooms: [dorm, office], roster: [], now: () => at(1) });
  const nightShift = { ...character(), schedule: [{ start: '22:00', end: '06:00', period: 'work' }] };
  const agent = world.spawn(nightShift, dorm, { x: 20, y: 40 });
  assert.equal(planNext(agent, world)[0].activity, 'Heading to the office');
});

test('arrivals use only designated entrances and do not fall back when blocked', (t) => {
  t.mock.method(Math, 'random', seededRandom(555));
  const office = makeRoom('office', 1, [], 'work');
  const entrance = makeRoom('entrance', 1, [], 'entrance');
  for (const room of [office, entrance]) room.doors.push({
    id: 'outside', side: 'west', inside: { x: 20, y: 40 }, outside: { x: 0, y: 40 }, axionEntrance: room === entrance,
  });
  const world = new World({ rooms: [office, entrance], roster: [], now: () => at(9) });
  let entered = 0;
  for (let i = 0; i < 1000; i++) {
    const agent = world.arrive(character());
    if (agent.room === entrance) entered++;
    world.removeFromCamera(agent);
  }
  assert.equal(entered, 1000, 'ordinary exterior doors are never selected for arrivals');
  const original = world.canUsePassage.bind(world);
  world.canUsePassage = (staff, door) => door !== entrance.outerDoors[0] && original(staff, door);
  assert.equal(world.arrive(character()), undefined);
});

test('normal departures seek entrance rooms, but emergencies take the nearest usable exit', () => {
  const office = makeRoom('office', 1, [], 'work');
  const entrance = makeRoom('entrance', 1, [], 'entrance');
  const first = connect(office, entrance);
  for (const room of [office, entrance]) room.doors.push({
    id: 'outside', side: 'west', inside: { x: 20, y: 40 }, outside: { x: 0, y: 40 },
  });
  const world = new World({ rooms: [office, entrance], roster: [] });
  const agent = world.spawn(character(), office, { x: 20, y: 40 });
  assert.equal(leaveFacility(agent, world)[0].passageDoor, first);
  assert.equal(leaveFacility(agent, world, true)[0].passageDoor, office.outerDoors[0]);
  entrance.doors.length = 0;
  assert.equal(leaveFacility(agent, world)[0].passageDoor, office.outerDoors[0], 'unreachable preferred exits never trap staff');
});
