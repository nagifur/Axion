import assert from 'node:assert/strict';
import test from 'node:test';
import { doorAppearance } from '../src/lib/sim/facility/door.ts';
import { DoorNavigation, doorArrowStyle, doorCameraTargets, nearestDoorTarget } from '../src/lib/sim/monitoring/monitorDoors.ts';
import { EventListeners } from '../src/lib/sim/monitoring/monitorDom.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';

const makeRoom = (id) => new Room({
  id, name: id, camera: id, level: 1, width: 400, height: 240,
  nav: { floor: Array.from({ length: 240 }, () => [0, 400]), exits: [] },
  props: [], links: {},
});
const makeDoor = (side, room = 'destination') => ({
  id: side, side, inside: { x: 200, y: 120 }, outside: { x: 200, y: 100 },
  ...(room ? { to: { room, door: 'north' } } : {}),
});

function fixture() {
  const source = makeRoom('source');
  const destination = makeRoom('destination');
  const rooms = [source, destination];
  const world = { room: (id) => rooms.find((room) => room.id === id), roster: [], creatures: [], everyone: () => [] };
  return { source, destination, world };
}

test('only door links to another available camera get arrows, including linked cells and open passages', () => {
  const { source, destination, world } = fixture();
  source.doors.push(
    makeDoor('north'), { ...makeDoor('east'), cell: true },
    makeDoor('west', null), { ...makeDoor('south', null), cell: true },
    makeDoor('north', 'missing'), makeDoor('east', source.id),
  );
  const targets = doorCameraTargets(world, source);
  assert.deepEqual(targets.map(({ room, door }) => [room, door.side]), [[destination, 'north'], [destination, 'east']]);
});

test('arrows sit inward from each threshold, stay in the feed, and reveal around actual offset door art', () => {
  const { source, world } = fixture();
  source.doors.push(...['north', 'south', 'west', 'east'].map((side) => makeDoor(side)));
  assert.deepEqual(doorCameraTargets(world, source).map(({ point }) => point), [
    { x: 200, y: 136 }, { x: 200, y: 104 }, { x: 214, y: 120 }, { x: 186, y: 120 },
  ]);
  source.doors[0].inside = { x: 0, y: 240 };
  source.doors[0].appearance = doorAppearance('north', { x: 70, y: 30, w: 46, h: 69 }, {
    clearance: 4, offset: { x: 7, y: 9 },
  });
  const [target] = doorCameraTargets(world, source);
  assert.deepEqual(target.point, { x: 16, y: 224 });
  assert.deepEqual(target.bounds, { x: 77, y: 39, w: 46, h: 69 });
});

test('arrows mirror for the opposite wall and flip vertically on walls drawn with the other slope', () => {
  const style = (side, artSide) => doorArrowStyle({
    ...makeDoor(side), ...(artSide ? { appearance: doorAppearance(side, { x: 0, y: 0, w: 26, h: 96 }, { clearance: 1, artSide }) } : {}),
  });
  assert.deepEqual(style('north'), { sprite: 'straight', flipX: false, flipY: false });
  assert.deepEqual(style('south'), { sprite: 'straight', flipX: false, flipY: true });
  assert.deepEqual(style('west'), { sprite: 'side', flipX: false, flipY: false });
  assert.deepEqual(style('east'), { sprite: 'side', flipX: true, flipY: false });
  // Dorm corridors: both walls slope like an east wall.
  assert.deepEqual(style('west', 'east'), { sprite: 'side', flipX: false, flipY: true });
  assert.deepEqual(style('east', 'west'), { sprite: 'side', flipX: true, flipY: true });
});

test('only the door nearest the pointer reveals its arrow when doors are packed together', () => {
  const door = (x) => ({ point: { x: x + 20, y: 100 }, bounds: { x, y: 20, w: 26, h: 96 } });
  const targets = [door(100), door(150), door(200)];
  const scale = { x: 1, y: 1 };
  assert.equal(nearestDoorTarget(targets, { x: 160, y: 80 }, scale), targets[1]);
  assert.equal(nearestDoorTarget(targets, { x: 130, y: 80 }, scale), targets[0]);
  assert.equal(nearestDoorTarget(targets, { x: 400, y: 300 }, scale), undefined);
});

function setup(t) {
  const descriptors = new Map(['document', 'window', 'Element'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  class FakeElement {
    children = [];
    dataset = {};
    style = { setProperty(name, value) { this[name] = value; } };
    attributes = new Map();
    listeners = new Map();
    classes = new Set();
    classList = {
      remove: (name) => this.classes.delete(name),
      toggle: (name, active) => active ? this.classes.add(name) : this.classes.delete(name),
    };
    addEventListener(type, handler) { this.listeners.set(type, handler); }
    removeEventListener(type) { this.listeners.delete(type); }
    fire(type, event) { this.listeners.get(type)?.(event); }
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    append(child) { child.parent = this; this.children.push(child); }
    replaceChildren(...children) { this.children = children; }
    closest() { return this.dataset.monitorDoorCamera ? this : this.parent?.closest() ?? null; }
  }
  Object.defineProperties(globalThis, {
    Element: { configurable: true, value: FakeElement },
    document: { configurable: true, value: { createElement: () => new FakeElement() } },
    window: { configurable: true, value: new FakeElement() },
  });
  const { source, destination, world } = fixture();
  source.doors.push(makeDoor('north'));
  destination.doors.push(makeDoor('south', source.id));
  const layer = new FakeElement();
  const surface = new FakeElement();
  const canvas = new FakeElement();
  let rect = { left: 100, top: 50, width: 800, height: 480 };
  canvas.getBoundingClientRect = () => rect;
  const listeners = new EventListeners();
  let viewed = source;
  let enabled = true;
  const visits = [];
  const navigation = new DoorNavigation(layer, surface, canvas, world, listeners, () => viewed, (room) => {
    viewed = room;
    visits.push(room);
    navigation.show(room);
  }, () => enabled);
  navigation.show(viewed);
  return {
    layer, surface, listeners, navigation, source, destination, visits,
    setEnabled: (value) => { enabled = value; },
    resize: (value) => { rect = value; },
    pointer: (clientX, clientY) => surface.fire('pointermove', { clientX, clientY, pointerType: 'mouse' }),
    click: (button) => layer.fire('click', { target: button.children[0], preventDefault() {}, stopPropagation() {} }),
  };
}

test('proximity uses canvas coordinates after resizing and clears on leave, blur and disabled input', (t) => {
  const { layer, surface, pointer, resize, setEnabled } = setup(t);
  const [button] = layer.children;
  pointer(500, 300);
  assert.equal(button.classes.has('is-near'), true);
  pointer(100, 50);
  assert.equal(button.classes.has('is-near'), false);
  resize({ left: 20, top: 30, width: 200, height: 120 });
  pointer(120, 98);
  assert.equal(button.classes.has('is-near'), true);
  surface.fire('pointerleave');
  assert.equal(button.classes.has('is-near'), false);
  pointer(120, 98);
  window.fire('blur');
  assert.equal(button.classes.has('is-near'), false);
  pointer(120, 98);
  setEnabled(false);
  pointer(120, 98);
  assert.equal(button.classes.has('is-near'), false);
});

test('arrow activation navigates once, rebuilds for the destination and releases listeners on unmount', (t) => {
  const { layer, listeners, navigation, source, destination, visits, click, setEnabled } = setup(t);
  const [button] = layer.children;
  assert.equal(button.getAttribute('aria-label'), 'View destination (destination)');
  destination.name = 'Renamed destination';
  navigation.refreshLabels();
  assert.equal(button.getAttribute('aria-label'), 'View Renamed destination (destination)');
  setEnabled(false);
  click(button);
  assert.deepEqual(visits, []);
  setEnabled(true);
  click(button);
  assert.deepEqual(visits, [destination]);
  assert.equal(layer.children[0].getAttribute('aria-label'), 'View source (source)');
  assert.equal(layer.children[0].classes.has('is-near'), false);
  click(button);
  assert.deepEqual(visits, [destination], 'stale buttons cannot navigate');
  click(layer.children[0]);
  assert.deepEqual(visits, [destination, source]);
  listeners.dispose();
  click(layer.children[0]);
  assert.deepEqual(visits, [destination, source]);
  navigation.dispose();
  assert.equal(layer.children.length, 0);
});
