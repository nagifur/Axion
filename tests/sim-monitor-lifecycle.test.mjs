import assert from 'node:assert/strict';
import test from 'node:test';
import { EventListeners } from '../src/lib/sim/monitoring/monitorDom.ts';
import { bindDebugPanel } from '../src/lib/sim/monitoring/monitorDebug.ts';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { Creature } from '../src/lib/sim/actors/creature.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { toSimCreature } from '../src/lib/sim/actors/roster.ts';

test('disposing and remounting monitor listeners does not duplicate handlers', () => {
  const target = new EventTarget();
  let calls = 0;
  const dispatch = () => target.dispatchEvent(new Event('tick'));

  const firstMount = new EventListeners();
  firstMount.listen(target, 'tick', () => calls++);
  dispatch();
  assert.equal(calls, 1);
  firstMount.dispose();
  dispatch();
  assert.equal(calls, 1);

  const secondMount = new EventListeners();
  secondMount.listen(target, 'tick', () => calls++);
  dispatch();
  assert.equal(calls, 2);
  secondMount.dispose();
});

function debugPanel(selected) {
  const panel = new EventTarget();
  panel.querySelector = () => null;
  let action;
  panel.closest = () => ({ dataset: { debug: action } });
  const logs = [];
  const listeners = new EventListeners();
  bindDebugPanel(panel, {
    world: { level: () => ({}) },
    currentRoom: () => ({ level: 1 }),
    selected,
    log: (text, tone) => logs.push({ text, tone }),
  }, listeners);
  return {
    logs,
    dispose: () => listeners.dispose(),
    click(id) {
      action = id;
      panel.dispatchEvent(new Event('click'));
    },
  };
}

test('debug hunger/thirst buttons lower selected agents and creatures, clamp at zero and apply depletion effects while paused', () => {
  const room = new Room({
    id: 'test', name: 'Test', camera: 'test', level: 1, width: 240, height: 160,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props: [], links: {},
  });
  const agent = new Agent({ name: 'Staff', scale: 1, behavior: { speed: 1 } }, room, { x: 100, y: 100 });
  const creature = new Creature(toSimCreature({ id: 'creature', data: {
    title: 'Creature', nickname: 'Creature', species: 'Lizard', type: 'Creature', containmentClass: 'Safe',
  } }), room);
  for (const actor of [agent, creature]) {
    actor.stats.hunger.current = 35;
    actor.stats.thirst.current = 10;
    const { click, logs, dispose } = debugPanel(() => actor);
    click('hunger');
    assert.equal(actor.stats.hunger.current, 15);
    assert.equal(actor.stats.thirst.current, 10);
    assert.equal(actor.statuses.has('starving'), false);
    click('hunger');
    assert.equal(actor.stats.hunger.current, 0);
    assert.equal(actor.statuses.has('starving'), true);
    click('thirst');
    assert.equal(actor.stats.thirst.current, 0);
    assert.equal(actor.statuses.has('dehydrated'), true);
    assert.equal(actor.stats.hp.current, actor.stats.hp.max, 'buttons do not advance simulation damage');
    assert.match(logs.at(-1).text, /lost 10 thirst \(0 \/ 100\)/);
    dispose();
  }
});

test('debug need buttons warn when no actor is selected', () => {
  const { click, logs, dispose } = debugPanel(() => null);
  click('hunger');
  click('thirst');
  assert.deepEqual(logs, [
    { text: 'Debug: select someone on the feed first.', tone: 'warn' },
    { text: 'Debug: select someone on the feed first.', tone: 'warn' },
  ]);
  dispose();
});
