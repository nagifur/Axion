import assert from 'node:assert/strict';
import test from 'node:test';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { unavailableCharacterStats } from '../src/lib/sim/monitoring/characterData.ts';
import { MonitorFile } from '../src/lib/sim/monitoring/monitorFile.ts';
import { replenishNeed, syncNeedStatus } from '../src/lib/sim/actors/needs.ts';
import { recoverStamina, spendStamina } from '../src/lib/sim/actors/stats.ts';
import {
  readVitals, statusBadges, trailFraction, VitalsHud, TRAIL_HOLD_MS, TRAIL_CATCH_UP_PER_SECOND,
} from '../src/lib/sim/monitoring/monitorVitals.ts';
import { STATUS_EFFECTS, STATUS_POLARITIES } from '../src/lib/sim/actors/statusEffects.ts';

const room = { id: 'room', camera: 'CAM 1', width: 400, height: 200 };
const makeAgent = (name, stats) => new Agent({ name, tint: '#abc', scale: 1, behavior: { speed: 1 }, stats }, room, { x: 200, y: 120 });

/** Minimal DOM: enough element behaviour for the HUD, plus control over running animations. */
function fakeDocument(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  const running = { animations: [] };
  const createElement = () => {
    const node = {
      children: [], attributes: new Map(), properties: new Map(), classes: new Set(),
      textContent: '', hidden: false, offsetWidth: 0, parent: null,
      style: { setProperty(name, value) { node.properties.set(name, value); } },
      classList: {
        toggle(name, enabled) { if (enabled) node.classes.add(name); else node.classes.delete(name); },
        contains: (name) => node.classes.has(name),
      },
      append(...children) {
        for (const child of children) child.parent = node;
        node.children.push(...children);
      },
      replaceChildren(...children) {
        node.children = [];
        node.append(...children);
      },
      remove() {
        if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node);
        node.parent = null;
      },
      setAttribute(name, value) { node.attributes.set(name, value); },
      getAttribute(name) { return node.attributes.get(name) ?? null; },
      getAnimations: () => running.animations,
    };
    return node;
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement, createTextNode: (text) => ({ textContent: text }) },
  });
  return running;
}

function setup(t) {
  const running = fakeDocument(t);
  const root = document.createElement('div');
  const world = { isRiding: () => false, everyone: () => [], creatures: [], rooms: [room] };
  const hud = new VitalsHud(root, world);
  const [permanentList, statusList] = root.children.slice(2);
  return { running, root, hud, permanentList, statusList };
}

test('health bar shifts green to orange to red, and mana only shows for magic users', () => {
  const agent = makeAgent('Tester', { hp: 100 });
  const health = () => readVitals(agent)[0];
  assert.equal(health().tier.color, '#4dff7c');
  agent.stats.hp.current = 59;
  assert.equal(health().tier.color, '#ffa23a');
  agent.stats.hp.current = 29;
  assert.equal(health().tier.color, '#ff4552');
  assert.equal(health().tier.critical, true);

  const mage = makeAgent('Mage', { magic: 40 });
  mage.stats.magic.current = 10;
  const mana = readVitals(mage).find(({ definition }) => definition.stat === 'magic');
  assert.equal(mana.fraction, 0.25);
});

test('the file and HUD share outage masking and restore current readings without stale fills', (t) => {
  const { root, hud, statusList } = setup(t);
  const agent = new Agent({
    id: 'monitor-record', name: 'Tester', tint: '#abc', scale: 1, behavior: { speed: 1 },
    accessLevel: '1', traits: [], stats: { hp: 100 },
  }, room, { x: 200, y: 120 });
  const world = { everyone: () => [], now: () => new Date(2026, 0, 1, 12), reception: { checkInStatus: () => null }, vore: { consumed: new Set() } };
  const node = document.createElement('div');
  const file = new MonitorFile(node, world, () => {});
  const render = (online, now) => {
    const unavailable = unavailableCharacterStats(agent.character.id, { online, total: 8 });
    file.render(agent, room, unavailable);
    hud.render(agent, room, now, unavailable);
  };
  const stats = () => node.children[1];
  const value = (label) => stats().children.find((row) => row.children[0].textContent === label).children[1].textContent;
  const meters = () => root.children[1].children;

  render(8, 0);
  const rows = stats();
  const [originalHealth] = meters();
  assert.equal(value('HP'), '100 / 100');
  assert.equal(value('Magic'), 'None');
  render(4, 16);
  assert.equal(rows.children.filter((row) => row.children[1].textContent === '???').length, 3);
  render(0, 32);
  assert.equal(stats(), rows, 'outages do not rebuild the selected file');
  const masked = () => meters().map((meter) => meter.getAttribute('aria-label'));
  assert.deepEqual(masked(), ['Health: ???'], 'an outage does not bring up bars that are normally hidden');
  const [hidden] = meters();
  assert.match(hidden.className, /\bis-major is-unavailable\b/, 'a masked bar keeps its size');
  assert.deepEqual([hidden.textContent, hidden.children.length, hidden.getAttribute('aria-valuenow')], ['', 0, null]);
  spendStamina(agent, 1);
  render(0, 40);
  assert.deepEqual(masked(), ['Health: ???', 'Stamina: ???'], 'a spent pool still shows up, masked');
  recoverStamina(agent.stats, 10);

  agent.stats.hp.current = 38;
  agent.statuses.apply('scared');
  render(0, 48);
  assert.equal(value('HP'), '???');
  assert.equal(statusList.children[0].getAttribute('data-status'), 'scared');

  render(8, 64);
  assert.equal(value('HP'), '38 / 100');
  assert.equal(value('Magic'), 'None');
  assert.deepEqual(meters().map((meter) => meter.getAttribute('data-stat')), ['hp']);
  const [health] = meters();
  assert.notEqual(health, originalHealth);
  assert.equal(health.getAttribute('aria-valuenow'), '38');
  assert.equal(health.children[0].style.width, '38.0%');
});

test('the selected actor HUD shows urgent needs as status rows instead of meters', (t) => {
  const { root, hud, permanentList, statusList } = setup(t);
  const agent = makeAgent('Tester');
  const statusIds = () => statusList.children.map((row) => row.getAttribute('data-status'));
  hud.render(agent, room, 0);
  assert.deepEqual(statusIds(), []);

  agent.stats.hunger.current = 20;
  agent.stats.thirst.current = 0;
  syncNeedStatus(agent, 'hunger');
  syncNeedStatus(agent, 'thirst');
  hud.render(agent, room, 16);
  assert.deepEqual(root.children[1].children.map((bar) => bar.getAttribute('data-stat')), ['hp']);
  assert.deepEqual(statusIds(), ['hungry', 'dehydrated']);
  assert.deepEqual(permanentList.children, []);

  replenishNeed(agent, 'hunger', 100);
  replenishNeed(agent, 'thirst', 10);
  hud.render(agent, room, 32);
  assert.deepEqual(statusIds(), ['thirsty']);
});

test('stamina appears when spent, stays during recharge, and hides at full without resetting the health trail', (t) => {
  const { root, hud } = setup(t);
  const agent = makeAgent('Tester', { hp: 100, stamina: 100, magic: 40 });
  const meters = () => root.children[1].children.map((bar) => bar.getAttribute('data-stat'));
  hud.render(agent, room, 0);
  assert.deepEqual(meters(), ['hp', 'magic']);
  const [health] = root.children[1].children;

  agent.stats.hp.current = 80;
  spendStamina(agent, 1);
  hud.render(agent, room, 16);
  assert.deepEqual(meters(), ['hp', 'stamina', 'magic']);
  assert.equal(health.children[0].style.width, '100.0%');
  assert.equal(root.children[1].children[0], health);

  recoverStamina(agent.stats, 1);
  hud.render(agent, room, 32);
  assert.equal(root.children[1].children[1].getAttribute('aria-valuenow'), '94');

  recoverStamina(agent.stats, 1);
  hud.render(agent, room, 48);
  assert.deepEqual(meters(), ['hp', 'magic']);
  assert.equal(root.children[1].children[0], health);
});

test('the damage trail holds after a drop, then catches up without passing the fill', () => {
  assert.equal(trailFraction(0.5, 0.8, 0, 16), 0.8, 'healing moves the trail up at once');
  assert.equal(trailFraction(1, 0.4, TRAIL_HOLD_MS - 1, 16), 1, 'fresh damage stays visible');
  const step = trailFraction(1, 0.4, TRAIL_HOLD_MS, 100);
  assert.ok(Math.abs(step - (1 - TRAIL_CATCH_UP_PER_SECOND * 0.1)) < 1e-9);
  assert.equal(trailFraction(0.41, 0.4, TRAIL_HOLD_MS, 100), 0.4);
});

test('status badges carry polarity and time left, skip hidden effects, and fall back to polarity colours', (t) => {
  t.after(() => { delete STATUS_EFFECTS['test-boost']; });
  STATUS_EFFECTS['test-boost'] = { label: 'Boost', polarity: 'positive', targets: ['agent'], duration: 4 };
  const agent = makeAgent('Tester');
  agent.statuses.apply('test-boost');
  agent.statuses.update({}, 1);
  agent.statuses.apply('bones');
  assert.equal(agent.dead, true, 'becoming remains kills');
  assert.deepEqual(statusBadges(agent.statuses.active).map(({ id }) => id), ['test-boost', 'bones'], 'bones replaces Dead');
  const [boost, bones] = statusBadges(agent.statuses.active);
  assert.equal(boost.polarity, 'positive');
  assert.equal(boost.color, STATUS_POLARITIES.positive.color);
  assert.equal(boost.timeLeft, 0.75);
  assert.deepEqual([boost.permanent, bones.permanent, bones.timeLeft], [false, true, null]);
});

test('status rows slide out, slide back when reapplied, and reset for a new selection', async (t) => {
  const { running, root, hud, statusList } = setup(t);
  const agent = makeAgent('Tester');
  agent.statuses.apply('scared');
  hud.render(agent, room, 0);
  assert.equal(root.classes.has('is-shown'), true);
  const [row] = statusList.children;
  assert.equal(row.getAttribute('data-polarity'), 'negative');
  assert.equal(row.properties.get('--polarity-color'), STATUS_POLARITIES.negative.color);

  let finish;
  running.animations = [{ animationName: 'monitor-vitals-status-out', finished: new Promise((resolve) => { finish = resolve; }) }];
  agent.statuses.remove('scared');
  hud.render(agent, room, 16);
  assert.equal(row.classes.has('is-leaving'), true);
  assert.deepEqual(statusList.children, [row], 'the row stays while it slides out');
  agent.statuses.apply('scared');
  hud.render(agent, room, 32);
  assert.equal(row.classes.has('is-leaving'), false, 'a reapplied effect reuses its row');
  finish();
  await Promise.resolve();
  assert.deepEqual(statusList.children, [row], 'the cancelled slide-out does not remove it');

  running.animations = [];
  agent.statuses.remove('scared');
  hud.render(agent, room, 48);
  assert.deepEqual(statusList.children, [], 'without animations the row goes at once');

  agent.statuses.apply('scared');
  hud.render(agent, room, 64);
  const other = makeAgent('Other');
  other.statuses.apply('exhausted');
  hud.render(other, room, 80);
  assert.deepEqual(statusList.children.map((node) => node.getAttribute('data-status')), ['exhausted']);

  hud.render(null, room, 96);
  assert.equal(root.classes.has('is-shown'), false);
  assert.equal(statusList.children.length, 1, 'the last actor stays visible while the panel slides away');
});

test('permanent effects get their own tagged group above the ones that pass', (t) => {
  const { hud, permanentList, statusList } = setup(t);
  const agent = makeAgent('Tester');
  agent.statuses.apply('scared');
  hud.render(agent, room, 0);
  agent.statuses.apply('dead');
  hud.render(agent, room, 16);
  assert.deepEqual(permanentList.children.map((node) => node.getAttribute('data-status')), ['dead']);
  assert.deepEqual(statusList.children.map((node) => node.getAttribute('data-status')), ['scared']);
  const [dead] = permanentList.children;
  assert.match(dead.className, /\bis-permanent\b/);
  assert.equal(dead.children.at(-1).textContent, 'Permanent');
});
