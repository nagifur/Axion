import { Creature } from '../../actors/creature.ts';
import { appendEl as el, setText, type EventListeners } from '../monitorDom.ts';
import type { OverviewTile } from './monitorOverviewDeck.ts';
import type { MonitorSelection } from '../monitorSelection.ts';
import { viewportFrame } from '../monitorViewport.ts';
import type { Point } from '../../rooms/navMap.ts';
import { OVERVIEW_ZOOM, toPlan, type Size, type View } from './overviewView.ts';
import type { Renderer } from '../../rendering/render.ts';
import type { Room } from '../../rooms/room.ts';
import { roomTitle } from '../../rooms/roomTitles.ts';
import type { CameraActor, World } from '../../world.ts';

interface InputOptions {
  container: HTMLElement;
  rail: HTMLElement;
  listeners: EventListeners;
  world: World;
  renderer: Renderer;
  selection: MonitorSelection;
  tuning: { dragThreshold: number; wheel: number; keyPan: number };
  active(): boolean;
  busy(): boolean;
  transitioning(): boolean;
  view(): View;
  targetView(): View;
  size(): Size;
  tile(id: string): OverviewTile | undefined;
  currentRoom(): Room;
  dive(room: Room): void;
  pan(view: View, animated: boolean): void;
  zoom(factor: number, anchor: Point, animated: boolean): void;
  reset(): void;
  stepFloor(step: -1 | 1): void;
}

interface Press {
  id: number;
  start: Point;
  view: View;
  moved: boolean;
}

export type OverviewHover = { tile: OverviewTile; actor: CameraActor | null; client: Point };

/** Wheel deltas in lines count this many pixels. */
const WHEEL_LINE_PX = 16;
/** Wheel-zooming in dives into a feed once it is this close to the full-screen scale. */
const DIVE_SCALE_FRACTION = 0.98;
/** Tooltip placement: its offset from the pointer, the gap above the pointer when it flips, the edge margin and the occupants it lists. */
const TIP = { offsetX: 14, offsetY: 18, flipGap: 10, margin: 6, names: 5 };

/** Pointer gestures, keyboard shortcuts and tooltips; the camera controller owns the view. */
export class OverviewInput {
  private readonly options: InputOptions;
  private readonly tip: HTMLElement;
  private press: Press | null = null;
  private suppressClick = false;
  private clickTimer?: ReturnType<typeof setTimeout>;
  private hover: OverviewHover | null = null;

  constructor(options: InputOptions) {
    this.options = options;
    const { container, listeners } = options;
    this.tip = el('div', 'monitor-overview-tip', container);
    this.tip.hidden = true;
    this.tip.setAttribute('aria-hidden', 'true');
    listeners.listen<PointerEvent>(container, 'pointerdown', (event) => this.onPointerDown(event));
    listeners.listen<PointerEvent>(container, 'pointermove', (event) => this.onPointerMove(event));
    listeners.listen<PointerEvent>(container, 'pointerup', (event) => this.onPointerUp(event));
    listeners.listen<PointerEvent>(container, 'pointercancel', (event) => this.onPointerUp(event));
    listeners.listen(container, 'pointerleave', () => this.clearHover());
    listeners.listen<MouseEvent>(container, 'click', (event) => this.onClick(event));
    listeners.listen<MouseEvent>(container, 'dblclick', (event) => this.onDoubleClick(event));
    listeners.listen<WheelEvent>(container, 'wheel', (event) => this.onWheel(event), { passive: false });
    listeners.listen<KeyboardEvent>(container, 'keydown', (event) => this.onKeyDown(event));
  }

  get hovered() { return this.hover; }

  /** Closing or replacing the overview must release a drag even without a pointer-up event. */
  reset() {
    this.endPan();
    clearTimeout(this.clickTimer);
    this.clickTimer = undefined;
    this.suppressClick = false;
    this.clearHover();
  }

  clearHover() {
    this.setHover(null);
  }

  private local(event: { clientX: number; clientY: number }): Point {
    const rect = this.options.container.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private pick(event: MouseEvent): { tile: OverviewTile; actor: CameraActor | null } | null {
    const id = (event.target as Element | null)?.closest?.<HTMLElement>('[data-overview-tile]')?.dataset.overviewTile;
    const tile = id ? this.options.tile(id) : undefined;
    if (!tile) return null;
    const point = toPlan(this.options.view(), this.local(event));
    const { renderer, world } = this.options;
    renderer.attach(tile.canvas, tile.room, 1);
    return { tile, actor: renderer.hitTest(world, point.x - tile.rect.x, point.y - tile.rect.y) };
  }

  private setHover(next: OverviewHover | null) {
    const before = this.hover;
    if (before && before.tile !== next?.tile) {
      before.tile.frame.classList.remove('is-hovered');
      before.tile.button.classList.remove('is-hovered');
    }
    this.hover = next;
    if (next) {
      next.tile.frame.classList.add('is-hovered');
      next.tile.button.classList.add('is-hovered');
      this.options.container.classList.toggle('is-over-actor', !!next.actor);
      this.refreshTip();
    } else {
      this.options.container.classList.remove('is-over-actor');
      this.tip.hidden = true;
    }
  }

  refreshTip() {
    const hovered = this.hover;
    if (!hovered || this.press?.moved || this.options.transitioning()) {
      this.tip.hidden = true;
      return;
    }
    setText(this.tip, this.tipText(hovered));
    this.tip.hidden = false;
    const local = this.local({ clientX: hovered.client.x, clientY: hovered.client.y });
    const size = this.options.size();
    const x = Math.min(local.x + TIP.offsetX, size.width - this.tip.offsetWidth - TIP.margin);
    const y = local.y + TIP.offsetY + this.tip.offsetHeight > size.height
      ? local.y - this.tip.offsetHeight - TIP.flipGap : local.y + TIP.offsetY;
    this.tip.style.transform = `translate(${Math.max(TIP.margin, x)}px, ${Math.max(TIP.margin, y)}px)`;
  }

  private tipText(hovered: OverviewHover): string {
    const { world } = this.options;
    if (hovered.actor) {
      const actor = hovered.actor;
      const kind = actor instanceof Creature ? actor.character.species : actor.character.position;
      return `${actor.character.name}${kind ? ` · ${kind}` : ''}\nClick to select · double-click to follow`;
    }
    const people = world.actorsIn(hovered.tile.room).map((actor) => actor.character.name);
    const list = people.length ? `${people.slice(0, TIP.names).join(', ')}${people.length > TIP.names ? ` +${people.length - TIP.names}` : ''}` : 'Nobody on camera';
    return `${hovered.tile.room.camera} · ${roomTitle(world, hovered.tile.room)}\n${list}`;
  }

  private learned() {
    this.options.container.classList.add('is-hint-done');
  }

  private onPointerDown(event: PointerEvent) {
    if (!this.options.active() || this.options.busy() || event.button !== 0) return;
    if (this.options.rail.contains(event.target as Node)) return;
    this.press = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, view: this.options.view(), moved: false };
  }

  private onPointerMove(event: PointerEvent) {
    if (!this.options.active() || this.options.busy()) return;
    const press = this.press;
    if (press && press.id === event.pointerId) {
      const dx = event.clientX - press.start.x, dy = event.clientY - press.start.y;
      if (!press.moved && Math.hypot(dx, dy) >= this.options.tuning.dragThreshold) {
        press.moved = true;
        this.learned();
        this.options.container.setPointerCapture?.(event.pointerId);
        this.options.container.classList.add('is-panning');
        this.clearHover();
      }
      if (press.moved) {
        this.options.pan({ scale: press.view.scale, x: press.view.x + dx, y: press.view.y + dy }, false);
        return;
      }
    }
    const picked = this.pick(event);
    this.setHover(picked && { ...picked, client: { x: event.clientX, y: event.clientY } });
  }

  private endPan() {
    const press = this.press;
    this.press = null;
    const { container } = this.options;
    container.classList.remove('is-panning');
    if (press && container.hasPointerCapture?.(press.id)) container.releasePointerCapture(press.id);
  }

  private onPointerUp(event: PointerEvent) {
    const press = this.press;
    if (!press || press.id !== event.pointerId) return;
    this.endPan();
    if (press.moved) {
      this.suppressClick = true;
      clearTimeout(this.clickTimer);
      this.clickTimer = setTimeout(() => { this.suppressClick = false; }, 0);
    }
  }

  private onClick(event: MouseEvent) {
    if (!this.options.active() || this.options.busy() || this.suppressClick) return;
    const picked = this.pick(event);
    if (!picked) return;
    event.preventDefault();
    // Keyboard activation always opens the feed; pointer clicks on an actor select them.
    if (event.detail !== 0 && picked.actor) {
      this.options.selection.select(picked.actor);
      this.refreshTip();
      return;
    }
    this.options.dive(picked.tile.room);
  }

  private onDoubleClick(event: MouseEvent) {
    if (!this.options.active() || this.options.busy()) return;
    const picked = this.pick(event);
    if (!picked?.actor) return;
    event.preventDefault();
    const { selection } = this.options;
    selection.select(picked.actor);
    if (selection.followed !== picked.actor) selection.toggleFollowing(picked.actor);
    this.options.dive(picked.tile.room);
  }

  private onWheel(event: WheelEvent) {
    if (!this.options.active()) return;
    // Let the floor list scroll on short screens without zooming the map underneath it.
    if (event.target instanceof Element) {
      const floors = event.target.closest('.monitor-overview-rail-floors');
      if (floors && floors.scrollHeight > floors.clientHeight) return;
    }
    event.preventDefault();
    if (this.options.busy()) return;
    this.learned();
    const size = this.options.size();
    const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? size.height : 1;
    const factor = Math.exp(-event.deltaY * unit * this.options.tuning.wheel);
    this.options.zoom(factor, this.local(event), false);
    const picked = factor > 1 ? this.pick(event) : null;
    if (picked) {
      const frame = viewportFrame(picked.tile.room, size, 1, { x: 0.5, y: 0.5 });
      if (this.options.view().scale >= frame.width / picked.tile.room.width * DIVE_SCALE_FRACTION) this.options.dive(picked.tile.room);
    }
  }

  private onKeyDown(event: KeyboardEvent) {
    const options = this.options;
    if (!options.active()) return;
    const pan = options.tuning.keyPan;
    const moves: Record<string, Point> = {
      ArrowLeft: { x: pan, y: 0 }, ArrowRight: { x: -pan, y: 0 }, ArrowUp: { x: 0, y: pan }, ArrowDown: { x: 0, y: -pan },
    };
    const onTile = (event.target as Element | null)?.closest?.('[data-overview-tile]');
    const size = options.size();
    const anchor = { x: size.width / 2, y: size.height / 2 };
    let handled = true;
    if (event.key === 'Escape') options.dive(options.currentRoom());
    else if (moves[event.key] && !options.busy()) {
      const base = options.targetView();
      options.pan({ ...base, x: base.x + moves[event.key].x, y: base.y + moves[event.key].y }, true);
    } else if (event.key === '+' || event.key === '=') options.zoom(OVERVIEW_ZOOM.step, anchor, true);
    else if (event.key === '-' || event.key === '_') options.zoom(1 / OVERVIEW_ZOOM.step, anchor, true);
    else if (event.key === '0' || event.key === 'Home') options.reset();
    else if (event.key === 'PageUp' || event.key === 'PageDown') options.stepFloor(event.key === 'PageUp' ? 1 : -1);
    else if (event.key === 'Enter' && !onTile && !(event.target as Element | null)?.closest?.('button')) {
      options.dive(this.hover?.tile.room ?? options.currentRoom());
    } else handled = false;
    if (!handled) return;
    this.learned();
    event.preventDefault();
    event.stopPropagation();
  }
}
