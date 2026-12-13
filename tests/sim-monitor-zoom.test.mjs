import assert from 'node:assert/strict';
import test from 'node:test';
import { bindViewport, viewportFrame } from '../src/lib/sim/monitoring/monitorViewport.ts';
import { EventListeners } from '../src/lib/sim/monitoring/monitorDom.ts';

test('fit preserves the whole room and zoom scales it without changing the screen', () => {
  const room = { width: 2000, height: 400 };
  const screen = { width: 800, height: 400 };
  const fit = viewportFrame(room, screen, 1, { x: 0.5, y: 0.5 });
  assert.deepEqual(fit, { width: 800, height: 160, left: 0, top: 120, scale: 0.4 });
  const zoom = viewportFrame(room, screen, 3, { x: 0.5, y: 0.5 });
  assert.ok(Math.abs(zoom.width - 2400) < 1e-9);
  assert.ok(Math.abs(zoom.height - 480) < 1e-9);
  assert.ok(Math.abs(zoom.left + 800) < 1e-9);
  assert.ok(Math.abs(zoom.top + 40) < 1e-9);
});

test('manual pan clamps to room edges, while following centers subjects even at edges', () => {
  const room = { width: 1000, height: 500 };
  const screen = { width: 800, height: 400 };
  for (const center of [{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 0.3, y: 0.7 }]) {
    const frame = viewportFrame(room, screen, 2, center, true);
    assert.equal(frame.left + center.x * frame.width, screen.width / 2);
    assert.equal(frame.top + center.y * frame.height, screen.height / 2);
  }
  const left = viewportFrame(room, screen, 2, { x: -1, y: -1 });
  assert.equal(left.left, 0);
  assert.equal(left.top, 0);
  const right = viewportFrame(room, screen, 2, { x: 2, y: 2 });
  assert.equal(right.left, -800);
  assert.equal(right.top, -400);
});

function setup() {
  const node = () => Object.assign(new EventTarget(), {
    style: { removeProperty(key) { delete this[key]; } },
    classList: { toggle() {}, remove() {} },
  });
  const stage = node();
  const screen = { clientWidth: 800, clientHeight: 400 };
  const controls = Object.fromEntries(['zoom-in', 'zoom-out', 'zoom-reset', 'zoom-level'].map((key) => [key, node()]));
  const root = { querySelector(selector) {
    if (selector === '[data-monitor-screen]') return screen;
    return controls[selector.slice('[data-monitor-'.length, -1)];
  } };
  const listeners = new EventListeners();
  const viewport = bindViewport(root, stage, listeners);
  viewport.update({ width: 1000, height: 500 }, null);
  const click = (key) => controls[key].dispatchEvent(new Event('click'));
  return { viewport, controls, stage, screen, listeners, click };
}

test('zoom controls cap at 4x, reset to fit, lock during pickup/editor and clean up', () => {
  const { viewport, controls, stage, listeners, click } = setup();
  assert.equal(controls['zoom-out'].disabled, true);
  for (let i = 0; i < 8; i++) click('zoom-in');
  assert.equal(viewport.zoom, 4);
  assert.equal(controls['zoom-in'].disabled, true);
  assert.equal(controls['zoom-level'].textContent, '400%');
  const previous = { ...stage.style };
  viewport.update(undefined, { x: 50, y: 30 }, true);
  assert.equal(controls['zoom-reset'].disabled, true);
  assert.equal(stage.style.left, previous.left, 'pickup must not move the view');
  click('zoom-reset');
  assert.equal(viewport.zoom, 4);
  viewport.update(undefined, null, false);
  click('zoom-reset');
  assert.equal(viewport.zoom, 1);
  assert.equal(stage.style.width, '800px');
  assert.equal(stage.style.left, '0px');
  listeners.dispose();
  click('zoom-in');
  assert.equal(viewport.zoom, 1);
  viewport.dispose();
  assert.equal(stage.style.width, undefined);
});

test('following updates immediately at rest, survives resizing, and manual camera changes reset pan', () => {
  const { viewport, stage, screen, click } = setup();
  click('zoom-in');
  viewport.update(undefined, { x: 100, y: 100 });
  assert.ok(Math.abs(parseFloat(stage.style.left) + 100 * 1.2 - 400) < 1e-9);
  viewport.update(undefined, { x: 300, y: 200 });
  assert.ok(Math.abs(parseFloat(stage.style.left) + 300 * 1.2 - 400) < 1e-9);
  screen.clientWidth = 600;
  screen.clientHeight = 300;
  viewport.update();
  assert.ok(Math.abs(parseFloat(stage.style.left) + 300 * 0.9 - 300) < 1e-9);
  viewport.pan(-10000, -10000);
  assert.ok(Math.abs(parseFloat(stage.style.left) + 300) < 1e-9);
  viewport.cameraChanged();
  viewport.update({ width: 2000, height: 1000 }, null);
  assert.equal(viewport.zoom, 1.5);
  assert.ok(Math.abs(parseFloat(stage.style.left) + 150) < 1e-9);
});

test('zooming out of a fitted room opens the floor overview, which then owns the zoom controls', () => {
  const { viewport, controls, click } = setup();
  const calls = [];
  const floor = {
    active: false, available: true, canZoomOut: true, canReset: false,
    enter() { calls.push('enter'); this.active = true; },
    zoomIn() { calls.push('in'); },
    zoomOut() { calls.push('out'); },
    reset() { calls.push('reset'); },
  };
  viewport.setFloor(floor);
  assert.equal(controls['zoom-out'].disabled, false, 'zoom out is offered at 100%');
  click('zoom-in');
  click('zoom-out');
  assert.equal(viewport.zoom, 1);
  assert.deepEqual(calls, [], 'zooming out of a zoomed room only goes back to 100% first');
  click('zoom-out');
  assert.deepEqual(calls, ['enter']);
  assert.equal(controls['zoom-level'].textContent, 'Floor');
  assert.equal(viewport.canPan, false);
  click('zoom-in');
  click('zoom-out');
  click('zoom-reset');
  assert.deepEqual(calls, ['enter', 'in', 'out', 'reset']);
  floor.active = false;
  floor.available = false;
  viewport.refreshControls();
  assert.equal(controls['zoom-out'].disabled, true, 'unavailable while carrying someone or editing');
  assert.equal(controls['zoom-level'].textContent, '100%');
});
