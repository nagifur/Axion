import test from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/lib/sim/actors/agent.ts';
import { InteractionFeedback } from '../src/lib/sim/monitoring/feedback/feedback.ts';
import {
  cueLength, dropCue, feedbackColor, formatCueText,
} from '../src/lib/sim/monitoring/feedback/feedbackCues.ts';
import {
  CARRY_FEEL, EASINGS, FEEDBACK_CUES, FEEDBACK_PALETTE, RETICLES,
} from '../src/lib/sim/monitoring/feedback/feedbackTuning.ts';
import { bindSelection } from '../src/lib/sim/monitoring/monitorSelection.ts';

const room = { width: 400, height: 200 };
const agent = (name = 'Tester') => new Agent({ name, tint: '#123456', scale: 1, behavior: { speed: 1 } }, room, { x: 100, y: 120 });
const prop = (overrides = {}) => ({
  type: 'coffee_machine', broken: false, kind: {}, dispensing: null, switchable: false, on: false, ...overrides,
});
const propDrop = (overrides) => ({ kind: 'prop', room, point: { x: 1, y: 1 }, prop: prop(overrides), label: 'Use' });

test('drops map to the cue that describes what happened', () => {
  const floor = { kind: 'floor', room, point: { x: 1, y: 1 }, label: 'Place here' };
  assert.equal(dropCue(floor, true).id, 'drop:floor');
  assert.equal(dropCue({ ...floor, kind: 'fall' }, true).id, 'drop:fall');
  assert.deepEqual(dropCue({ kind: 'invalid', label: 'Drop on open floor' }, false),
    { id: 'drop:invalid', vars: { reason: 'Drop on open floor' } });
  assert.equal(dropCue(floor, false).id, 'drop:invalid', 'a refused placement is a failed drop whatever the target');
  assert.equal(dropCue(floor, true, 'recontained').id, 'drop:recontained');
  assert.equal(dropCue(floor, true, 'escaped').id, 'drop:escaped');
  assert.deepEqual(dropCue({ kind: 'agent', room, point: { x: 1, y: 1 }, partner: agent('Ada'), label: '' }, true),
    { id: 'drop:agent', vars: { partner: 'Ada' } });
  assert.deepEqual(dropCue({ kind: 'seat', room, point: { x: 1, y: 1, prop: prop({ type: 'office-chair' }) }, label: '' }, true),
    { id: 'drop:seat', vars: { prop: 'office chair' } });

  assert.equal(dropCue(propDrop({ broken: true, switchable: true }), true).id, 'drop:prop-hazard');
  assert.equal(dropCue(propDrop({ kind: { occupancy: {} } }), true).id, 'drop:prop-use');
  assert.equal(dropCue(propDrop({ kind: { checkIn: {} } }), true).id, 'drop:prop-use');
  assert.deepEqual(dropCue(propDrop({ dispensing: 'energy_drink' }), true).vars,
    { prop: 'coffee machine', item: 'energy drink' });
  assert.deepEqual(dropCue(propDrop({ switchable: true, on: true }), true),
    { id: 'drop:prop-switch', vars: { prop: 'coffee machine', state: 'off' } });
  assert.equal(dropCue(propDrop({}), true).id, 'drop:prop-inspect');
});

test('every drop cue fills its popup text completely', () => {
  const targets = [
    [{ kind: 'floor', room, point: { x: 1, y: 1 }, label: '' }, true, 'escaped'],
    [{ kind: 'floor', room, point: { x: 1, y: 1 }, label: '' }, true, 'recontained'],
    [{ kind: 'invalid', label: 'No drop target' }, false, null],
    [{ kind: 'agent', room, point: { x: 1, y: 1 }, partner: agent('Ada'), label: '' }, true, null],
    [{ kind: 'seat', room, point: { x: 1, y: 1, prop: prop() }, label: '' }, true, null],
    [propDrop({ broken: true }), true, null],
    [propDrop({ dispensing: 'cola' }), true, null],
    [propDrop({ switchable: true }), true, null],
    [propDrop({ kind: { occupancy: {} } }), true, null],
    [propDrop({}), true, null],
  ];
  for (const [target, placed, transfer] of targets) {
    const { id, vars } = dropCue(target, placed, transfer);
    const popup = FEEDBACK_CUES[id].popup;
    if (!popup) continue;
    const text = formatCueText(popup.text, vars);
    assert.ok(text && !/[{}]/.test(text), `${id} renders "${text}"`);
  }
  assert.equal(formatCueText('{prop} {state}', { prop: 'lamp' }), 'lamp', 'missing values collapse cleanly');
});

test('tuning tables only reference colours and easings that exist', () => {
  const colors = new Set([...Object.keys(FEEDBACK_PALETTE), 'tint']);
  const check = (color, where) => assert.ok(colors.has(color), `${where}: unknown colour ${color}`);
  for (const [id, cue] of Object.entries(FEEDBACK_CUES)) {
    assert.ok(cueLength(cue) > 0 || cue.popup, `${id} does something`);
    for (const ring of cue.rings ?? []) {
      check(ring.color, id);
      assert.ok(ring.ease in EASINGS && ring.duration > 0, `${id} ring`);
    }
    for (const color of cue.sparks?.colors ?? []) check(color, id);
    for (const part of [cue.flash, cue.popup, cue.mark, cue.tether]) if (part) check(part.color, id);
    if (cue.popup) assert.ok(cue.popup.duration > 0, `${id} popup`);
  }
  for (const [id, reticle] of Object.entries(RETICLES)) {
    check(reticle.color, id);
    if (reticle.snap) assert.ok(reticle.snap.ease in EASINGS, `${id} snap`);
  }
  assert.ok(CARRY_FEEL.liftIn.ease in EASINGS);
  assert.equal(feedbackColor('tint', agent()), '#123456');
});

test('cues respect their cooldown so double-clicks do not stack', () => {
  const feedback = new InteractionFeedback({ reducedMotion: () => false });
  const actor = agent();
  assert.equal(feedback.cue('select', actor), true);
  assert.equal(feedback.cue('select', actor), false, 'the second click of a double-click is ignored');
  assert.equal(feedback.cue('select', agent('Other')), true, 'cooldowns are per actor');
  for (let waited = 0; waited <= FEEDBACK_CUES.select.cooldown; waited += 0.05) feedback.update(0.05);
  assert.equal(feedback.cue('select', actor), true);
});

test('landing squash settles back to the plain sprite', () => {
  const feedback = new InteractionFeedback({ reducedMotion: () => false });
  const actor = agent();
  assert.equal(feedback.pose(actor), null);
  feedback.dropped(actor, { kind: 'floor', room, point: { x: 1, y: 1 }, label: '' }, true, null);
  const landing = feedback.pose(actor);
  assert.ok(landing.scaleX > 1 && landing.scaleY < 1, 'lands wide and short');
  for (let i = 0; i < 20; i++) feedback.update(0.05);
  assert.equal(feedback.pose(actor), null, 'nothing lingers after the cue ends');
});

test('reduced motion keeps colour cues but drops movement', () => {
  const feedback = new InteractionFeedback({ reducedMotion: () => true });
  const actor = agent();
  feedback.cue('drop:recontained', actor);
  feedback.cue('refused', actor);
  assert.equal(feedback.pose(actor), null, 'no squash, hop or shake');
  assert.equal(feedback.sparks.length, 0, 'no debris');
  const highlights = feedback.decorate(new Map());
  assert.equal(highlights.get(actor), FEEDBACK_PALETTE.warn, 'flashes still mark the actor, steadily');
});

test('selection and follow brackets fade, and camera changes do not restart them', () => {
  const feedback = new InteractionFeedback({ reducedMotion: () => false });
  const actor = agent();
  const otherRoom = { ...room };
  const scene = { world: {}, viewed: room, selected: actor, followed: null, hovered: actor };
  const renderer = { actorBounds: () => ({ x: 10, y: 10, w: 30, h: 40 }), isTagVisible: () => scene.viewed === actor.room };
  const draw = () => {
    const pixels = [];
    feedback.draw({
      save() {}, restore() {},
      fillRect(_x, _y, width) { pixels.push({ width, alpha: this.globalAlpha }); },
    }, renderer, scene);
    return pixels;
  };
  const step = (frames) => { for (let i = 0; i < frames; i++) feedback.update(0.05); };
  const bracketAlpha = () => Math.max(0, ...draw().filter(({ width }) => width === 1).map(({ alpha }) => alpha));
  const scanAlpha = () => draw().find(({ width }) => width > 1)?.alpha ?? 0;

  feedback.selectionChanged({ type: 'select', actor, repeat: false });
  step(6);
  const selectedAlpha = bracketAlpha();
  assert.ok(selectedAlpha > 0);
  step(4);
  assert.ok(bracketAlpha() > 0 && bracketAlpha() < selectedAlpha);
  step(4);
  assert.deepEqual(draw(), [], 'no brackets even with the pointer still on the selected actor');

  scene.followed = actor;
  feedback.selectionChanged({ type: 'follow', actor });
  step(8);
  const trackingAlpha = scanAlpha();
  assert.ok(trackingAlpha > 0);
  step(4);
  assert.ok(scanAlpha() > 0 && scanAlpha() < trackingAlpha);
  step(5);
  assert.deepEqual(draw(), [], 'both the brackets and scanner have ended');

  scene.viewed = otherRoom;
  assert.deepEqual(draw(), []);
  actor.room = otherRoom;
  step(2);
  assert.deepEqual(draw(), [], 'the tracking reticle does not return when the actor comes back into view');
  scene.followed = null;
  feedback.selectionChanged({ type: 'unfollow', actor });
  assert.deepEqual(draw(), [], 'stopping follow does not resurrect expired brackets');

  feedback.selectionChanged({ type: 'select', actor, repeat: true });
  step(2);
  assert.ok(bracketAlpha() > 0, 'explicitly selecting again shows fresh brackets');
});

test('reduced motion shows brief brackets without a moving scan line', () => {
  const feedback = new InteractionFeedback({ reducedMotion: () => true });
  const actor = agent();
  const scene = { world: {}, viewed: room, selected: null, followed: actor, hovered: null };
  const renderer = { actorBounds: () => ({ x: 10, y: 10, w: 30, h: 40 }), isTagVisible: () => true };
  const widths = [];
  const ctx = { save() {}, restore() {}, fillRect(_x, _y, width) { widths.push(width); } };
  feedback.selectionChanged({ type: 'follow', actor });
  feedback.draw(ctx, renderer, scene);
  assert.ok(widths.length > 0 && widths.every((width) => width === 1));
  widths.length = 0;
  for (let i = 0; i < 9; i++) feedback.update(0.1);
  feedback.draw(ctx, renderer, scene);
  assert.deepEqual(widths, []);
});

test('an invalid drop stamps the reason where it was released and snaps the actor back', () => {
  const feedback = new InteractionFeedback({ reducedMotion: () => false });
  const actor = agent();
  feedback.pickedUp(actor);
  feedback.dropped(actor, { kind: 'invalid', label: 'No drop target' }, false, null, { room, point: { x: 300, y: 50 } });
  const ids = feedback.cues.map((cue) => cue.id);
  assert.deepEqual(ids, ['pickup', 'drop:invalid', 'snap-back']);
  assert.equal(feedback.cues[1].actor, null);
  assert.deepEqual(feedback.cues[1].point, { x: 300, y: 50 });
  assert.equal(feedback.cues[2].actor, actor);
  assert.ok(feedback.pose(actor).offsetX !== undefined);
});

test('selection reports changes, but only real ones', () => {
  const changes = [];
  const root = { querySelector: () => null };
  const world = { interact() {} };
  const selection = bindSelection(root, world, { listen() {} }, () => {}, () => {}, (change) => changes.push(change));
  const actor = agent();
  actor.character.href = undefined;
  selection.stopFollowing();
  selection.clear();
  assert.deepEqual(changes, [], 'clearing nothing is silent');
  selection.select(actor);
  selection.select(actor);
  selection.toggleFollowing(actor);
  selection.toggleFollowing(actor);
  selection.clear();
  assert.deepEqual(changes.map(({ type, repeat }) => repeat === undefined ? type : `${type}:${repeat}`),
    ['select:false', 'select:true', 'follow', 'unfollow', 'clear']);
});
