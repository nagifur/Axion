import assert from 'node:assert/strict';
import test from 'node:test';
import { PropEditor, propsSnippet } from '../src/lib/sim/editor/propEditor.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { listPropTypes, loadRoom } from '../src/lib/sim/rooms/roomLoader.ts';
import { placeablePropTypes, propTypeOf } from '../src/lib/sim/rendering/sprites.ts';
import { World } from '../src/lib/sim/world.ts';
import { wait } from '../src/lib/sim/actors/tasks.ts';
import { Prop } from '../src/lib/sim/props/prop.ts';
import { Item } from '../src/lib/sim/items/item.ts';
import { PROP_COLLISIONS } from '../src/lib/sim/props/propCollisions.ts';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/actors/roster.ts';
import { setRandomSource } from '../src/lib/sim/random.ts';

const prop = (type, x, y, flip = false) => ({ type, asset: type, x, y, w: 10, h: 10, flip });

test('the snippet matches the room.json props format and parses back', () => {
  const snippet = propsSnippet([prop('light', 83, 34), prop('chair', 415, 122, true)]);
  assert.equal(snippet, [
    '"props": [',
    '  { "type": "light", "x": 83, "y": 34 },',
    '  { "type": "chair", "x": 415, "y": 122, "flip": true }',
    ']',
  ].join('\n'));
  assert.deepEqual(JSON.parse(`{${snippet}}`).props, [
    { type: 'light', x: 83, y: 34 },
    { type: 'chair', x: 415, y: 122, flip: true },
  ]);
  assert.equal(propsSnippet([]), '"props": []');
});

test('the snippet reproduces a real room.json', async () => {
  const data = await loadRoom('level-1-offices');
  const props = JSON.parse(`{${propsSnippet(data.props)}}`).props;
  assert.deepEqual(props.map((p) => [p.type, p.x, p.y, !!p.flip]), data.props.map((p) => [p.type, p.x, p.y, p.flip]));
});

test('cafeteria deposits opt into foreground layering without changing the prop type', async () => {
  const data = await loadRoom('level-1-cafeteria');
  const room = new Room(data);
  const deposits = room.props.filter((prop) => prop.type === 'big_lunch_deposit');
  assert.equal(deposits.length, 3);
  assert.ok(deposits.every((prop) => prop.layer === 'foreground'));
  assert.ok(room.props.filter((prop) => prop.type !== 'big_lunch_deposit').every((prop) => prop.layer === 'scene'));
  const saved = JSON.parse(`{${propsSnippet(room.props)}}`).props;
  assert.equal(saved.filter((prop) => prop.layer === 'foreground').length, 3);
  assert.equal(new Prop({ ...deposits[0].toData(), layer: undefined }).layer, 'scene');
});

test('prop layers survive placement, group edits, clipboard snapshots and reset', () => {
  const room = new Room({
    id: 'test', name: 'Test', level: 1, camera: 'test', width: 240, height: 220,
    nav: { floor: Array.from({ length: 220 }, () => [0, 240]), exits: [] },
    props: [{ ...prop('fixture', 20, 20), layer: 'foreground' }], links: {},
  });
  const editor = new PropEditor({ fixture: { width: 96, height: 96 } }, room, () => {});
  editor.add('fixture');
  editor.setLayer('foreground');
  editor.pointerDown({ x: 130, y: 130 });
  const placed = editor.selected;
  assert.equal(placed.layer, 'foreground');
  assert.equal(new Prop(placed.toData()).layer, 'foreground');
  assert.equal(editor.placingLayer, 'scene', 'placement preferences do not leak to the next prop');
  editor.selectAll();
  editor.copy();
  editor.setLayer('scene');
  assert.ok(room.props.every((prop) => prop.layer === 'scene'));
  assert.ok(JSON.parse(`{${editor.snippet()}}`).props.every((prop) => !('layer' in prop)));
  editor.paste();
  assert.ok(editor.selection.props.every((prop) => prop.layer === 'foreground'), 'clipboard retains the copied layers');
  assert.equal(JSON.parse(`{${editor.snippet()}}`).props.filter((prop) => prop.layer === 'foreground').length, 2);
  assert.equal(editor.isEdited(), true);
  editor.reset();
  assert.equal(room.props.length, 1);
  assert.equal(room.props[0].layer, 'foreground');
  assert.equal(editor.isEdited(), false);
});

test('any image in props/ can be placed as decoration, except elevator parts', async () => {
  const elevatorParts = ['elevator_door', 'big_elevator_door', 'elevator_lights'];
  const palette = placeablePropTypes(['plant', 'bench', ...elevatorParts]);
  assert.ok(palette.includes('plant'), 'unregistered images are placeable');
  assert.ok(palette.includes('chair'), 'registered types are included without a file entry');
  assert.equal(palette.filter((type) => type === 'bench').length, 1, 'registered images are not duplicated');
  for (const part of elevatorParts) assert.ok(!palette.includes(part), `${part} is reserved`);
  assert.deepEqual(propTypeOf('plant'), { asset: 'plant' });
  assert.ok(propTypeOf('chair').seats);
  const types = await listPropTypes();
  assert.ok(types.includes('bench') && !types.includes('elevator_door'));
});

test('the editor previews and saves an interaction side and mirrors it with the prop', () => {
  const room = new Room({
    id: 'test', name: 'Test', level: 1, camera: 'test', width: 240, height: 220,
    nav: { floor: Array.from({ length: 220 }, () => [0, 240]), exits: [] }, props: [], links: {},
  });
  const image = { width: 96, height: 96, propBounds: { x: 10, y: 15, w: 60, h: 40 } };
  const editor = new PropEditor({ fixture: image }, room, () => {});
  editor.add('fixture');
  editor.setInteractionSide('right');
  editor.pointerMove({ x: 130, y: 130 });
  const labels = [];
  const ctx = {
    save() {}, restore() {}, setLineDash() {}, fillRect() {}, strokeRect() {}, drawImage() {},
    fillText(text) { labels.push(text); }, measureText() { return { width: 0 }; },
  };
  editor.draw(ctx, 1);
  assert.ok(labels.includes('Use: right'), 'the ghost shows the actual standing side');
  editor.pointerDown({ x: 130, y: 130 });
  const prop = editor.selected;
  assert.ok(prop instanceof Prop);
  assert.equal(prop.side, 'right');
  assert.equal(prop.interactionFacing, 'left');
  assert.deepEqual(prop.standPoint(room), { x: prop.bounds.x + prop.bounds.w + 4, y: prop.bounds.y + 20 });
  assert.equal(JSON.parse(`{${editor.snippet()}}`).props[0].interactionSide, 'right');

  editor.flip();
  assert.equal(prop.side, 'left');
  assert.equal(prop.interactionFacing, 'right');
  editor.setInteractionSide('right');
  assert.equal(prop.interactionSide, 'left', 'the saved side is relative to the unflipped artwork');
  assert.equal(prop.side, 'right');
  assert.equal(new Prop(prop.toData()).side, 'right');
  editor.setInteractionSide();
  assert.equal(prop.side, 'bottom');
  assert.equal(JSON.parse(`{${editor.snippet()}}`).props[0].interactionSide, undefined);
  for (const [side, facing] of [['top', 'front'], ['bottom', 'back'], ['left', 'right'], ['right', 'left']]) {
    editor.setInteractionSide(side);
    assert.equal(prop.side, side);
    assert.equal(prop.interactionFacing, facing);
    assert.ok(room.isWalkable(prop.standPoint(room)));
  }
  editor.reset();
  assert.deepEqual(room.props, []);
});

test('the editor marks an inaccessible interaction side instead of snapping across the prop', () => {
  const room = new Room({
    id: 'narrow', name: 'Narrow', level: 1, camera: 'test', width: 200, height: 140,
    nav: { floor: Array.from({ length: 140 }, () => [0, 100]), exits: [] },
    props: [{ type: 'fixture', asset: 'fixture', x: 80, y: 50, w: 16, h: 30, flip: false, interactionSide: 'right' }],
    links: {},
  });
  const editor = new PropEditor({}, room, () => {});
  editor.selected = room.props[0];
  const labels = [];
  editor.draw({
    save() {}, restore() {}, setLineDash() {}, fillRect() {}, strokeRect() {},
    fillText(text) { labels.push(text); }, measureText() { return { width: 0 }; },
  }, 1);
  assert.ok(labels.includes('No floor: right'));
});

test('seat and collision previews use the same geometry as gameplay, including flips and live dragging', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({
        getContext: () => ({
          drawImage() {},
          getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
        }),
      }),
    },
  });
  const room = new Room({
    id: 'test', name: 'Test', level: 1, camera: 'test', width: 400, height: 300,
    nav: { floor: Array.from({ length: 300 }, () => [0, 400]), exits: [] }, props: [], links: {},
  });
  const assets = { chair: { width: 192, height: 288 }, bench: { width: 192, height: 288 } };
  const editor = new PropEditor(assets, room, () => {});
  const labels = [];
  const sitLabels = [];
  const fills = [];
  const ctx = {
    save() {}, restore() {}, setLineDash() {}, strokeRect() {}, drawImage() {},
    fillRect(...rect) { fills.push({ color: this.fillStyle, rect }); },
    fillText(text, x, y) {
      labels.push(text);
      if (text.startsWith('Sit:')) sitLabels.push({ x, y, w: text.length * 6 + 4 });
    },
    measureText(text) { return { width: text.length * 6 }; },
  };
  editor.add('bench');
  editor.pointerMove({ x: 200, y: 180 });
  editor.draw(ctx, 1);
  assert.equal(labels.filter((label) => label === 'Sit: front').length, 3);
  for (let i = 0; i < sitLabels.length; i++) {
    for (const other of sitLabels.slice(i + 1)) {
      const label = sitLabels[i];
      assert.ok(Math.abs(label.y - other.y) >= 12 ||
        label.x + label.w <= other.x || other.x + other.w <= label.x,
        'closely spaced seats have readable, non-overlapping labels');
    }
  }
  assert.equal(room.spots.length, 0, 'ghost seats are not registered in gameplay');
  assert.ok(!labels.some((label) => label.startsWith('Use:')), 'seat props do not show a misleading standing-use point');

  editor.add('chair');
  labels.length = 0;
  fills.length = 0;
  editor.draw(ctx, 1);
  assert.ok(labels.includes('Sit: right'));
  assert.ok(labels.includes('Collision'));
  assert.equal(room.blockedAreas.length, 0, 'ghost collision does not alter navigation');
  const ghostCollision = fills.find(({ color }) => color === 'rgba(255, 60, 60, 0.4)').rect;
  editor.pointerDown({ x: 200, y: 180 });
  const chair = editor.selected;
  const spot = room.spots[0];
  const geometry = () => {
    assert.deepEqual({ x: spot.x, y: spot.y, facing: spot.facing }, chair.seats[0]);
    assert.deepEqual(room.blockedAreas, chair.blockedAreas);
    assert.equal(room.isWalkable(spot), false, 'chair seats may lie inside their own collision');
    const route = room.route({ x: 100, y: 200 }, spot);
    assert.ok(route);
    assert.equal(route.at(-1), spot, 'seat routes can enter their own prop on the final step');
  };
  assert.deepEqual(Object.values(chair.blockedAreas[0]), ghostCollision);
  geometry();
  editor.flip();
  assert.equal(chair.seats[0].facing, 'left');
  geometry();
  editor.pointerDown({ x: chair.x + 25, y: chair.y + 30 });
  const oldSeatX = spot.x;
  editor.pointerMove({ x: chair.x + 50, y: chair.y + 40 });
  assert.equal(spot.x, oldSeatX, 'navigation is rebuilt on drop, not every drag frame');
  fills.length = 0;
  labels.length = 0;
  editor.draw(ctx, 1);
  const seat = chair.seats[0];
  assert.ok(fills.some(({ rect }) => rect.join() === [seat.x - 1, seat.y - 1, 3, 3].join()),
    'live markers follow the dragged artwork rather than stale room seats');
  assert.ok(fills.some(({ color, rect }) => color === 'rgba(255, 60, 60, 0.4)' &&
    rect.join() === Object.values(chair.blockedAreas[0]).join()),
    'live collision follows the dragged artwork too');
  assert.ok(labels.includes('Sit: left'));
  editor.pointerUp();
  assert.equal(room.spots[0], spot, 'the existing seat reservation object is retained');
  geometry();
});

test('moving a prop live moves its seats and blocked floor too', async () => {
  const room = new Room(await loadRoom('level-1-offices'));
  const chair = room.props.find((p) => p.type === 'chair' && !p.flip);
  const seat = room.spots.find((s) => s.kind === 'chair' && s.facing === 'right');
  const before = { x: seat.x, y: seat.y };
  const blockedBefore = room.blockedAreas.map((r) => ({ ...r }));

  chair.x += 20;
  chair.y += 5;
  room.setProps(room.props);

  const moved = room.spots.find((s) => s.kind === 'chair' && s.facing === 'right');
  assert.deepEqual({ x: moved.x, y: moved.y }, { x: before.x + 20, y: before.y + 5 });
  assert.equal(room.spots.length, 5, 'seats are rebuilt, not duplicated');
  assert.notDeepEqual(room.blockedAreas, blockedBefore);

  room.setProps(room.props.filter((p) => p !== chair));
  assert.equal(room.spots.length, 4);
});

test('seat reservations survive layout rebuilds and are released when the seat is removed', async () => {
  const room = new Room(await loadRoom('level-1-offices'));
  const world = new World({ roster: [], rooms: [room] });
  const character = {
    id: 'seat-test', name: 'Seat test', tint: '#fff', scale: 1, position: 'Test', species: 'Human',
    accessLevel: '1', employeeID: '1', traits: [], weight: 1, stats: {},
    behavior: { speed: 1, napChance: 0, clumsy: false, social: 0, ghost: false },
  };
  const seat = room.spots.find((spot) => spot.kind === 'chair');
  const agent = world.spawn(character, room, seat);
  agent.setPlan(world, [wait(1000, 'Sitting')]);
  agent.spot = seat;

  const light = room.props.find((prop) => prop.type === 'light');
  const editor = new PropEditor({}, room, () => {});
  editor.selected = light;
  editor.nudge(1, 0);
  assert.equal(agent.spot, seat);
  assert.notEqual(world.freeSpot(room, 'chair')?.prop, seat.prop, 'the occupied seat stays reserved');

  room.setProps(room.props.filter((prop) => prop !== seat.prop));
  world.update(0.1);
  assert.notEqual(agent.spot, seat, 'removing the seat releases the stale reservation');
  assert.ok(!agent.spot || room.spots.includes(agent.spot), 'an immediate new reservation belongs to the rebuilt room');
});

test('editing items keeps the room layout, so creatures keep their current plans', (t) => {
  const room = new Room({
    id: 'lab', name: 'Lab', camera: 'lab', level: 1, width: 240, height: 160, containmentCell: true,
    nav: { floor: Array.from({ length: 160 }, () => [0, 240]), exits: [] }, props: [],
    items: [{ type: 'card_level1', asset: 'item:card_level1', x: 50, y: 105, w: 12, h: 12, flip: false }], links: {},
  });
  const world = new World({ rooms: [room], roster: [], creatureRoster: [toSimCreature({ id: 'observer', data: {
    title: 'Observer', nickname: 'Echo', containmentClass: 'M', type: 'Creature', species: 'Lizard',
  } })] });
  const [creature] = world.creatures;
  Object.assign(creature, { x: 40, y: 80 });
  world.spawn(toSimCharacter({ id: 'target', data: {
    title: 'Target', position: 'Researcher', species: 'Human', accessLevel: 1, employeeID: 1, positiveTraits: [], negativeTraits: [],
  } }), room, { x: 160, y: 80 });
  const editor = new PropEditor({}, room, () => {});
  t.after(() => setRandomSource(null));
  setRandomSource(() => 0);
  creature.update(world, 0.1);
  assert.equal(creature.activity, 'Attacking Target');

  const props = room.props;
  setRandomSource(() => 0.5);
  editor.selected = room.items[0];
  editor.nudge(1, 0);
  editor.flip();
  assert.equal(room.props, props, 'item edits do not rebuild the prop layout');
  creature.update(world, 0.1);
  assert.equal(creature.activity, 'Attacking Target');
  assert.match(editor.snippet(), /"x": 51, "y": 105, "flip": true/);

  editor.remove();
  assert.equal(room.items.length, 0);
  assert.equal(room.props, props);
});

/** A canvas whose sprites are opaque everywhere, so picking hits each object's whole box. */
function opaqueCanvas(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement: () => ({
        getContext: () => ({
          drawImage() {},
          getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
        }),
      }),
    },
  });
}

function groupRoom() {
  const crate = (x, y, extra = {}) => ({ type: 'crate', asset: 'crate', x, y, w: 96, h: 96, flip: false, ...extra });
  const room = new Room({
    id: 'group', name: 'Group', level: 1, camera: 'test', width: 600, height: 400,
    nav: { floor: Array.from({ length: 400 }, () => [0, 600]), exits: [] },
    props: [crate(0, 0), crate(150, 0, { brokenLook: true, start: { broken: true } }), crate(400, 250)],
    items: [{ type: 'can', asset: 'item:can', x: 300, y: 50, w: 12, h: 12, flip: false }],
    links: {},
  });
  const assets = { crate: { width: 96, height: 96 }, 'item:can': { width: 96, height: 96 } };
  return { room, editor: new PropEditor(assets, room, () => {}) };
}

const press = (key, modifiers = {}) => ({ key, shiftKey: false, metaKey: false, ctrlKey: false, ...modifiers });

test('saved layout snapshots track authored items and reset to the saved state even across camera switches', () => {
  const { room, editor } = groupRoom();
  const authored = room.items[0];
  editor.selected = authored;
  editor.nudge(2, 3);
  room.items = room.items.filter((item) => item !== authored);
  const drop = new Item({ type: 'can', asset: 'item:can', x: 10, y: 20, w: 12, h: 12, flip: false });
  room.items.push(drop);
  const prop = room.props[0];
  editor.selected = prop;
  editor.nudge(5, 0);
  const snapshot = editor.snapshot();
  assert.deepEqual(snapshot.layout, JSON.parse(`{${editor.snippet()}}`), 'copy and save use the same authored data');
  assert.deepEqual(snapshot.layout.items, [{ type: 'can', x: 302, y: 53 }],
    'pickups remain authored; runtime drops are not saved');
  editor.nudge(7, 0);
  assert.equal(snapshot.layout.props[0].x, 5, 'later edits cannot change the request payload');
  const other = groupRoom().room;
  editor.setRoom(other);
  editor.markSaved(snapshot);
  assert.equal(editor.isEdited(other), false, 'a completed save does not alter the newly viewed room');
  assert.equal(editor.isEdited(room), true, 'changes made after the request stay unsaved');
  editor.setRoom(room);
  editor.reset();
  assert.equal(room.props[0].x, 5, 'reset uses the saved snapshot, not the initial layout or later edits');
  assert.ok(room.items.includes(drop), 'reset preserves runtime drops');
  assert.ok(!room.items.includes(authored), 'a picked-up item is not respawned by reset');
  assert.equal(editor.isEdited(), false);
  editor.selected = room.props[0];
  editor.nudge(1, 0);
  editor.markSaved(editor.snapshot());
  assert.equal(editor.isEdited(), false, 'a successful save clears the dirty state');
});

test('shift-click builds a group that drags, nudges and cancels together', (t) => {
  opaqueCanvas(t);
  const { room, editor } = groupRoom();
  const [a, b, c] = room.props;
  editor.pointerDown({ x: 10, y: 10 });
  editor.pointerUp();
  editor.pointerDown({ x: 160, y: 10 }, 0, { additive: true });
  editor.pointerUp();
  assert.deepEqual([...editor.selection], [a, b]);
  assert.equal(editor.selected, null, 'single-object controls are off for a group');

  const blocked = room.blockedAreas;
  editor.pointerDown({ x: 10, y: 10 });
  editor.pointerMove({ x: 30, y: 15 });
  assert.equal(room.blockedAreas, blocked, 'navigation is rebuilt on drop, not every drag frame');
  editor.pointerUp();
  assert.deepEqual([[a.x, a.y], [b.x, b.y], [c.x, c.y]], [[20, 5], [170, 5], [400, 250]]);
  assert.deepEqual([...editor.selection], [a, b], 'dragging a member keeps the group');

  editor.key(press('ArrowRight', { shiftKey: true }));
  assert.deepEqual([a.x, b.x], [30, 180]);
  editor.pointerDown({ x: 40, y: 10 });
  editor.pointerMove({ x: 140, y: 110 });
  editor.key(press('Escape'));
  assert.deepEqual([[a.x, a.y], [b.x, b.y]], [[30, 5], [180, 5]], 'Esc mid-drag puts the group back');
  assert.deepEqual([...editor.selection], [a, b]);

  editor.pointerDown({ x: 40, y: 10 });
  editor.pointerUp();
  assert.equal(editor.selected, a, 'a plain click without dragging narrows the group to that object');
  editor.pointerDown({ x: 40, y: 10 }, 0, { additive: true });
  assert.ok(editor.selection.isEmpty, 'shift-clicking a selected object removes it');
});

test('dragging across empty floor box-selects props and items, and Shift adds to the selection', (t) => {
  opaqueCanvas(t);
  const { room, editor } = groupRoom();
  const [a, b, c] = room.props;
  const [can] = room.items;
  editor.pointerDown({ x: 240, y: 120 });
  editor.pointerMove({ x: 241, y: 120 });
  assert.equal(editor.marquee, null, 'tiny movements stay a click');
  editor.pointerMove({ x: 320, y: 20 });
  assert.deepEqual(editor.marquee, { x: 240, y: 20, w: 80, h: 100 });
  assert.deepEqual([...editor.selection], [b, can], 'objects the box touches are selected live');
  editor.pointerUp();
  assert.equal(editor.marquee, null);

  editor.pointerDown({ x: 590, y: 390 }, 0, { additive: true });
  editor.pointerMove({ x: 480, y: 300 });
  editor.pointerUp();
  assert.deepEqual(new Set(editor.selection), new Set([b, can, c]));

  editor.pointerDown({ x: 590, y: 390 });
  editor.pointerUp();
  assert.ok(editor.selection.isEmpty, 'clicking empty floor clears the selection');
  assert.equal(editor.key(press('a', { metaKey: true })), true);
  assert.deepEqual(new Set(editor.selection), new Set([a, b, c, can]));
  assert.equal(editor.key(press('f', { metaKey: true })), false, 'browser shortcuts such as Cmd+F are not taken over');
  assert.ok(room.props.every((prop) => !prop.flip));
});

test('copy and paste duplicate a group under the cursor with its layout and starting state', (t) => {
  opaqueCanvas(t);
  const { room, editor } = groupRoom();
  const [a, b] = room.props;
  const [can] = room.items;
  editor.selection.set([a, b, can]);
  editor.flip();
  assert.equal(editor.key(press('c', { ctrlKey: true })), true);
  a.x = 50;

  editor.pointerMove({ x: 300, y: 380 });
  assert.equal(editor.key(press('v', { metaKey: true })), true);
  const pasted = [...editor.selection];
  assert.equal(pasted.length, 3);
  assert.ok(pasted.every((object) => ![a, b, can].includes(object)), 'the pasted objects are new and selected');
  assert.deepEqual(pasted.map((object) => [object.type, object.x, object.y, object.flip]), [
    ['crate', 144, 284, true], ['crate', 294, 284, true], ['can', 444, 334, true],
  ], 'copied positions, not later edits; the group stands on the cursor');
  assert.equal(pasted[1].start?.broken, true);
  assert.equal(pasted[1].look, 'broken');
  assert.equal(room.props.length, 5);
  assert.ok(room.authoredItems.has(pasted[2]));
  assert.deepEqual(room.blockedAreas.length, room.props.reduce((sum, prop) => sum + prop.blockedAreas.length, 0));
  const snippet = JSON.parse(`{${editor.snippet()}}`);
  assert.equal(snippet.props.length, 5);
  assert.deepEqual(snippet.items.at(-1), { type: 'can', x: 444, y: 334, flip: true });

  editor.remove();
  assert.equal(room.props.length, 3);
  assert.equal(room.items.length, 1);
  editor.pointerLeave();
  editor.paste();
  editor.paste();
  assert.deepEqual([...editor.selection].map((object) => [object.x, object.y]), [[20, 20], [170, 20], [320, 70]],
    'without a cursor each paste steps further from the originals');
  editor.reset();
  assert.equal(room.props.length, 3);
  assert.equal(editor.isEdited(), false);
});

/** A room with a flipped crate, and a second room sharing the crate type, for collision mode. */
function collisionRooms(t) {
  opaqueCanvas(t);
  t.after(() => PROP_COLLISIONS.revert('crate'));
  const crate = (x, y, flip = false) => ({ type: 'crate', asset: 'crate', x, y, w: 96, h: 96, flip });
  const roomWith = (id, props) => new Room({
    id, name: id, level: 1, camera: 'test', width: 400, height: 200,
    nav: { floor: Array.from({ length: 200 }, () => [0, 400]), exits: [] },
    props, links: {},
  });
  const room = roomWith('shown', [crate(100, 0, true)]);
  const other = roomWith('offscreen', [crate(0, 0)]);
  const editor = new PropEditor({ crate: { width: 96, height: 96 } }, room, () => {}, undefined, () => [room, other]);
  editor.pointerDown({ x: 148, y: 48 });
  editor.pointerUp();
  return { room, other, editor, prop: room.props[0] };
}

test('collision mode draws a collision on a flipped prop and shares it with every prop of the type', (t) => {
  const { room, other, editor, prop } = collisionRooms(t);
  assert.equal(editor.key(press('c')), true);
  const collision = editor.collision;
  assert.equal(collision.prop, prop);
  assert.equal(editor.cursorAt({ x: 120, y: 70 }), 'crosshair');
  editor.pointerDown({ x: 110, y: 60 });
  editor.pointerMove({ x: 140, y: 80 });
  assert.equal(room.blockedAreas.length, 0, 'navigation waits for the drop');
  editor.pointerUp();
  assert.deepEqual(PROP_COLLISIONS.of('crate'), [{ x: 56, y: 60, w: 30, h: 20 }], 'saved unflipped and frame-relative');
  assert.deepEqual(room.blockedAreas, [{ x: 110, y: 60, w: 30, h: 20 }]);
  assert.deepEqual(other.blockedAreas, [{ x: 56, y: 60, w: 30, h: 20 }], 'rooms off screen are rebuilt too');
  assert.equal(room.isWalkable({ x: 120, y: 70 }), false);
  assert.equal(editor.cursorAt({ x: 120, y: 70 }), 'move');
  assert.equal(editor.cursorAt({ x: 140, y: 80 }), 'nwse-resize');

  editor.pointerDown({ x: 140, y: 80 });
  editor.pointerMove({ x: 150.4, y: 89.6 });
  editor.pointerUp();
  assert.deepEqual(prop.blockedAreas, [{ x: 110, y: 60, w: 40, h: 30 }], 'handles resize to whole pixels');
  editor.key(press('ArrowRight', { altKey: true }));
  editor.key(press('ArrowLeft'));
  assert.deepEqual(prop.blockedAreas, [{ x: 109, y: 60, w: 41, h: 30 }], 'Alt resizes the screen-right edge; arrows move');
  for (let i = 0; i < 3; i++) editor.key(press('ArrowLeft', { shiftKey: true }));
  assert.deepEqual(prop.blockedAreas, [{ x: 100, y: 60, w: 41, h: 30 }], 'areas stay inside the frame');
  editor.pointerDown({ x: 120, y: 70 });
  editor.pointerMove({ x: 220, y: 70 });
  editor.pointerUp();
  assert.equal(prop.blockedAreas[0].x + prop.blockedAreas[0].w, 196, 'dragged areas stop at the frame edge');

  assert.equal(editor.key(press('z', { metaKey: true })), true);
  assert.deepEqual(prop.blockedAreas, [{ x: 100, y: 60, w: 41, h: 30 }]);
  assert.equal(editor.key(press('z', { metaKey: true, shiftKey: true })), true);
  assert.equal(prop.blockedAreas[0].x, 155);
  assert.deepEqual(other.blockedAreas, PROP_COLLISIONS.of('crate'), 'undo and redo rebuild navigation');
});

test('collision mode keys edit the collision, Esc unwinds step by step, and the mode ends with the selection', (t) => {
  const { room, editor, prop } = collisionRooms(t);
  editor.toggleCollision();
  const collision = editor.collision;
  collision.addPreset('base');
  collision.addPreset('artwork');
  assert.deepEqual(PROP_COLLISIONS.of('crate'), [{ x: 0, y: 72, w: 96, h: 24 }, { x: 0, y: 0, w: 96, h: 96 }]);
  assert.equal(collision.selected, 1);
  assert.equal(editor.key(press('Tab')), true);
  assert.equal(collision.selected, 0);
  editor.key(press('Tab', { shiftKey: true }));
  assert.equal(collision.selected, 1, 'Tab cycles both ways');
  assert.equal(editor.key(press('Delete')), true);
  assert.deepEqual(PROP_COLLISIONS.of('crate'), [{ x: 0, y: 72, w: 96, h: 24 }], 'Delete removes the area, not the prop');
  assert.ok(room.props.includes(prop));
  assert.equal(editor.key(press('f')), true, 'flip stays available');
  assert.equal(prop.flip, false);

  editor.pointerDown({ x: 110, y: 10 });
  editor.pointerMove({ x: 120, y: 20 });
  assert.equal(PROP_COLLISIONS.of('crate').length, 2);
  assert.equal(editor.key(press('Escape')), true);
  assert.equal(PROP_COLLISIONS.of('crate').length, 1, 'Esc cancels a gesture first');
  editor.pointerUp();
  collision.selected = 0;
  assert.equal(editor.key(press('Escape')), true);
  assert.equal(collision.selected, null, 'then deselects the area');
  assert.ok(editor.collision);
  assert.equal(editor.key(press('Escape')), true);
  assert.equal(editor.collision, null, 'then leaves collision mode');
  assert.equal(editor.selected, prop);

  editor.toggleCollision();
  editor.key(press('c'));
  assert.equal(editor.collision, null, 'C toggles the mode off again');
  editor.toggleCollision();
  editor.remove();
  assert.equal(editor.collision, null, 'the mode ends when its prop goes');
  room.setProps([...room.props, prop]);
  editor.pointerDown({ x: 148, y: 48 });
  editor.pointerUp();
  assert.equal(editor.collision, null, 'selecting the prop again does not resume it');
});
