import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DrawBudget, clampView, fitView, frameView, glideDuration, glidePath, interpolateView, linkState, pointAlong, scheduleTiles,
  slidePath, toPlan, toScreen, zoomAbout, CAMERA_GLIDE, LIFT_RIDE, levelAt, liftDuration,
} from '../src/lib/sim/monitoring/overview/overviewView.ts';

const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, `${message}: ${a} vs ${b}`);

test('fitting centres the whole plan inside the margin', () => {
  const view = fitView({ width: 1000, height: 200 }, { width: 520, height: 300 }, 10);
  close(view.scale, 0.5, 'width limits');
  close(view.x, 10, 'left margin');
  close(view.y, 100, 'centred vertically');
});

test('fitting can keep a band at the top of the screen clear', () => {
  const view = fitView({ width: 400, height: 400 }, { width: 600, height: 300 }, 10, 100);
  close(view.scale, 0.45, 'height below the band limits');
  close(view.y, 110, 'starts below the band');
  close(view.x, 210, 'centred horizontally');
});

test('framing maps a plan rect exactly onto a screen rect', () => {
  const view = frameView({ x: 200, y: 100, w: 400, h: 200 }, { x: 10, y: 20, w: 800, h: 400 });
  assert.deepEqual(toScreen(view, { x: 200, y: 100 }), { x: 10, y: 20 });
  assert.deepEqual(toScreen(view, { x: 600, y: 300 }), { x: 810, y: 420 });
});

test('zooming keeps the point under the cursor still and respects the limits', () => {
  const view = { scale: 0.5, x: 30, y: -20 };
  const anchor = { x: 140, y: 90 };
  const under = toPlan(view, anchor);
  const zoomed = zoomAbout(view, 1.7, anchor, { min: 0.1, max: 3 });
  close(zoomed.scale, 0.85, 'scale');
  const after = toScreen(zoomed, under);
  close(after.x, anchor.x, 'x');
  close(after.y, anchor.y, 'y');
  assert.equal(zoomAbout(view, 100, anchor, { min: 0.1, max: 3 }).scale, 3);
  assert.equal(zoomAbout(view, 0.001, anchor, { min: 0.1, max: 3 }).scale, 0.1);
});

test('panning cannot lose the plan off screen', () => {
  const plan = { width: 1000, height: 500 };
  const screen = { width: 400, height: 200 };
  const far = clampView({ scale: 1, x: 5000, y: -5000 }, plan, screen, 0.25);
  assert.equal(far.x, 300, 'a quarter of the screen still shows plan on the right');
  assert.equal(far.y, -450, 'and at the bottom');
  const inside = { scale: 1, x: -100, y: -50 };
  assert.deepEqual(clampView(inside, plan, screen), inside);
});

test('transitions zoom geometrically while the focus point glides in a straight line', () => {
  const from = { scale: 4, x: -1000, y: -500 };
  const to = { scale: 0.25, x: 20, y: 10 };
  const focus = { x: 300, y: 150 };
  assert.equal(interpolateView(from, to, 0, focus), from);
  assert.equal(interpolateView(from, to, 1, focus), to);
  const mid = interpolateView(from, to, 0.5, focus);
  close(mid.scale, 1, 'halfway in log scale');
  const start = toScreen(from, focus), end = toScreen(to, focus), now = toScreen(mid, focus);
  close(now.x, (start.x + end.x) / 2, 'focus x');
  close(now.y, (start.y + end.y) / 2, 'focus y');
});

test('the tile scheduler skips off-screen feeds and draws never-drawn, then most overdue, first', () => {
  const order = scheduleTiles([
    { id: 'a', age: 100, visible: true, weight: 1 },
    { id: 'b', age: 40, visible: true, weight: 4 },
    { id: 'c', age: Infinity, visible: true, weight: 0.1 },
    { id: 'd', age: Infinity, visible: false, weight: 9 },
    { id: 'e', age: 100, visible: true, weight: 1 },
  ]);
  assert.deepEqual(order, ['c', 'b', 'a', 'e']);
});

test('the draw budget backs off on slow frames and recovers on fast ones', () => {
  const budget = new DrawBudget(6, 2, 10);
  for (let i = 0; i < 20; i++) budget.frame(40);
  assert.equal(budget.ms, 2);
  for (let i = 0; i < 100; i++) budget.frame(12);
  assert.equal(budget.ms, 10);
  budget.frame(20);
  assert.equal(budget.ms, 10, 'frames in between leave it alone');
});

test('connectors show the most urgent door state, and doorways read as open', () => {
  const door = (state) => ({ broken: false, powered: true, passable: false, ...state });
  assert.equal(linkState(undefined), 'open');
  assert.equal(linkState(door({})), 'closed');
  assert.equal(linkState(door({ passable: true })), 'open');
  assert.equal(linkState(door({ passable: true, powered: false })), 'unpowered');
  assert.equal(linkState(door({ broken: true, powered: false })), 'broken');
});

test('points along a polyline are measured by distance', () => {
  const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 300 }];
  assert.deepEqual(pointAlong(points, 0), { x: 0, y: 0 });
  assert.deepEqual(pointAlong(points, 0.25), { x: 100, y: 0 });
  assert.deepEqual(pointAlong(points, 0.5), { x: 100, y: 100 });
  assert.deepEqual(pointAlong(points, 1), { x: 100, y: 300 });
});

test('a glide starts and lands exactly on its two views', () => {
  const screen = { width: 800, height: 450 };
  const from = frameView({ x: 0, y: 0, w: 400, h: 225 }, { x: 0, y: 0, w: 800, h: 450 });
  const to = frameView({ x: 460, y: 0, w: 400, h: 225 }, { x: 0, y: 0, w: 800, h: 450 });
  const path = glidePath(from, to, screen);
  assert.deepEqual(path.at(0), from);
  assert.deepEqual(path.at(1), to);
  assert.ok(Math.abs(path.at(1 - 1e-9).x - to.x) < 0.01, 'continuous into the landing');
});

test('a glide pulls back to travel, further for a longer hop', () => {
  const screen = { width: 800, height: 450 };
  const room = (x) => frameView({ x, y: 0, w: 400, h: 225 }, { x: 0, y: 0, w: 800, h: 450 });
  const widest = (path) => Math.min(...Array.from({ length: 41 }, (_, i) => path.at(i / 40).scale));
  const near = glidePath(room(0), room(460), screen);
  const far = glidePath(room(0), room(2400), screen);
  assert.ok(widest(near) < room(0).scale, 'zooms out a little for a neighbour');
  assert.ok(widest(far) < widest(near), 'and further for a room across the floor');
  assert.ok(far.length > near.length);
  assert.ok(glideDuration(far.length) > glideDuration(near.length));
  assert.ok(glideDuration(1e6) <= CAMERA_GLIDE.max && glideDuration(0) >= CAMERA_GLIDE.min);
  // Midway along a level hop, the camera is between the rooms and level with them.
  const middle = toPlan(near.at(0.5), { x: 400, y: 225 });
  close(middle.x, 430, 'halfway across');
  close(middle.y, 112.5, 'no drift off the line');
});

test('a glide between views on the same centre is a pure zoom', () => {
  const screen = { width: 800, height: 450 };
  const from = { scale: 1, x: 0, y: 0 };
  const to = zoomAbout(from, 4, { x: 400, y: 225 }, { min: 0.1, max: 10 });
  const path = glidePath(from, to, screen);
  close(path.at(0.5).scale, 2, 'geometric halfway');
  assert.deepEqual(toPlan(path.at(0.5), { x: 400, y: 225 }), { x: 400, y: 225 });
});

test('a slide through a door runs straight and level, with only a slight pull back', () => {
  const screen = { width: 800, height: 450 };
  const room = (x, y) => frameView({ x, y, w: 400, h: 225 }, { x: 0, y: 0, w: 800, h: 450 });
  const from = room(0, 0), to = room(400, 140);
  const path = slidePath(from, to, screen, 0.1);
  assert.deepEqual(path.at(0), from);
  assert.deepEqual(path.at(1), to);
  for (const t of [0.25, 0.5, 0.75]) {
    const centre = toPlan(path.at(t), { x: 400, y: 225 });
    close(centre.x, 200 + 400 * t, `straight at ${t}`);
    close(centre.y, 112.5 + 140 * t, `straight at ${t}`);
  }
  close(path.at(0.5).scale, from.scale / 1.1, 'pulls back by the given fraction mid-way');
  assert.ok(path.length < glidePath(from, to, screen).length, 'quicker than flying over');
});

test('fitting leaves room for a panel down the right edge', () => {
  const view = fitView({ width: 400, height: 100 }, { width: 520, height: 300 }, 10, 0, 100);
  close(view.scale, 1, 'width left of the panel limits');
  close(view.x, 10, 'centred in what is left');
});

test('the lift indicator reads the level between floors as the camera passes', () => {
  const floors = [{ level: 2, y: 900 }, { level: 0, y: 100 }, { level: 1, y: 500 }];
  assert.equal(levelAt(floors, 0), 0);
  close(levelAt(floors, 300), 0.5, 'halfway down to L1');
  close(levelAt(floors, 800), 1.75, 'most of the way to L2');
  assert.equal(levelAt(floors, 2000), 2);
  assert.equal(levelAt([], 50), 0);
});

test('longer lift rides take longer, up to a cap, whichever way they go', () => {
  assert.ok(liftDuration(2) > liftDuration(1));
  assert.equal(liftDuration(-1), liftDuration(1));
  assert.equal(liftDuration(50), LIFT_RIDE.max);
});
