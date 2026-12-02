import assert from 'node:assert/strict';
import test from 'node:test';
import { PropEditor, propsSnippet } from '../src/lib/sim/propEditor.ts';
import { Room } from '../src/lib/sim/room.ts';
import { listPropTypes, loadRoom } from '../src/lib/sim/roomLoader.ts';
import { placeablePropTypes, propTypeOf } from '../src/lib/sim/sprites.ts';
import { World } from '../src/lib/sim/world.ts';
import { wait } from '../src/lib/sim/tasks.ts';
import { Prop } from '../src/lib/sim/prop.ts';
import { toSimCharacter, toSimCreature } from '../src/lib/sim/roster.ts';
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

test('any image in props/ can be placed as decoration, except elevator parts', async () => {
  assert.deepEqual(placeablePropTypes(['plant', 'elevator_door', 'big_elevator_door', 'elevator_lights', 'bench']), [
    'bench', 'big_bathtub', 'big_sink_f', 'chair', 'check_in', 'glass', 'glass_angle', 'glass_half', 'light', 'plant', 'stall', 'table', 'vending_machine',
  ]);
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
    assert.deepEqual(room.blockedAreas, [chair.blockedBounds]);
    assert.equal(room.isWalkable(spot), false, 'chair seats may lie inside their own collision');
    const route = room.route({ x: 100, y: 200 }, spot);
    assert.ok(route);
    assert.equal(route.at(-1), spot, 'seat routes can enter their own prop on the final step');
  };
  assert.deepEqual(Object.values(chair.blockedBounds), ghostCollision);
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
    rect.join() === Object.values(chair.blockedBounds).join()),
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
