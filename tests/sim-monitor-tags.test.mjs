import assert from 'node:assert/strict';
import test from 'node:test';
import { access, readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { Creature } from '../src/lib/sim/actors/creature.ts';
import { bindFeedInput } from '../src/lib/sim/monitoring/monitorInput.ts';
import { Renderer } from '../src/lib/sim/rendering/render.ts';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { layoutTags, NameTags } from '../src/lib/sim/monitoring/monitorTags.ts';
import { STATUS_EFFECTS } from '../src/lib/sim/actors/statusEffects.ts';
import { rideElevatorOut } from '../src/lib/sim/facility/transport.ts';
import { World } from '../src/lib/sim/world.ts';

function setup(t) {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  const createElement = () => ({
    children: [], attributes: new Map(), properties: new Map(), classes: new Set(), listeners: new Map(),
    textContent: '', hidden: false, offsetWidth: 80, offsetHeight: 40,
    classList: {
      add(name) { this.owner.classes.add(name); },
      remove(name) { this.owner.classes.delete(name); },
      toggle(name, enabled) {
        if (enabled) this.owner.classes.add(name);
        else this.owner.classes.delete(name);
      },
    },
    style: { setProperty(name, value) { this.owner.properties.set(name, value); } },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(type, handler) { this.listeners.set(type, handler); },
    fire(type, event = {}) { this.listeners.get(type)?.(event); },
    contains(element) { return this === element || this.children.some((child) => child.contains(element)); },
    setAttribute(name, value) { this.attributes.set(name, value); },
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    remove() { this.removed = true; },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement() {
      const node = createElement();
      node.classList.owner = node;
      node.style.owner = node;
      return node;
    } },
  });
  const room = { width: 400, height: 200 };
  const layer = document.createElement('div');
  layer.clientWidth = 800;
  layer.clientHeight = 400;
  const agent = new Agent({
    name: 'Tester', tint: '#fff', scale: 1, behavior: { speed: 1 },
  }, room, { x: 200, y: 120 });
  const world = { agents: [agent], actorsIn() { return this.agents; }, swallowedIn() { return []; } };
  let visible = true;
  const renderer = {
    isTagVisible: () => visible,
    tagProp: (actor) => (actor.vore.inside?.predator ?? actor).insideProp,
    headPosition: () => ({ x: 200, y: 50, height: 48 }),
  };
  const state = { viewed: room, showAll: false, hovered: null, selected: null };
  let selected = null;
  const tags = new NameTags(layer, { select: (actor) => { selected = actor; }, hover() {}, hovered: () => null });
  const sync = () => tags.sync(world, renderer, state);
  sync();
  const button = layer.children[0];
  return {
    agent, world, button, sync, state, layer, tags,
    statuses: button.children[0], bubble: button.children[1],
    hide: () => { visible = false; },
    selected: () => selected,
  };
}

function propFixture() {
  const room = new Room({
    id: 'washroom', name: 'Washroom', camera: 'washroom', level: 0, width: 240, height: 160,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] },
    props: [{ type: 'stall', asset: 'stall', x: 5, y: 1, w: 48, h: 48, flip: true,
      artBounds: { x: 3, y: 4, w: 30, h: 40 } }], links: {},
  });
  const world = new World({ rooms: [room], roster: [], creatureRoster: [] });
  world.arrive = () => undefined;
  const renderer = Object.assign(Object.create(Renderer.prototype), {
    room,
    placement: (actor) => ({ name: 'idleRight1', frame: { h: 48 }, flip: false, y: actor.y - 48 }),
  });
  return { room, world, renderer, prop: room.props[0] };
}

const staff = (id, vore, height) => toSimCharacter({ id, data: {
  title: id, position: 'Researcher', species: 'Human', height, accessLevel: 3, employeeID: 1,
  positiveTraits: [], negativeTraits: [], vorePreference: vore,
} });

test('prop occupants and swallowed passengers keep selectable tags until they leave', (t) => {
  const { tags, layer, state, selected } = setup(t);
  const { room, world, renderer, prop } = propFixture();
  const predator = world.spawn(staff('Predator', ['Predator'], '6 m'), room, { x: 60, y: 100 });
  const prey = world.spawn(staff('Prey', ['Prey'], '1.7 m'), room, { x: 65, y: 100 });
  assert.equal(world.vore.swallow(predator, prey, 'oral'), true);
  assert.equal(prop.enter(predator), true);
  state.viewed = room;
  const sync = () => tags.sync(world, renderer, state);
  sync();

  const [predatorTag, preyTag] = layer.children.slice(-2);
  const bounds = prop.bounds;
  assert.deepEqual(renderer.headPosition(predator), { x: bounds.x + bounds.w / 2, y: bounds.y, height: bounds.h });
  assert.deepEqual(renderer.headPosition(prey), renderer.headPosition(predator));
  assert.equal(renderer.isVisible(predator, world), false);
  assert.equal(renderer.isVisible(prey, world), false);
  assert.equal(renderer.hitTest(world, predator.x, predator.y), null);
  assert.equal(predator.draggable, false);
  for (const [actor, button] of [[predator, predatorTag], [prey, preyTag]]) {
    assert.equal(button.hidden, false);
    assert.equal(button.classes.has('is-occupant'), true);
    assert.equal(button.classes.has('is-quiet'), false, 'hover-only mode must not hide the name');
    assert.equal(tags.actorFor(button.children[2]), actor);
    button.fire('click');
    assert.equal(selected(), actor);
    assert.ok(parseFloat(button.style.top) >= button.offsetHeight, 'the entire tag stays in the feed');
    assert.ok(parseFloat(button.style.left) >= button.offsetWidth / 2, 'the tag stays inside the left edge');
  }
  assert.notEqual(predatorTag.style.top, preyTag.style.top, 'overlapping tags remain separately selectable');

  predator.alpha = 0.1;
  sync();
  assert.equal(predatorTag.hidden, true);
  assert.equal(preyTag.hidden, true);
  assert.equal(tags.actorFor(predatorTag.children[2]), null);
  predator.alpha = 1;
  prop.leave(predator);
  sync();
  assert.equal(renderer.isVisible(predator, world), true);
  assert.equal(predatorTag.classes.has('is-occupant'), false);
  assert.equal(predatorTag.classes.has('is-quiet'), true);
  assert.equal(preyTag.classes.has('is-quiet'), true);
  world.removeFromCamera(predator);
  sync();
  assert.equal(predatorTag.removed, true);
  assert.equal(preyTag.removed, true);
});

test('a creature inside a prop has a selectable tag but no visible or draggable sprite', (t) => {
  const { tags, layer, state } = setup(t);
  const { room, world, renderer, prop } = propFixture();
  const profile = toSimCreature({ id: 'creature', data: {
    title: 'Creature', nickname: 'Resident', containmentClass: 'Safe', type: 'Creature', species: 'Lizard',
  } });
  const creature = new Creature(profile, room);
  world.creatures.push(creature);
  assert.equal(prop.enter(creature), true);
  state.viewed = room;
  tags.sync(world, renderer, state);
  const button = layer.children.at(-1);
  assert.equal(renderer.isVisible(creature, world), false);
  assert.equal(renderer.isTagVisible(creature, world), true);
  assert.equal(creature.draggable, false);
  assert.equal(button.hidden, false);
  assert.equal(button.classes.has('is-quiet'), false);
  assert.equal(tags.actorFor(button.children[2]), creature);
  creature.away = true;
  assert.equal(renderer.isTagVisible(creature, world), false);
  tags.sync(world, renderer, state);
  assert.equal(button.removed, true);
});

test('prop tags at the top and sides of a feed stay visible without overlapping', () => {
  const tags = Array.from({ length: 3 }, (_, depth) => ({
    head: { x: 0, y: 0 }, width: 60, height: 18, depth, keepInView: true,
  }));
  const positions = layoutTags(tags, { width: 200, height: 100 }, { width: 200, height: 100 });
  assert.deepEqual(positions.map(({ x }) => x), [30, 30, 30]);
  assert.deepEqual(positions.map(({ y }) => y), [56, 37, 18]);
  const [right] = layoutTags([{ ...tags[0], head: { x: 200, y: 100 } }],
    { width: 200, height: 100 }, { width: 200, height: 100 });
  assert.equal(right.x, 170);
  assert.ok(right.y <= 100);
});

test('zoomed tags stay inside the visible crop instead of the full room', () => {
  const positions = layoutTags([
    { head: { x: 110, y: 60 }, width: 60, height: 18, depth: 1, keepInView: true },
    { head: { x: 110, y: 60 }, width: 60, height: 18, depth: 2, keepInView: true },
  ], { width: 400, height: 200 }, { width: 800, height: 400 },
  { x: 100, y: 50, width: 200, height: 100 });
  assert.deepEqual(positions, [{ x: 230, y: 137 }, { x: 230, y: 118 }]);
});

test('off-screen tags are hidden and unselectable until panning brings their actor into view', (t) => {
  const { state, sync, button, tags, agent } = setup(t);
  state.viewport = { x: 0, y: 0, width: 100, height: 100 };
  sync();
  assert.equal(button.hidden, true);
  assert.equal(tags.actorFor(button.children[2]), null);
  state.viewport.x = 150;
  sync();
  assert.equal(button.hidden, false);
  assert.equal(tags.actorFor(button.children[2]), agent);
});

test('pointer selection and following work on a non-draggable prop occupant tag', (t) => {
  const { layer } = setup(t);
  const { room, world, renderer, prop } = propFixture();
  const agent = world.spawn(staff('Occupant', ['None'], '1.7 m'), room, { x: 60, y: 100 });
  assert.equal(prop.enter(agent), true);
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    addEventListener() {}, clearTimeout() {},
  } });
  const root = document.createElement('div');
  const toggle = document.createElement('button');
  root.querySelector = (selector) => selector === '[data-monitor-toggle-tags]' ? toggle : null;
  const surface = document.createElement('div');
  surface.setPointerCapture = () => {};
  surface.hasPointerCapture = () => true;
  surface.releasePointerCapture = () => {};
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: room.width, height: room.height });
  let selected = null;
  let followed = null;
  const selection = {
    get selected() { return selected; },
    get followed() { return followed; },
    select: (actor) => { selected = actor; },
    toggleFollowing: (actor) => { followed = actor; },
  };
  const input = bindFeedInput({
    root, canvas, inputSurface: surface, tagLayer: layer, world, selection,
    viewport: { zoom: 1, canPan: false },
    listeners: { listen: (target, type, listener) => target.addEventListener(type, listener) },
    editorPanel: { active: false, editor: null }, currentRoom: () => room,
    getRenderer: () => renderer, getPropPicker: () => null,
    cameraOnLevel: () => undefined, switchCamera() {}, updateCameraCounts() {}, log() {},
  });
  toggle.fire('click');
  input.syncTags(renderer);
  const button = layer.children.at(-1);
  assert.equal(button.classes.has('is-quiet'), false);
  document.elementFromPoint = () => button.children[2];
  const event = { clientX: 20, clientY: 20, pointerId: 1, button: 0, isPrimary: true, detail: 1, preventDefault() {} };
  surface.fire('pointerdown', event);
  surface.fire('pointerup', event);
  assert.equal(selected, agent);
  surface.fire('dblclick', event);
  assert.equal(followed, agent);
  selected = null;
  assert.equal(input.highlights().get(agent), agent.character.tint, 'follow keeps the outline without selection');
  assert.equal(agent.held, false);
  assert.equal(agent.insideProp, prop);
});

test('pickup validation keeps a departing agent held until they are removed', (t) => {
  const { agent, world, layer } = setup(t);
  const room = agent.room;
  agent.leaving = true;
  agent.setPlan(world, [rideElevatorOut()]);
  assert.equal(agent.draggable, true);

  room.doors = [];
  room.isFloor = () => true;
  room.isWalkable = () => true;
  world.room = () => undefined;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: Object.assign(new EventTarget(), {
    clearTimeout,
  }) });
  document.elementFromPoint = () => null;

  const root = document.createElement('div');
  root.querySelector = () => null;
  const surface = document.createElement('div');
  surface.setPointerCapture = () => {};
  surface.hasPointerCapture = () => true;
  surface.releasePointerCapture = () => {};
  const canvas = document.createElement('canvas');
  canvas.getBoundingClientRect = () => ({
    left: 0, top: 0, right: room.width, bottom: room.height, width: room.width, height: room.height,
  });
  const log = [];
  const renderer = {
    hitTest: (_world, _x, _y) => agent.held ? null : agent,
    headPosition: () => ({ x: agent.x, y: agent.y, height: 48 }),
  };
  const input = bindFeedInput({
    root, canvas, inputSurface: surface, tagLayer: layer, world,
    selection: {},
    viewport: { canPan: false },
    listeners: { listen: (target, type, listener) => target.addEventListener(type, listener) },
    editorPanel: { active: false, editor: null }, currentRoom: () => room,
    getRenderer: () => renderer, getPropPicker: () => null, cameraOnLevel: () => undefined,
    switchCamera() {}, updateCameraCounts() {}, log: (message) => log.push(message),
  });
  const pointer = (type, x) => surface.fire(type, {
    pointerType: 'mouse', pointerId: 1, isPrimary: true, button: 0, detail: 1,
    clientX: x, clientY: agent.y, preventDefault() {},
  });
  pointer('pointerdown', agent.x);
  pointer('pointermove', agent.x + 10);
  assert.equal(input.held, agent);

  input.validatePickup();
  assert.equal(input.held, agent);
  assert.deepEqual(log, []);

  agent.removed = true;
  input.validatePickup();
  assert.equal(input.held, null);
  assert.match(log[0], /Pickup cancelled/);
});

test('shocked artwork exists and its popup follows refresh, pause, removal and expiry', async (t) => {
  await access(new URL(STATUS_EFFECTS.shocked.popup.icon));
  assert.equal(STATUS_EFFECTS.shocked.popup.color, '#ffbc00');
  const { agent, button, statuses, bubble, sync } = setup(t);
  assert.equal(statuses.children.length, 0);
  agent.say('?', 10);
  agent.statuses.apply('shocked', 4);
  sync();
  const popup = statuses.children[0];
  assert.equal(statuses.children.length, 1);
  assert.equal(popup.properties.get('--status-color'), '#ffbc00');
  assert.equal(popup.children[0].src, STATUS_EFFECTS.shocked.popup.icon);
  assert.equal(popup.children[0].alt, 'Shocked');
  assert.equal(popup.children[0].width, 16);
  assert.equal(popup.children[0].height, 16);
  assert.equal(bubble.textContent, '?', 'speech is independent of status artwork');
  assert.equal(button.getAttribute('aria-label'), 'Tester. Shocked. Open file');
  assert.equal(button.classes.has('is-quiet'), true, 'hover-only names do not hide the status row');
  agent.statuses.update({}, 3);
  sync();
  assert.equal(statuses.children[0], popup, 'unchanged artwork is not recreated every frame');
  agent.statuses.apply('shocked', 5);
  agent.statuses.update({}, 0);
  sync();
  assert.equal(statuses.children.length, 1, 'refresh never stacks popups');
  agent.statuses.update({}, 4);
  sync();
  assert.equal(statuses.children[0], popup, 'popup outlives the original shock duration');
  agent.statuses.update({}, 1);
  sync();
  assert.equal(statuses.children.length, 0);
  assert.equal(button.getAttribute('aria-label'), 'Tester. Open file');
  agent.statuses.apply('shocked');
  sync();
  agent.statuses.remove('shocked');
  sync();
  assert.equal(statuses.children.length, 0, 'explicit removal clears artwork immediately');
});

test('custom popup colors and multiple effects coexist; artless effects have no popup', (t) => {
  t.after(() => {
    delete STATUS_EFFECTS['test-popup'];
    delete STATUS_EFFECTS['test-no-popup'];
  });
  STATUS_EFFECTS['test-popup'] = {
    label: 'Custom', targets: ['agent'],
    popup: { icon: '/custom.svg', color: '#f00', background: '#123' },
  };
  STATUS_EFFECTS['test-no-popup'] = { label: 'Invisible', targets: ['agent'] };
  const { agent, statuses, sync } = setup(t);
  agent.statuses.apply('test-no-popup');
  sync();
  assert.equal(statuses.children.length, 0);
  agent.statuses.apply('shocked');
  agent.statuses.apply('test-popup');
  sync();
  assert.equal(statuses.children.length, 2);
  const custom = statuses.children[1];
  assert.equal(custom.properties.get('--status-color'), '#f00');
  assert.equal(custom.properties.get('--status-background'), '#123');
  assert.equal(custom.children[0].src, '/custom.svg');
  agent.statuses.remove('shocked');
  sync();
  assert.equal(statuses.children.length, 1);
  assert.equal(statuses.children[0].title, 'Custom');
});

test('exhausted popup is identified for its larger artwork', (t) => {
  const { agent, statuses, sync } = setup(t);
  agent.statuses.apply('exhausted');
  sync();
  assert.equal(statuses.children[0].getAttribute('data-status'), 'exhausted');
  assert.equal(statuses.children[0].children[0].src, STATUS_EFFECTS.exhausted.popup.icon);
});

test('napping artwork exists and renders as a status popup without replacing speech bubbles', async (t) => {
  await access(new URL(STATUS_EFFECTS.napping.popup.icon));
  const svg = await readFile(new URL(STATUS_EFFECTS.napping.popup.icon));
  const { data, info } = await sharp(svg).resize(16, 16).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let visiblePixels = 0;
  for (let i = 3; i < data.length; i += info.channels) if (data[i] >= 128) visiblePixels++;
  assert.ok(visiblePixels > 0, 'napping icon has visible artwork');

  const { agent, button, statuses, bubble, sync } = setup(t);
  agent.say('?', 5);
  agent.statuses.apply('napping');
  sync();
  assert.equal(statuses.children.length, 1);
  assert.equal(statuses.children[0].getAttribute('data-status'), 'napping');
  assert.equal(statuses.children[0].children[0].src, STATUS_EFFECTS.napping.popup.icon);
  assert.equal(statuses.children[0].children[0].alt, 'Napping');
  assert.equal(button.getAttribute('aria-label'), 'Tester. Napping. Open file');
  assert.equal(bubble.textContent, '?');
  agent.statuses.wake();
  sync();
  assert.equal(statuses.children.length, 0);
  assert.equal(button.getAttribute('aria-label'), 'Tester. Open file');
});

test('status tags share character visibility, dragging and removed-agent cleanup', (t) => {
  const { agent, world, button, statuses, sync, hide } = setup(t);
  agent.statuses.apply('shocked');
  sync();
  assert.equal(button.hidden, false);
  assert.equal(statuses.children.length, 1);
  hide();
  sync();
  assert.equal(button.hidden, true, 'off-camera characters have no visible status popup');
  agent.held = true;
  sync();
  assert.equal(button.classes.has('is-held'), true, 'status artwork follows held-tag visibility');
  world.agents = [];
  sync();
  assert.equal(button.removed, true);
});

test('disposal relief shows a heart for staff and creatures without replacing speech', (t) => {
  const { agent, world, layer, bubble, sync } = setup(t);
  Object.defineProperty(agent, 'disposalActivityTime', { value: 1, configurable: true });
  sync();
  assert.equal(bubble.textContent, '♥');
  agent.say('?', 10);
  sync();
  assert.equal(bubble.textContent, '?', 'speech takes priority over the relief heart');
  agent.bubble = null;
  delete agent.disposalActivityTime;
  sync();
  assert.equal(bubble.textContent, '');

  const room = new Room({
    id: 'cell', name: 'Cell', camera: 'cell', level: 0, width: 140, height: 100,
    nav: { floor: Array.from({ length: 100 }, () => [0, 140]), exits: [] }, props: [], links: {},
  });
  const creature = new Creature({ name: 'Resident', tint: '#fff', scale: 1 }, room);
  Object.defineProperty(creature, 'disposalActivityTime', { value: 1, configurable: true });
  world.agents = [creature];
  sync();
  const creatureBubble = layer.children.at(-1).children[1];
  assert.equal(creatureBubble.textContent, '♥');
  delete creature.disposalActivityTime;
  sync();
  assert.equal(creatureBubble.textContent, '');
});

test('Dead artwork and accessible popup persist for both staff and creatures', async (t) => {
  await access(new URL(STATUS_EFFECTS.dead.popup.icon));
  const { agent, world, button, statuses, sync, layer } = setup(t);
  agent.stats.hp.current = 0;
  sync();
  assert.equal(statuses.children[0].children[0].src, STATUS_EFFECTS.dead.popup.icon);
  assert.equal(statuses.children[0].children[0].alt, 'Dead');
  assert.equal(statuses.children[0].properties.get('--status-color'), '#ff4545');
  assert.equal(statuses.children[0].properties.get('--status-background'), 'rgba(80, 8, 13, 0.92)');
  assert.equal(button.getAttribute('aria-label'), 'Tester. Dead. Open file');
  const room = new Room({
    id: 'cell', name: 'Cell', camera: 'cell', level: 0, width: 140, height: 100,
    nav: { floor: Array.from({ length: 100 }, () => [0, 140]), exits: [] }, props: [], links: {},
  });
  const creature = new Creature({ name: 'Resident', tint: '#fff', scale: 1 }, room);
  creature.stats.hp.current = -5;
  world.agents = [creature];
  sync();
  assert.equal(button.removed, true);
  const creatureButton = layer.children.at(-1);
  assert.equal(creatureButton.children[0].children[0].children[0].src, STATUS_EFFECTS.dead.popup.icon);
  assert.equal(creatureButton.getAttribute('aria-label'), 'Resident. Dead. Open file');
  creature.statuses.update({}, 100);
  sync();
  assert.equal(creatureButton.children[0].children.length, 1);
});

test('creature tags show the nickname, falling back to the ID without one', (t) => {
  const { world, layer, sync } = setup(t);
  const room = new Room({
    id: 'cell', name: 'Cell', camera: 'cell', level: 0, width: 140, height: 100,
    nav: { floor: Array.from({ length: 100 }, () => [0, 140]), exits: [] }, props: [], links: {},
  });
  const named = new Creature({ name: 'S-552', nickname: 'Sprouty', tint: '#fff', scale: 1 }, room);
  const unnamed = new Creature({ name: 'C-100', nickname: '█████', tint: '#fff', scale: 1 }, room);
  world.agents = [named, unnamed];
  sync();
  const [sprouty, fallback] = layer.children.slice(-2);
  assert.equal(sprouty.getAttribute('aria-label'), 'Sprouty. Open file');
  assert.equal(fallback.getAttribute('aria-label'), 'C-100. Open file');
});

test('swallowed prey keep a tag with an artless acid popup until they are out', (t) => {
  const { agent, world, layer, sync } = setup(t);
  const prey = new Agent({ name: 'Meal', tint: '#fff', scale: 1, behavior: { speed: 1 } }, agent.room, { x: 200, y: 120 });
  prey.statuses.apply('acid');
  world.swallowedIn = () => [prey];
  sync();
  const tag = layer.children[1];
  assert.equal(tag.getAttribute('aria-label'), 'Meal. Acid. Open file');
  const popup = tag.children[0].children[0];
  assert.equal(popup.properties.get('--status-color'), STATUS_EFFECTS.acid.popup.color);
  assert.equal(popup.properties.get('--status-background'), STATUS_EFFECTS.acid.popup.background);
  assert.equal(popup.children.length, 1);
  assert.equal(popup.children[0].className, 'monitor-tag-status-mark', 'a plain colored mark until it gets artwork');
  assert.equal(popup.children[0].src, undefined);
  world.swallowedIn = () => [];
  sync();
  assert.equal(tag.removed, true);
});

test('the death skull renders white and fills the 16px popup icon without clipping', async () => {
  const svg = await readFile(new URL(STATUS_EFFECTS.dead.popup.icon));
  const { data, info } = await sharp(svg).resize(16, 16).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const xs = [];
  const ys = [];
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const offset = (y * info.width + x) * info.channels;
      if (data[offset + 3] < 128) continue;
      assert.deepEqual([...data.subarray(offset, offset + 3)], [255, 255, 255]);
      xs.push(x);
      ys.push(y);
    }
  }
  assert.ok(xs.length > 0, 'skull artwork is visible');
  assert.ok(Math.max(...xs) - Math.min(...xs) + 1 >= 14, 'skull spans at least 14px horizontally');
  assert.ok(Math.max(...ys) - Math.min(...ys) + 1 >= 14, 'skull spans at least 14px vertically');
  assert.ok(Math.min(...xs) > 0 && Math.max(...xs) < 15, 'horizontal edges have clear padding');
  assert.ok(Math.min(...ys) > 0 && Math.max(...ys) < 15, 'vertical edges have clear padding');
});
