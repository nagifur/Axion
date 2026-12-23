import assert from 'node:assert/strict';
import test from 'node:test';
import { startConversation } from '../src/lib/sim/actors/conversation.ts';
import { Creature } from '../src/lib/sim/actors/creature.ts';
import { ATTACK_CHANCE, ESCAPE_CHANCE } from '../src/lib/sim/actors/creatureTuning.ts';
import { planCreatureCare } from '../src/lib/sim/actors/creatureCare.ts';
import { CREATURE_CARE } from '../src/lib/sim/actors/creatureCareTuning.ts';
import { planNext } from '../src/lib/sim/actors/planning.ts';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { MORALE_BREAK, SATISFACTION, SATISFACTION_EVENTS, moodOf } from '../src/lib/sim/actors/satisfaction.ts';
import { wait } from '../src/lib/sim/actors/tasks.ts';
import { REFILL_SECONDS } from '../src/lib/sim/facility/repairs.ts';
import { Item, itemActions } from '../src/lib/sim/items/item.ts';
import { useItem } from '../src/lib/sim/items/itemTasks.ts';
import { planWork } from '../src/lib/sim/props/propUse.ts';
import { seededRandom, setRandomSource } from '../src/lib/sim/random.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadFacility } from '../src/lib/sim/rooms/roomLoader.ts';
import { World } from '../src/lib/sim/world.ts';

const staff = (position = 'Researcher', { id = position, traits = [], stats } = {}) => toSimCharacter({ id, data: {
  title: id, position, species: 'Human', height: '1.7 m', accessLevel: 3, employeeID: 1,
  positiveTraits: traits, negativeTraits: [], vorePreference: ['None'], stats,
} });
const beast = (id, containmentClass = 'Safe') => toSimCreature({ id, data: {
  title: id, nickname: id, containmentClass, type: 'Creature', species: 'Lizard', vorePreference: ['None'],
} });
const flat = (props = [], extra = {}) => new Room({
  id: 'room', name: 'Room', camera: 'room', level: 3, width: 240, height: 160, roomType: 'work',
  nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props, links: {}, ...extra,
});
const placed = (type, x) => ({ type, asset: type, x, y: 20, w: 40, h: 40, flip: false });

function fixture(t, room = flat()) {
  setRandomSource(seededRandom(42));
  t.after(() => setRandomSource(null));
  const world = new World({ rooms: [room], roster: [], creatureRoster: [], now: () => new Date(2026, 0, 1, 9) });
  world.arrive = () => undefined;
  const logs = [];
  world.hooks.log = (text) => logs.push(text);
  return { world, room, logs };
}
function standing(world, room, character = staff(), at = { x: 60, y: 100 }) {
  const agent = world.spawn(character, room, at);
  agent.setPlan(world, [wait(1e6, 'Standing')]);
  return agent;
}
function resident(world, room, at, id = 'beast', containmentClass) {
  const creature = new Creature(beast(id, containmentClass), room);
  creature.reposition(room, at);
  world.creatures.push(creature);
  return creature;
}
const setSatisfaction = (actor, fraction) => {
  const pool = actor.stats.satisfaction;
  pool.current = pool.max * fraction;
};
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('the unhappy status starts low, holds until a real recovery, and is reported once each way', (t) => {
  const { world, room, logs } = fixture(t);
  const agent = standing(world, room, staff('Researcher', { stats: { satisfaction: 200 } }));
  assert.equal(moodOf(agent), 'satisfied');
  setSatisfaction(agent, SATISFACTION.unhappyAt + 0.05);
  world.update(0.1);
  assert.equal(moodOf(agent), 'content');
  setSatisfaction(agent, SATISFACTION.unhappyAt);
  world.update(0.1);
  assert.equal(moodOf(agent), 'unhappy');
  setSatisfaction(agent, SATISFACTION.recoverAt - 0.05);
  for (let i = 0; i < 10; i++) world.update(0.1);
  assert.equal(moodOf(agent), 'unhappy', 'climbing just past the threshold is not a recovery');
  setSatisfaction(agent, SATISFACTION.recoverAt + 0.05);
  world.update(0.1);
  assert.equal(moodOf(agent), 'content');
  assert.equal(logs.filter((text) => text.includes('is unhappy')).length, 1);
  assert.equal(logs.filter((text) => text.includes('feeling better')).length, 1);
});

test('applying or removing the status by hand moves the pool, so the next update keeps it', (t) => {
  const { world, room } = fixture(t);
  const agent = standing(world, room);
  agent.statuses.apply('unhappy');
  world.update(0.1);
  assert.equal(moodOf(agent), 'unhappy');
  agent.statuses.remove('unhappy');
  world.update(0.1);
  assert.equal(moodOf(agent), 'content');
});

test('mood decides whether an open cell door tempts a creature, in every containment class', async (t) => {
  t.after(() => setRandomSource(null));
  const data = await loadFacility();
  const bolts = (containmentClass, satisfaction, roll) => {
    setRandomSource(seededRandom(1));
    const world = new World({ rooms: data.map((room) => new Room(room)), roster: [], creatureRoster: [beast('runner', containmentClass)] });
    const [creature] = world.creatures;
    const door = creature.home.doors[0];
    setSatisfaction(creature, satisfaction);
    world.update(0.01);
    world.passageDoorFor(door).open = 1;
    setRandomSource(() => roll);
    creature.update(world, 0.1);
    return creature.activity === 'Escaping the cell';
  };
  for (const [name, tier] of [['Class M', 'maximum'], ['Class C', 'containment'], ['Class S', 'safe']]) {
    const base = ESCAPE_CHANCE[tier];
    assert.equal(bolts(name, 0.5, base * 0.95), true, `${name}: content keeps the base chance`);
    assert.equal(bolts(name, 0.5, base * 1.05), false, `${name}: content keeps the base chance`);
    assert.equal(bolts(name, 1, base * 0.15), false, `${name}: satisfied is several times less likely`);
    assert.equal(bolts(name, 1, 0), true, `${name}: satisfied is not a guarantee`);
    assert.equal(bolts(name, 0.1, base * 1.5), true, `${name}: unhappy is more likely`);
  }
  assert.equal(bolts('Class M', 1, 0.045), false);
  assert.equal(bolts('Class M', 1, 0.035), true, 'even when satisfied, Class M remains the likeliest to bolt');
  assert.equal(bolts('Class C', 1, 0.03), false);
});

test('provided creatures lose satisfaction slower than hungry ones, and care restores it', (t) => {
  const { world, room } = fixture(t, flat([], { containmentCell: true }));
  const { safe } = ATTACK_CHANCE;
  ATTACK_CHANCE.safe = 0;
  t.after(() => { ATTACK_CHANCE.safe = safe; });
  const fed = resident(world, room, { x: 60, y: 100 }, 'fed');
  const hungry = resident(world, room, { x: 180, y: 100 }, 'hungry');
  hungry.stats.hunger.current = 20;
  for (let i = 0; i < 600; i++) world.update(0.1);
  assert.ok(fed.stats.satisfaction.current > hungry.stats.satisfaction.current + 3);

  setSatisfaction(fed, 0.6);
  setSatisfaction(hungry, 0.2);
  world.update(0.1);
  const caretaker = world.spawn(staff('Caretaker'), room, { x: 62, y: 100 });
  setSatisfaction(caretaker, 0.5);
  assert.equal(planCreatureCare(caretaker, world)[0].careTarget, hungry, 'the unhappy resident comes first, though farther');
  for (let i = 0; i < 1500 && moodOf(hungry) === 'unhappy'; i++) world.update(0.1);
  assert.equal(moodOf(hungry), 'content', 'repeated care cheers it up');
  assert.ok(caretaker.stats.satisfaction.current > 50, 'and is rewarding work');
});

test('unhappy residents are due another visit sooner', (t) => {
  const { world, room, logs } = fixture(t, flat([], { containmentCell: true }));
  const creature = resident(world, room, { x: 60, y: 100 });
  const caretaker = world.spawn(staff('Caretaker'), room, { x: 62, y: 100 });
  for (let i = 0; i < 300 && !logs.some((text) => text.includes('socialized with')); i++) world.update(0.1);
  caretaker.setPlan(world, [wait(1e6, 'Standing')]);
  world.time += CREATURE_CARE.unhappyVisitInterval;
  assert.equal(planCreatureCare(caretaker, world), undefined, 'a happy resident is left in peace');
  world.time += CREATURE_CARE.searchSeconds;
  creature.statuses.apply('unhappy');
  assert.equal(planCreatureCare(caretaker, world)?.[0].careTarget, creature);
});

test('finished chats lift both people, sociable ones more; abandoned chats lift nobody', (t) => {
  const { world, room } = fixture(t);
  const friendly = standing(world, room, staff('A', { traits: ['Friendly'] }), { x: 60, y: 100 });
  const shy = standing(world, room, staff('B', { traits: ['Shy'] }), { x: 84, y: 100 });
  setSatisfaction(friendly, 0.5);
  setSatisfaction(shy, 0.5);
  startConversation(friendly, shy, world, true);
  friendly.update(world, 1);
  shy.setPlan(world, []);
  assert.deepEqual([friendly, shy].map(({ stats }) => stats.satisfaction.current), [50, 50]);

  startConversation(friendly, shy, world, true);
  for (let i = 0; i < 130 && friendly.conversation; i++) friendly.update(world, 0.1);
  assert.equal(friendly.conversation, undefined);
  near(friendly.stats.satisfaction.current, 50 + 100 * SATISFACTION_EVENTS.chat * 1.3);
  near(shy.stats.satisfaction.current, 50 + 100 * SATISFACTION_EVENTS.chat * 0.6);
});

test('snacks and naps cheer staff up; frights and falls do not', (t) => {
  const { world, room } = fixture(t);
  const change = (act) => {
    const agent = standing(world, room);
    setSatisfaction(agent, 0.5);
    act(agent);
    const { current } = agent.stats.satisfaction;
    world.remove(agent, 'test');
    return current - 50;
  };
  const snack = change((agent) => {
    const can = Item.create('can');
    agent.receiveItem(can);
    const [action] = itemActions(can);
    agent.setPlan(world, [useItem(action), wait(10, 'Waiting')]);
    agent.update(world, action.seconds);
  });
  near(snack, 8);
  const nap = change((agent) => {
    agent.statuses.apply('napping', 40);
    for (let i = 0; i < 300; i++) world.update(0.1);
  });
  assert.ok(nap > 10, `a 30-second nap gained ${nap}`);
  const fright = change((agent) => {
    agent.statuses.apply('scared');
    agent.statuses.apply('scared');
  });
  near(fright, -10);
});

test('unhappy staff break what they use more often and service equipment slower', (t) => {
  const { world, room } = fixture(t, flat([placed('creature_feeder', 40), placed('vending_machine', 150)], { containmentCell: true }));
  const [feeder, machine] = room.props;
  const agent = standing(world, room);
  setRandomSource(() => 0.03);
  assert.equal(machine.breakOnUse(agent.statuses.breakChanceMultiplier), false);
  agent.statuses.apply('unhappy');
  assert.equal(machine.breakOnUse(agent.statuses.breakChanceMultiplier), true);
  world.remove(agent, 'test');
  machine.repair();

  const refillTime = (mood) => {
    while (!feeder.empty) feeder.takeCreatureServing();
    const caretaker = world.spawn(staff('Caretaker'), room, feeder.standPoint(room));
    if (mood) caretaker.statuses.apply(mood);
    const start = world.time;
    while (feeder.empty && world.time - start < 60) world.update(0.1);
    world.remove(caretaker, 'test');
    return world.time - start;
  };
  const usual = refillTime();
  const slow = refillTime('unhappy');
  assert.ok(usual >= REFILL_SECONDS && usual < REFILL_SECONDS + 1);
  assert.ok(slow > usual * 1.5, `${slow}s vs ${usual}s`);
});

test('unhappy staff skip desk work for a while, then return to it, until they cheer up', (t) => {
  const { world, room } = fixture(t, flat([placed('light', 20), { ...placed('work_desk', 100), switchable: true }]));
  const agent = standing(world, room);
  assert.ok(planWork(agent, world), 'a content worker takes the free desk');
  agent.statuses.apply('unhappy');
  assert.equal(planWork(agent, world), undefined);
  assert.notEqual(planNext(agent, world)[0].activity, 'Working at a desk');
  world.time += MORALE_BREAK.breakSeconds;
  assert.ok(planWork(agent, world), 'the job still gets some of their time');
  world.time += MORALE_BREAK.workSeconds;
  assert.equal(planWork(agent, world), undefined);
  agent.statuses.remove('unhappy');
  assert.ok(planWork(agent, world), 'recovery ends the break at once');
});

test('satisfied creatures seldom attack, and Class M stays the most dangerous', (t) => {
  const attacks = (containmentClass, satisfaction, roll) => {
    const { world, room } = fixture(t);
    standing(world, room);
    const creature = resident(world, room, { x: 180, y: 100 }, 'beast', containmentClass);
    setSatisfaction(creature, satisfaction);
    world.update(0);
    setRandomSource(() => roll);
    creature.update(world, 1);
    return creature.activity.startsWith('Attacking');
  };
  for (const [name, tier] of [['Class M', 'maximum'], ['Class C', 'containment'], ['Class S', 'safe']]) {
    const base = ATTACK_CHANCE[tier];
    for (const mood of [0.5, 0.1]) {
      assert.equal(attacks(name, mood, base * 0.95), true, `${name} at ${mood} keeps the base chance`);
      assert.equal(attacks(name, mood, base * 1.05), false, `${name} at ${mood} keeps the base chance`);
    }
    assert.equal(attacks(name, 1, base * 0.2), false, `${name}: satisfied is at least five times less likely`);
    assert.equal(attacks(name, 1, 0), true, `${name}: satisfied is not a guarantee`);
  }
  assert.equal(attacks('Class M', 1, 0.01), true);
  assert.equal(attacks('Class C', 1, 0.01), false);
});
