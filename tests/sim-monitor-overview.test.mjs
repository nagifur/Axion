import assert from 'node:assert/strict';
import test from 'node:test';
import { EventListeners } from '../src/lib/sim/monitoring/monitorDom.ts';
import { FloorOverview } from '../src/lib/sim/monitoring/overview/monitorOverview.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { World } from '../src/lib/sim/world.ts';

class ElementStub extends EventTarget {
  children = [];
  parentElement = null;
  dataset = {};
  style = { setProperty(name, value) { this[name] = value; } };
  attributes = new Map();
  classes = new Set();
  classList = {
    add: (...names) => names.forEach(name => this.classes.add(name)),
    remove: (...names) => names.forEach(name => this.classes.delete(name)),
    contains: name => this.classes.has(name),
    toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name),
  };
  clientWidth = 0;
  clientHeight = 0;
  offsetWidth = 0;
  offsetHeight = 0;
  offsetTop = 0;
  captures = new Set();
  set className(value) { this.classes = new Set(value.split(' ')); }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  append(node) { node.parentElement = this; this.children.push(node); }
  prepend(node) { node.parentElement = this; this.children.unshift(node); }
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
    this.parentElement = null;
  }
  replaceChildren() { for (const child of [...this.children]) child.remove(); }
  setAttribute(key, value) { this.attributes.set(key, value); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  removeAttribute(key) { this.attributes.delete(key); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  getBoundingClientRect() { return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight }; }
  focus() {}
  querySelector() { return null; }
  closest() { return null; }
  setPointerCapture(id) { this.captures.add(id); }
  hasPointerCapture(id) { return this.captures.has(id); }
  releasePointerCapture(id) { this.captures.delete(id); }
  find(className) {
    return [...(this.classes.has(className) ? [this] : []), ...this.children.flatMap(child => child.find(className))];
  }
}

function setup(t, motion = true) {
  const globals = {
    document: {
      createElement: () => new ElementStub(),
      createElementNS: () => new ElementStub(),
      documentElement: { dataset: { animations: motion ? 'on' : 'off' } },
      activeElement: null,
    },
    window: { devicePixelRatio: 1 },
    getComputedStyle: () => ({ visibility: 'visible' }),
  };
  const originals = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const rooms = [0, 1, 2, 0].map((level, index) => new Room({
    id: `room-${index}`, name: `Room ${index}`, camera: `CAM ${index}`, level, width: 200, height: 120,
    nav: { floor: Array.from({ length: 120 }, () => [0, 200]), exits: [] }, props: [], links: {},
  }));
  const world = new World({ rooms, roster: [] });
  const plans = new Map([0, 1, 2].map(level => [level, {
    level, width: 720, height: 240,
    rooms: rooms.filter(room => room.level === level).map((room, index) =>
      ({ id: room.id, x: 100 + index * 320, y: 60, w: 200, h: 120, elevator: false })),
    banks: [], links: [], stubs: [], docks: [],
  }]));
  plans.get(0).docks.push(
    { from: { room: rooms[0].id }, to: { room: rooms[3].id }, side: 'east', offset: { x: 200, y: 0 } },
    { from: { room: rooms[3].id }, to: { room: rooms[0].id }, side: 'west', offset: { x: -200, y: 0 } },
  );
  const container = new ElementStub();
  container.clientWidth = 800;
  container.clientHeight = 600;
  const screen = new ElementStub();
  const listeners = new EventListeners();
  const draws = [];
  let viewed = rooms[0];
  let rendering;
  const renderer = {
    attach(_canvas, room) { rendering = room; },
    draw() { draws.push(rendering.id); },
    hitTest() { return null; },
    headPosition(actor) { return { x: actor.x, y: actor.y - 10 }; },
  };
  const selection = {};
  const overview = new FloorOverview({
    container, screen, world, plans, listeners, renderer, selection,
    currentRoom: () => viewed,
    feedFrame: () => ({ x: 100, y: 120, w: 600, h: 360 }),
    allowed: () => true, opening() {}, highlights: () => new Map(), changed() {},
    show: room => { viewed = room; },
    changeLevel: level => { viewed = rooms[level]; },
  });
  t.after(() => {
    overview.close();
    listeners.dispose();
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const dispatch = (type, fields = {}) => {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, fields);
    container.dispatchEvent(event);
    return event;
  };
  return { overview, container, screen, world, rooms, selection, draws, dispatch, viewed: () => viewed, change: room => { viewed = room; } };
}

test('overview entry, a multi-floor ride, and dive retain one destination deck without leftover lift DOM', (t) => {
  const { overview, container, rooms, draws, change, viewed } = setup(t);
  overview.enter();
  assert.equal(overview.active, true);
  assert.equal(container.hidden, false);
  overview.frame(performance.now() + 1000);
  assert.equal(container.find('monitor-overview-deck').length, 1);
  assert.ok(draws.includes(rooms[0].id));

  change(rooms[2]);
  overview.frame();
  assert.equal(container.find('monitor-overview-deck').length, 3);
  assert.equal(container.find('monitor-overview-shaft').length, 1);
  overview.frame(performance.now() + 10000);
  assert.equal(overview.level, 2);
  assert.equal(container.find('monitor-overview-deck').length, 1);
  assert.equal(container.find('monitor-overview-deck-labels').length, 1);
  assert.equal(container.find('monitor-overview-shaft').length, 0);
  assert.equal(container.find('monitor-overview-shaft-level').length, 0);

  overview.dive(rooms[2]);
  overview.frame(performance.now() + 10000);
  assert.equal(viewed(), rooms[2]);
  assert.equal(overview.showing, false);
  assert.equal(container.hidden, true);
});

test('a camera glide commits immediately and closing mid-ride cleans up both floors and markers', (t) => {
  const { overview, container, screen, world, rooms, selection, change } = setup(t);
  selection.selected = world.spawn({
    id: 'tracked', name: 'Tracked', tint: '#fff', scale: 1, behavior: { speed: 1 },
  }, rooms[2], { x: 40, y: 60 });
  let committed = 0;
  assert.equal(overview.glideTo(rooms[2], () => { committed++; change(rooms[2]); }), true);
  assert.equal(committed, 1);
  assert.equal(overview.active, false);
  assert.equal(overview.showing, true);
  assert.equal(container.find('monitor-overview-deck').length, 3);
  assert.ok(screen.classList.contains('is-gliding'));
  overview.frame(performance.now() + 100);
  const [pin] = container.find('monitor-overview-pin');
  assert.equal(pin.hidden, false, 'pins can resolve a target on the destination deck during a ride');
  assert.ok(!pin.style.transform.includes('NaN'));
  overview.close();
  assert.equal(overview.level, 2);
  assert.equal(overview.showing, false);
  assert.equal(container.find('monitor-overview-deck').length, 1);
  assert.equal(container.find('monitor-overview-shaft').length, 0);
  assert.equal(container.find('monitor-overview-pin').length, 0);
  assert.ok(!screen.classList.contains('is-gliding'));
  overview.enter();
  overview.frame(performance.now() + 1000);
  assert.equal(overview.level, 2);
  assert.equal(container.find('monitor-overview-deck').length, 1);
});

test('browsing another floor supersedes an unfinished room dive and keeps the overview open', (t) => {
  const { overview, container, rooms, change, viewed } = setup(t);
  overview.enter();
  overview.frame(performance.now() + 1000);
  overview.dive(rooms[3]);
  change(rooms[2]);
  overview.browseFloor();
  overview.frame();
  overview.frame(performance.now() + 10000);
  assert.equal(overview.active, true);
  assert.equal(overview.level, rooms[2].level);
  assert.equal(viewed(), rooms[2]);
  assert.equal(container.find('monitor-overview-deck').length, 1);
});

test('docked glides preserve doorway offsets when reversed and restore tile geometry on close', (t) => {
  const { overview, container, rooms, change } = setup(t);
  assert.equal(overview.glideTo(rooms[3], () => change(rooms[3])), true);
  const tiles = container.find('monitor-overview-tile');
  const target = tiles.find(tile => tile.dataset.overviewTile === rooms[3].id);
  assert.equal(target.style.translate, '-120px 0px');
  assert.ok(tiles.every(tile => tile.classList.contains('is-focus')));
  overview.frame(performance.now() + 100);
  assert.equal(overview.glideTo(rooms[0], () => change(rooms[0])), true);
  const source = tiles.find(tile => tile.dataset.overviewTile === rooms[0].id);
  assert.equal(source.style.translate, '', 'reversing returns to the original doorway position');
  overview.close();
  assert.ok(tiles.every(tile => tile.style.translate === '' && tile.style.clipPath === ''));
});

test('closing during a pan releases pointer capture and reopening does not continue the stale gesture', (t) => {
  const { overview, container, dispatch } = setup(t, false);
  overview.enter();
  overview.frame();
  dispatch('pointerdown', { pointerId: 7, button: 0, clientX: 20, clientY: 30 });
  dispatch('pointermove', { pointerId: 7, clientX: 40, clientY: 50 });
  assert.ok(container.hasPointerCapture(7));
  assert.ok(container.classList.contains('is-panning'));
  assert.equal(overview.canReset, true);
  overview.close();
  assert.ok(!container.hasPointerCapture(7));
  assert.ok(!container.classList.contains('is-panning'));
  overview.enter();
  dispatch('pointermove', { pointerId: 7, clientX: 60, clientY: 70 });
  assert.equal(overview.canReset, false);
});

test('reduced motion changes floors and returns to a feed without a lift or camera glide', (t) => {
  const { overview, container, rooms, viewed, dispatch } = setup(t, false);
  assert.equal(overview.glideTo(rooms[1], () => assert.fail('reduced motion uses the caller static cut')), false);
  overview.enter();
  overview.frame();
  assert.equal(dispatch('keydown', { key: 'PageUp' }).defaultPrevented, true);
  overview.frame();
  assert.equal(overview.level, 1);
  assert.equal(viewed(), rooms[1]);
  assert.equal(container.find('monitor-overview-shaft').length, 0);
  dispatch('keydown', { key: 'Escape' });
  assert.equal(overview.showing, false);
});
