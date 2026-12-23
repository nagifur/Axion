import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAssets, PropPicker, Renderer } from '../src/lib/sim/rendering/render.ts';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { CHARACTER_FRAMES, PROP_TYPES } from '../src/lib/sim/rendering/sprites.ts';
import { Prop } from '../src/lib/sim/props/prop.ts';
import { propDepthAt } from '../src/lib/sim/props/propGeometry.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { Remains } from '../src/lib/sim/vore/remains.ts';
import { VORE_TYPES } from '../src/lib/sim/vore/voreTypes.ts';

test('foreground images load as room artwork, not 96px prop sheets', async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Image', original); else delete globalThis.Image;
  });
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: class {
      width = 1070;
      height = 795;
      set src(_url) { this.onload(); }
    },
  });
  const assets = await loadAssets({ 'foreground:dorms:fg_ceiling.png': '/ceiling.png' });
  assert.equal(assets['foreground:dorms:fg_ceiling.png'].width, 1070);
});

test('foreground layers reveal only painted pixels on hover or over selected and followed sprites', (t) => {
  for (const name of ['document', 'window']) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original); else delete globalThis[name];
    });
  }
  const reads = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { devicePixelRatio: 1 } });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const stack = [];
        const ctx = {
          globalAlpha: 1,
          setTransform() {}, fillRect() {}, putImageData() {}, translate() {}, scale() {},
          drawImage(image, ...args) { this.source = image; draws.push({ image, alpha: this.globalAlpha, args }); },
          getImageData(_x, _y, width, height) {
            if (this.source.pixels) reads.push(this.source);
            return { data: this.source.pixels ?? new Uint8ClampedArray(width * height * 4).fill(255) };
          },
          save() { stack.push(this.globalAlpha); },
          restore() { this.globalAlpha = stack.pop(); },
        };
        return { width: 200, height: 160, draws, getContext() { return ctx; } };
      },
    },
  });
  const layer = (x) => {
    const pixels = new Uint8ClampedArray(200 * 160 * 4);
    pixels[(80 * 200 + x) * 4 + 3] = 255;
    return { width: 200, height: 160, pixels };
  };
  const left = layer(85);
  const right = layer(150);
  const backdrop = {};
  const room = {
    id: 'dorm-01', templateId: 'dorm-template', palette: 'level-1', width: 200, height: 160, props: [], doors: [],
    foregrounds: ['fg_ceiling.png', 'fg_wall.png'],
  };
  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas, {
    character: { width: 576, height: 1152 },
    'room:dorm-template/level-1': backdrop, 'room:other': {},
    'foreground:dorm-template/level-1:fg_ceiling.png': left, 'foreground:dorm-template/level-1:fg_wall.png': right,
  }, room);
  const agent = new Agent({ scale: 0.5, behavior: { speed: 1, ghost: false } }, room, { x: 100, y: 120 });
  agent.facing = 'right';
  const sheet = renderer.sheet(0.5);
  sheet.alpha.fill(0);
  const frame = sheet.frames[agent.frame.name];
  sheet.alpha[((frame.y + 8) * sheet.width + frame.x + 9) * 4 + 3] = 255;
  const world = {
    time: 0, actorsIn: (viewed) => viewed === agent.room && !agent.removed ? [agent] : [],
    elevatorFor() {}, particles: { in: () => [] },
  };
  const draw = (reveal = {}) => {
    canvas.draws.length = 0;
    renderer.draw(world, new Map(), reveal);
    assert.equal(canvas.getContext().globalAlpha, 1, 'opacity does not leak into subsequent drawing');
    return canvas.draws.filter(({ image }) => image === left || image === right).map(({ alpha }) => alpha);
  };
  assert.deepEqual(draw(), [1, 1], 'layers are opaque by default');
  assert.equal(canvas.draws[0].image, backdrop);
  assert.equal(canvas.draws[1].image, sheet.normal);
  assert.deepEqual(canvas.draws.slice(2).map(({ image }) => image), [left, right], 'foreground covers occupants in filename order');
  assert.equal(renderer.hitTest(world, 85, 80), agent, 'an obscured agent remains clickable');
  assert.deepEqual(draw({ pointer: { x: 85.8, y: 80.9 } }), [0.2, 1]);
  for (const pointer of [null, { x: 10, y: 10 }, { x: -1, y: 80 }, { x: 200, y: 80 }]) {
    assert.deepEqual(draw({ pointer }), [1, 1], 'leaving painted pixels restores opacity');
  }
  assert.deepEqual(draw({ selected: agent }), [0.2, 1]);
  assert.deepEqual(draw({ followed: agent }), [0.2, 1], 'following reveals without a selection or pointer');
  agent.x = 165;
  assert.deepEqual(draw({ followed: agent }), [1, 0.2], 'following updates as the sprite moves behind another layer');
  agent.x = 185;
  assert.deepEqual(draw({ selected: agent }), [1, 1], 'transparent sprite padding does not reveal a layer');
  agent.x = 100;
  agent.facing = 'left';
  assert.deepEqual(draw({ selected: agent }), [1, 1], 'flipped sprites use their mirrored painted pixels');
  agent.x = 71;
  assert.deepEqual(draw({ selected: agent }), [0.2, 1]);
  for (const [property, value] of [['held', true], ['alpha', 0.1], ['removed', true]]) {
    const before = agent[property];
    agent[property] = value;
    assert.deepEqual(draw({ selected: agent }), [1, 1], 'absent or invisible agents do not reveal');
    agent[property] = before;
  }
  renderer.setRoom({ id: 'other', width: 200, height: 160, props: [], doors: [] });
  assert.deepEqual(draw({ selected: agent }), [], 'a camera without foregrounds is unaffected');
  renderer.setRoom(room);
  assert.deepEqual(draw({ followed: agent }), [0.2, 1], 'returning to a template instance restores its layers');
  assert.deepEqual(reads, [left, right], 'alpha masks are read once and cached across frames and cameras');

  room.foregroundDepths = { 'fg_ceiling.png': 120 };
  agent.x = 100;
  agent.facing = 'right';
  sheet.alpha.fill(255);
  agent.y = 119;
  assert.deepEqual(draw({ selected: agent }), [0.2, 1], 'an actor behind a depth-sorted layer still reveals it');
  assert.deepEqual(canvas.draws.map(({ image }) => image), [backdrop, sheet.normal, left, right]);
  for (const y of [120, 121]) {
    agent.y = y;
    assert.deepEqual(draw({ followed: agent }), [1, 1], 'an actor at or beyond the floor line does not reveal the layer');
    assert.deepEqual(canvas.draws.map(({ image }) => image), [backdrop, left, sheet.normal, right],
      'the actor draws in front of the counter, but behind the unconfigured ceiling');
  }
  assert.deepEqual(draw({ pointer: { x: 85, y: 80 } }), [0.2, 1], 'hover reveal remains available in front');
  agent.y = 119;
  agent.setPlan({}, [{ activity: 'Resting', interruptible: true, sitting: true, update() { return false; } }]);
  agent.spot = { propDepth: 130 };
  agent.update({}, 0);
  assert.deepEqual(draw({ selected: agent }), [1, 1], 'reveal uses the same seat-adjusted depth as actor rendering');
  assert.deepEqual(canvas.draws.map(({ image }) => image), [backdrop, left, sheet.normal, right]);
  agent.setPlan({}, []);
  agent.spot = null;
  room.foregroundDepths['fg_wall.png'] = 110;
  draw();
  assert.deepEqual(canvas.draws.map(({ image }) => image), [backdrop, right, sheet.normal, left],
    'configured foregrounds sort by floor depth rather than filename');
});

test('a room instance draws its shared template image', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original); else delete globalThis.document;
  });
  const draws = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const ctx = {
          setTransform() {}, fillRect() {}, drawImage(image) { draws.push(image); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
          putImageData() {},
        };
        return { width: 0, height: 0, getContext() { return ctx; } };
      },
    },
  });
  const image = {};
  const room = { id: 'cell-01', templateId: 'cell-template', width: 200, height: 100, props: [], doors: [] };
  const renderer = new Renderer(document.createElement('canvas'), { character: { width: 1, height: 1 }, 'room:cell-template': image }, room);
  draws.length = 0;
  renderer.draw({ time: 0, actorsIn: () => [], elevatorFor() {}, particles: { in: () => [] } }, new Map());
  assert.deepEqual(draws, [image]);
});

test('foreground props render and pick above scene objects and all foregrounds, below lighting', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original); else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          globalAlpha: 1,
          setTransform() {}, translate() {}, scale() {}, putImageData() {}, save() {}, restore() {},
          fillRect() { draws.push(this.fillStyle); },
          drawImage(image) { draws.push(image); },
          getImageData(_x, _y, w, h) { return { data: new Uint8ClampedArray(w * h * 4).fill(255) }; },
        };
        return { width: 200, height: 160, draws, getContext() { return ctx; } };
      },
    },
  });
  const backdrop = {};
  const counter = { width: 200, height: 160 };
  const ceiling = { width: 200, height: 160 };
  const normalImage = { width: 96, height: 96 };
  const raisedImage = { width: 96, height: 96 };
  const makeProp = (asset, y, layer) => new Prop({
    type: 'fixture', asset, x: 50, y, w: 96, h: 96, flip: false, layer,
  });
  const normal = makeProp('normal', 45);
  const raised = makeProp('raised', 40, 'foreground');
  const room = {
    id: 'room', width: 200, height: 160, props: [raised, normal], items: [], doors: [],
    foregrounds: ['fg_counter.png', 'fg_ceiling.png'], foregroundDepths: { 'fg_counter.png': 145 },
    visualDarkness: 1,
  };
  const assets = {
    character: { width: 576, height: 1152 }, 'room:room': backdrop,
    'foreground:room:fg_counter.png': counter, 'foreground:room:fg_ceiling.png': ceiling,
    normal: normalImage, raised: raisedImage,
  };
  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas, assets, room);
  const agent = new Agent({ scale: 1, behavior: { speed: 1 } }, room, { x: 100, y: 150 });
  const actorImage = renderer.sheet(1).normal;
  const world = { time: 0, actorsIn: () => [agent], elevatorFor() {}, particles: { in: () => [] } };
  const draw = () => {
    canvas.draws.length = 0;
    renderer.draw(world, new Map());
    return canvas.draws.filter((draw) => draw !== 'rgba(0, 0, 0, 0.22)');
  };
  assert.deepEqual(draw(), ['#05080d', backdrop, normalImage, counter, actorImage, ceiling, raisedImage, 'rgba(0, 0, 0, 0.55)']);
  const picker = new PropPicker(assets);
  assert.equal(picker.atLayout(room, { x: 60, y: 60 }), raised, 'raised props win even with a shallower floor depth');
  normal.layer = 'foreground';
  assert.deepEqual(draw(), ['#05080d', backdrop, counter, actorImage, ceiling, raisedImage, normalImage, 'rgba(0, 0, 0, 0.55)']);
  assert.equal(picker.at(room, { x: 60, y: 60 }), normal, 'foreground props sort amongst themselves');
  normal.layer = 'scene';
  raised.layer = 'scene';
  assert.deepEqual(draw(), ['#05080d', backdrop, raisedImage, normalImage, counter, actorImage, ceiling, 'rgba(0, 0, 0, 0.55)']);
  assert.equal(picker.at(room, { x: 60, y: 60 }), normal, 'normal depth order is restored');
});

test('missing character cells, including rows beyond the sheet, use the placeholder in both scaled sheets', async (t) => {
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalImage) Object.defineProperty(globalThis, 'Image', originalImage); else delete globalThis.Image;
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument); else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'Image', {
    configurable: true,
    value: class {
      width = 192;
      height = 96;
      set src(_url) { this.onload(); }
    },
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) {
            const data = new Uint8ClampedArray(width * height * 4);
            data[3] = 255;
            return { data };
          },
          putImageData() {},
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const assets = await loadAssets({ character: '/character.png', 'missing-texture': '/missing.png' });
  const renderer = new Renderer(document.createElement('canvas'), assets, {});
  const sheet = renderer.sheet(0.8);
  for (const canvas of [sheet.normal, sheet.redEye]) {
    assert.notEqual(canvas.draws[0][0], assets['missing-texture']);
    assert.equal(canvas.draws[1][0], assets['missing-texture'], 'transparent cell');
    assert.equal(canvas.draws[4][0], assets['missing-texture'], 'row outside the image');
    assert.deepEqual(canvas.draws[4].slice(5), [0, 77, 77, 77]);
    assert.ok(sheet.frames.useRight6.y + sheet.frames.useRight6.h <= canvas.height);
  }
});

test('backup power keeps the scene dim and tints it red, with emergency lights glowing above', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  const fills = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const stack = [];
        const ctx = {
          globalCompositeOperation: 'source-over',
          drawImage() { fills.push({ draw: 'image' }); },
          setTransform() {}, putImageData() {}, clearRect() {}, translate() {}, scale() {},
          createRadialGradient() { return { addColorStop() {} }; },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
          fillRect(...rect) { fills.push({ style: this.fillStyle, composite: this.globalCompositeOperation, rect }); },
          save() { stack.push(this.globalCompositeOperation); },
          restore() { this.globalCompositeOperation = stack.pop(); },
        };
        return { width: 0, height: 0, getContext() { return ctx; } };
      },
    },
  });
  const light = new Prop({ type: 'light', asset: 'light', x: 0, y: 0, w: 40, h: 17, flip: false });
  const room = { id: 'room', width: 200, height: 100, darkness: 0, power: 'backup', props: [light], doors: [] };
  light.setPowerSource(() => room.power);
  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas, {
    character: { width: 576, height: 1152 }, 'room:room': {}, light: { width: 192, height: 288 },
  }, room);
  const world = { time: 0, actorsIn: () => [], elevatorFor() {}, particles: { in: () => [] } };
  renderer.draw(world, new Map());
  const dimAt = fills.findIndex((fill) => fill.style === 'rgba(0, 0, 0, 0.55)');
  assert.deepEqual(fills[dimAt], { style: 'rgba(0, 0, 0, 0.55)', composite: 'source-over', rect: [0, 0, 200, 100] });
  assert.equal(fills[dimAt + 1].composite, 'color', 'the dimmed scene gets a red hue layer');
  assert.deepEqual(fills[dimAt + 1].rect, [0, 0, 200, 100]);
  assert.deepEqual(fills.slice(dimAt + 2).map((fill) => fill.draw ?? fill.composite), ['image', 'screen'],
    'the red light is redrawn above the tint, then its halo');
  assert.equal(canvas.getContext().globalCompositeOperation, 'source-over', 'the tint blend does not leak into glows');
  assert.equal(room.darkness, 0, 'the tint is visual only');

  fills.length = 0;
  room.power = 'normal';
  renderer.draw(world, new Map());
  assert.ok(!fills.some((fill) => fill.composite === 'color' || fill.composite === 'screen'), 'normal power has no tint or halo');
});

test('emergency light sprites are red, preserve alpha and framing, and reuse the tinted sheet', (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4).fill(255) }; },
          putImageData(pixels) { this.pixels = pixels; },
          save() {}, restore() {},
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const canvas = document.createElement('canvas');
  const image = { width: 192, height: 288 };
  const renderer = new Renderer(canvas, { character: { width: 576, height: 1152 }, light: image }, {});
  const light = new Prop({ type: 'light', asset: 'light', x: 10, y: 20, w: 40, h: 17, flip: false });
  light.setPowerSource(() => 'backup');
  renderer.drawProp(light, 0);
  const tinted = canvas.draws[0][0];
  assert.deepEqual([...tinted.getContext().pixels.data.slice(0, 4)], [255, 20, 20, 255]);
  assert.deepEqual(canvas.draws[0].slice(1), [28, 39, 40, 17, 10, 20, 40, 17]);
  renderer.drawProp(light, 0.6);
  assert.equal(canvas.draws[1][0], tinted, 'red sheet is cached across frames');
  assert.deepEqual(canvas.draws[1].slice(1, 5), [124, 39, 40, 17]);
  light.break();
  renderer.drawProp(light, 0);
  assert.equal(canvas.draws[2][0], image, 'broken lights keep their broken artwork, not the emergency tint');
});

test('scaled sheets crop each frame before resizing to prevent neighboring-row bleed', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
          putImageData() {},
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const source = { width: 576, height: 1152 };
  const renderer = new Renderer(document.createElement('canvas'), { character: source }, {});
  for (const scale of [0.75, 0.8, 0.85, 0.88, 0.96, 0.97, 1, 1.01, 1.137, 1.2]) {
    const sheet = renderer.sheet(scale);
    assert.equal(renderer.sheet(scale), sheet, 'scaled sheets remain cached');
    for (const image of [sheet.normal, sheet.redEye]) {
      assert.equal(image.draws.length, 34, 'each frame is resized independently');
      Object.entries(CHARACTER_FRAMES).forEach(([name, frame], index) => {
        const scaled = sheet.frames[name];
        assert.deepEqual(image.draws[index].slice(1), [
          frame.x, frame.y, frame.w, frame.h,
          scaled.x, scaled.y, scaled.w, scaled.h,
        ]);
        assert.equal(scaled.anchorX, Math.round(frame.anchorX * scale));
        assert.ok(scaled.x + scaled.w <= image.width && scaled.y + scaled.h <= image.height);
      });
    }

    const agent = new Agent({ scale, behavior: { speed: 1 } }, {}, { x: 200, y: 140 });
    agent.setPlan({}, [{ activity: 'Trip', tripping: true, update() { return false; } }]);
    agent.update({}, 0);
    const height = sheet.frames.tripRight1.h;
    for (const facing of ['right', 'left']) {
      agent.facing = facing;
      assert.deepEqual(renderer.headPosition(agent), {
        x: 200 + Math.round(22 * scale) * (facing === 'left' ? -1 : 1),
        y: 140 - height + Math.round(56 * scale),
        height,
      }, 'prone name tags follow the head at each scale and orientation');
    }
    agent.held = true;
    assert.equal(renderer.headPosition(agent).x, 200, 'a dragged character uses the standing head position');
  }
});

test('normal and big prop depth follows artwork rather than transparent frame padding', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    delete PROP_TYPES.depth_fixture;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4).fill(255) }; },
          putImageData() {}, setTransform() {}, fillRect() {}, save() {}, restore() {},
          translate() {}, scale() {}, clearRect() {},
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const smallImage = { width: 96, height: 96 };
  const bigImage = { width: 192, height: 192 };
  const backdrop = {};
  const assets = { character: { width: 576, height: 1152 }, depth_fixture: smallImage, big_bathtub: bigImage, 'room:room': backdrop };
  for (const [asset, size, image] of [['depth_fixture', 96, smallImage], ['big_bathtub', 192, bigImage]]) {
    PROP_TYPES.depth_fixture = { asset, seats: [{ x: 30, y: 40, facing: 'front' }] };
    const prop = new Prop({
      type: 'depth_fixture', asset, x: 100, y: 80, w: size, h: size, flip: false,
      artBounds: { x: 20, y: 20, w: 40, h: 40 },
    });
    const room = new Room({
      id: 'room', name: 'Room', level: 1, camera: 'test', width: 400, height: 400,
      nav: { floor: Array.from({ length: 400 }, () => [0, 400]), exits: [] }, props: [prop], links: {},
    });
    assert.equal(room.spots[0].propDepth, 140, 'seated occupants share the visible depth anchor');
    const canvas = document.createElement('canvas');
    const renderer = new Renderer(canvas, assets, room);
    const agent = new Agent({ scale: 1, behavior: { speed: 1 } }, room, { x: 140, y: 139 });
    const world = { time: 0, actorsIn() { return [agent]; }, elevatorFor() {}, particles: { in() { return []; } } };
    const sheet = renderer.sheet(1);
    for (const [y, expected] of [
      [139, [backdrop, sheet.normal, image]],
      [140, [backdrop, image, sheet.normal]],
      [144, [backdrop, image, sheet.normal]],
    ]) {
      agent.y = y;
      canvas.draws.length = 0;
      renderer.draw(world, new Map());
      assert.deepEqual(canvas.draws.map((draw) => draw[0]), expected, `${asset}: character feet at ${y}`);
    }
    prop.flip = true;
    canvas.draws.length = 0;
    renderer.draw(world, new Map());
    assert.deepEqual(canvas.draws.map((draw) => draw[0]), [backdrop, image, sheet.normal], 'mirroring preserves depth');
  }

  const front = new Prop({
    type: 'depth_fixture', asset: 'depth_fixture', x: 100, y: 100, w: 96, h: 96, flip: false,
    artBounds: { x: 0, y: 0, w: 80, h: 40 },
  });
  const back = new Prop({
    type: 'depth_fixture', asset: 'big_bathtub', x: 100, y: 80, w: 192, h: 192, flip: false,
    artBounds: { x: 0, y: 20, w: 80, h: 30 },
  });
  assert.equal(new PropPicker(assets).at({ props: [front, back] }, { x: 110, y: 110 }), front,
    'overlapping props are picked by visible depth even when the rear prop has a taller padded frame');
});

test('sloped prop edges sort at each artwork column, including mirrored sprites and picking', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    delete PROP_TYPES.depth_slope;
  });
  PROP_TYPES.depth_slope = {
    asset: 'depth_slope',
    depthLine: { from: { x: 20, y: 80 }, to: { x: 80, y: 30 } },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const stack = [];
        let translation = 0;
        const ctx = {
          drawImage(...args) { draws.push({ args, translation }); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4).fill(255) }; },
          putImageData() {}, setTransform() {}, fillRect() {}, scale() {}, clearRect() {},
          save() { stack.push(translation); },
          restore() { translation = stack.pop(); },
          translate(x) { translation += x; },
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const image = { width: 96, height: 96 };
  const backdrop = {};
  const assets = { character: { width: 576, height: 1152 }, depth_slope: image, flat: image, 'room:room': backdrop };
  const prop = new Prop({
    type: 'depth_slope', asset: 'depth_slope', x: 100, y: 80, w: 96, h: 96, flip: false,
    artBounds: { x: 20, y: 20, w: 60, h: 60 },
  });
  const room = { id: 'room', width: 300, height: 220, props: [prop], doors: [], items: [] };
  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas, assets, room);
  const agent = new Agent({ scale: 1, behavior: { speed: 1 } }, room, { x: 150, y: 140 });
  const world = { time: 0, actorsIn: () => [agent], elevatorFor() {}, particles: { in: () => [] } };
  const sheet = renderer.sheet(1);
  const drawAt = (x) => canvas.draws.findIndex(({ args, translation }) => {
    if (args[0] !== image) return false;
    const left = prop.flip ? translation - args[7] : args[5];
    return x >= left && x < left + args[7];
  });
  for (const [flip, rearX, frontX] of [[false, 120, 179], [true, 175, 116]]) {
    prop.flip = flip;
    canvas.draws.length = 0;
    renderer.draw(world, new Map());
    const actor = canvas.draws.findIndex(({ args }) => args[0] === sheet.normal);
    assert.ok(drawAt(rearX) > actor, 'the deep end is in front of the actor');
    assert.ok(drawAt(frontX) < actor, 'the shallow end is behind the same actor');
    const slices = canvas.draws.filter(({ args }) => args[0] === image);
    assert.equal(slices.reduce((sum, { args }) => sum + args[3], 0), 96, 'each frame column is drawn once');
    if (flip) {
      const { args, translation } = slices[0];
      const screenOffset = translation - args[7] - prop.x;
      assert.equal(args[1], prop.w - screenOffset - args[3], 'flipped slices sample the mirrored source');
    }
  }
  prop.flip = false;
  assert.equal(propDepthAt(prop, 120), 160);
  assert.equal(propDepthAt(prop, 180), 110);
  PROP_TYPES.depth_slope.depthLine.to.x = 20;
  assert.throws(() => propDepthAt(prop, 150), /endpoints must have different x/);
  PROP_TYPES.depth_slope.depthLine.to.x = 80;
  const flat = new Prop({
    type: 'flat', asset: 'flat', x: 100, y: 120, w: 96, h: 96, flip: false,
    artBounds: { x: 20, y: 20, w: 60, h: 10 },
  });
  const picker = new PropPicker(assets);
  assert.equal(picker.at({ props: [prop, flat] }, { x: 125, y: 145 }), prop);
  assert.equal(picker.at({ props: [prop, flat] }, { x: 175, y: 145 }), flat);

  assets['missing-texture'] = { width: 8, height: 8 };
  prop.broken = true;
  canvas.draws.length = 0;
  renderer.draw(world, new Map());
  const placeholderSlices = canvas.draws.filter(({ args }) => args[0] !== backdrop && args[0] !== sheet.normal);
  assert.equal(placeholderSlices.reduce((sum, { args }) => sum + args[3], 0), 96,
    'a missing-state placeholder retains the full frame, including artwork padding');
});

test('a seated character is drawn and picked in front of their chair', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const fills = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4).fill(255) }; },
          putImageData() {},
          setTransform() {},
          fillRect(...args) { fills.push({ style: this.fillStyle, rect: args, afterDraw: draws.length }); },
          save() {},
          restore() {},
          translate() {},
          scale() {},
          clearRect() {},
        };
        return { width: 0, height: 0, draws, fills, getContext() { return ctx; } };
      },
    },
  });
  const chair = { width: 192, height: 288 };
  const backdrop = {};
  const room = {
    id: 'room', width: 400, height: 200, darkness: 0,
    get visualDarkness() { return this.darkness; },
    props: [{ asset: 'chair', x: 100, y: 100, w: 27, h: 38, flip: false }],
  };
  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas, { character: { width: 576, height: 1152 }, chair, 'room:room': backdrop }, room);
  const character = { scale: 1, behavior: { speed: 1 } };
  const seated = new Agent(character, room, { x: 110, y: 135 });
  seated.facing = 'right';
  seated.setPlan({}, [{ activity: 'Resting', interruptible: true, sitting: true, update() { return false; } }]);
  seated.spot = { id: 'chair', kind: 'chair', x: 110, y: 135, facing: 'right', propDepth: 138 };
  seated.update({}, 0);
  const standing = new Agent(character, room, { x: 110, y: 136 });
  const world = { agents: [seated, standing], actorsIn() { return [...this.agents]; }, elevatorFor() {}, particles: { in() { return []; } } };
  renderer.draw(world, new Map());
  const images = canvas.draws.map((draw) => draw[0]);
  const sheet = renderer.sheet(1);
  assert.deepEqual(images, [backdrop, sheet.normal, chair, sheet.normal], 'occupant is drawn after the chair');
  assert.equal(renderer.hitTest(world, 110, 100), seated, 'picking uses the same depth as drawing');
  const second = new Agent(character, room, { x: 110, y: 138 });
  world.agents.push(second);
  assert.equal(renderer.hitTest(world, 110, 100), second, 'the last-drawn character wins at equal depth');

  const dimming = () => canvas.fills.filter((fill) => fill.style === 'rgba(0, 0, 0, 0.55)');
  assert.equal(dimming().length, 0, 'lit rooms are not dimmed');
  room.darkness = 1;
  renderer.draw(world, new Map());
  assert.deepEqual(canvas.fills.at(-1), {
    style: 'rgba(0, 0, 0, 0.55)', rect: [0, 0, room.width, room.height], afterDraw: canvas.draws.length,
  }, 'darkness dims the entire scene after the props and people');
  room.darkness = 0;
  renderer.draw(world, new Map());
  assert.equal(dimming().length, 1, 'restoring light removes the dimming pass');

  world.agents = [seated];
  seated.held = true;
  assert.equal(renderer.isVisible(seated, world), false, 'held sprites are not targets');
  assert.equal(renderer.hitTest(world, 110, 100), null);
  assert.equal(seated.sitting, false, 'pickup uses a standing pose');
  const before = canvas.draws.length;
  renderer.draw(world, new Map());
  assert.equal(canvas.draws.length - before, 2, 'held sprite is omitted from the depth-sorted scene');
  const position = [seated.x, seated.y];
  renderer.drawHeld(seated, { x: 220, y: 170 }, true);
  assert.deepEqual([seated.x, seated.y], position, 'preview does not change simulation coordinates');
  assert.equal(canvas.draws.at(-1)[0], sheet.normal);
  seated.held = false;
  assert.equal(renderer.isVisible(seated, world), true, 'cancelling makes the original sprite visible again');
});

test('remains stand on the floor by their bottom centre, with a stand-in for missing artwork', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
          putImageData() {}, setTransform() {}, fillRect() {}, save() {}, restore() {}, translate() {}, scale() {}, clearRect() {},
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const backdrop = {};
  const bones = { width: 30, height: 20 };
  const missing = { width: 8, height: 8 };
  const room = {
    id: 'hall', width: 200, height: 100, darkness: 0, visualDarkness: 0, props: [],
    remains: [{ x: 100.4, y: 80, asset: 'remains:bones' }, { x: 50, y: 60, asset: 'remains:unknown' }],
  };
  const canvas = document.createElement('canvas');
  const assets = { character: { width: 576, height: 1152 }, 'room:hall': backdrop, 'remains:bones': bones, 'missing-texture': missing };
  const renderer = new Renderer(canvas, assets, room);
  renderer.draw({ agents: [], actorsIn: () => [], elevatorFor() {}, particles: { in: () => [] } }, new Map());
  const [, standIn, pile] = canvas.draws;
  assert.deepEqual(pile, [bones, 85, 60], 'resting on the floor point, further down the room is drawn later');
  assert.deepEqual([standIn[0].width, standIn[0].height, standIn[1], standIn[2]], [24, 16, 38, 44]);
  assert.deepEqual(standIn[0].draws[0], [missing, 0, 0, 8, 8, 0, 0, 24, 16], 'the missing texture, sized like a pile');
});

test('remains are sized by the prey they came from', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
          putImageData() {}, setTransform() {}, fillRect() {}, save() {}, restore() {}, translate() {}, scale() {}, clearRect() {},
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const pile = (scale) => new Remains({
    actor: { character: { id: 'x', name: 'X', scale } }, type: 'oral',
    form: 'bones', disposal: VORE_TYPES.oral.outcomes[0].disposal, items: [], wait: 0,
  });
  const giant = Object.assign(pile(1.2), { x: 100, y: 80 });
  const small = Object.assign(pile(0.5), { x: 50, y: 60 });
  assert.equal(pile(0.85).scale, 1, 'an average-height prey leaves artwork-sized remains');
  const bones = { width: 24, height: 16 };
  const room = { id: 'hall', width: 200, height: 100, darkness: 0, visualDarkness: 0, props: [], remains: [giant, small] };
  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas, { character: { width: 576, height: 1152 }, 'room:hall': {}, 'remains:bones': bones }, room);
  renderer.draw({ agents: [], actorsIn: () => [], elevatorFor() {}, particles: { in: () => [] } }, new Map());
  const [, smallDraw, giantDraw] = canvas.draws;
  assert.deepEqual([smallDraw[0].width, smallDraw[0].height, smallDraw[1], smallDraw[2]], [14, 9, 43, 51]);
  assert.deepEqual([giantDraw[0].width, giantDraw[0].height, giantDraw[1], giantDraw[2]], [34, 23, 83, 57]);
  assert.deepEqual(giantDraw[0].draws[0], [bones, 0, 0, 24, 16, 0, 0, 34, 23]);
});

test('remains are picked by their opaque pixels, front-most pile first', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  const opaque = new Map();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        let source;
        const ctx = {
          drawImage(image) { source = image; },
          getImageData(_x, _y, width, height) {
            const data = new Uint8ClampedArray(width * height * 4);
            // Only the bottom row of each pile is solid.
            if (opaque.get(source)) for (let x = 0; x < width; x++) data[((height - 1) * width + x) * 4 + 3] = 255;
            return { data };
          },
          putImageData() {}, setTransform() {}, fillRect() {}, clearRect() {},
        };
        return { width: 0, height: 0, getContext() { return ctx; } };
      },
    },
  });
  const bones = { width: 20, height: 20 };
  opaque.set(bones, true);
  const back = { x: 100, y: 60, asset: 'remains:bones', actor: 'back' };
  const front = { x: 100, y: 61, asset: 'remains:bones', actor: 'front' };
  const room = { id: 'hall', width: 200, height: 100, props: [], remains: [front, back] };
  const renderer = new Renderer(document.createElement('canvas'), { character: { width: 576, height: 1152 }, 'remains:bones': bones }, room);
  assert.equal(renderer.remainsAt(100, 60), front, 'overlapping piles pick the one drawn on top');
  assert.equal(renderer.remainsAt(100, 50), null, 'transparent pixels are not the pile');
  assert.equal(renderer.remainsAt(150, 60), null);
});

test('hovered remains get the same 1px outline as characters', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement() {
        const draws = [];
        const ctx = {
          drawImage(...args) { draws.push(args); },
          getImageData(_x, _y, width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; },
          putImageData() {}, setTransform() {}, fillRect() {}, save() {}, restore() {}, translate() {}, scale() {}, clearRect() {},
        };
        return { width: 0, height: 0, draws, getContext() { return ctx; } };
      },
    },
  });
  const bones = { width: 30, height: 20 };
  const pile = { x: 100, y: 80, asset: 'remains:bones' };
  const room = { id: 'hall', width: 200, height: 100, darkness: 0, visualDarkness: 0, props: [], remains: [pile] };
  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas, { character: { width: 576, height: 1152 }, 'room:hall': {}, 'remains:bones': bones }, room);
  const world = { agents: [], actorsIn: () => [], elevatorFor() {}, particles: { in: () => [] } };
  renderer.draw(world, new Map());
  const plain = canvas.draws.length;
  canvas.draws.length = 0;
  renderer.draw(world, new Map([[pile, '#ffffff']]));
  const stamps = canvas.draws.slice(1, -1);
  assert.equal(canvas.draws.length, plain + 4, 'four offset stamps around the pile');
  assert.deepEqual(stamps.map(([, , , , , x, y]) => [x, y]), [[84, 60], [86, 60], [85, 59], [85, 61]]);
  assert.deepEqual(canvas.draws.at(-1), [bones, 85, 60], 'the pile is drawn on top of its outline');
});
