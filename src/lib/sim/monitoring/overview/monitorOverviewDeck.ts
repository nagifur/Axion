import type { FloorPlan, PlanDoor, PlanRoom } from './floorPlan.ts';
import { appendEl as el, setText } from '../monitorDom.ts';
import type { Point, Rect } from '../../rooms/navMap.ts';
import { linkState, screenRect, type DoorLike, type LinkState, type View } from './overviewView.ts';
import type { Room } from '../../rooms/room.ts';
import { roomTitle } from '../../rooms/roomTitles.ts';
import type { World } from '../../world.ts';

/** Room label detail by on-screen tile width; first match wins. */
export const OVERVIEW_LABELS = [
  { minWidth: 190, detail: 'full' },
  { minWidth: 84, detail: 'compact' },
  { minWidth: 0, detail: 'minimal' },
] as const;

export interface OverviewTile {
  room: Room;
  rect: PlanRoom;
  deck: FloorDeck;
  button: HTMLButtonElement;
  canvas: HTMLCanvasElement;
  frame: HTMLElement;
  title: HTMLElement;
  count: HTMLElement;
  chips: HTMLElement;
  drawnAt: number;
  occupants: number;
  detail: string;
  state: string;
}

interface Connector {
  element: SVGElement;
  doors: (DoorLike | undefined)[];
  state: LinkState | null;
}

/** One floor's feeds and labels. Lift rides translate decks without changing their local geometry. */
export class FloorDeck {
  readonly plan: FloorPlan;
  readonly element: HTMLElement;
  readonly labels: HTMLElement;
  readonly tiles = new Map<string, OverviewTile>();
  private readonly connectors: Connector[] = [];
  private readonly bankLabels: { rect: Rect; element: HTMLElement }[] = [];
  offset: Point = { x: 0, y: 0 };

  constructor(plan: FloorPlan, world: World, plane: HTMLElement, labelLayer: HTMLElement) {
    this.plan = plan;
    const element = this.element = el('div', 'monitor-overview-deck', plane);
    element.style.width = `${plan.width}px`;
    element.style.height = `${plan.height}px`;
    const links = svg('svg', 'monitor-overview-links', element);
    links.setAttribute('viewBox', `0 0 ${plan.width} ${plan.height}`);
    links.setAttribute('width', String(plan.width));
    links.setAttribute('height', String(plan.height));
    const tileLayer = el('div', 'monitor-overview-tiles', element);
    const labels = this.labels = el('div', 'monitor-overview-deck-labels', labelLayer);

    for (const bank of plan.banks) {
      const outline = svg('rect', 'monitor-overview-bank', links);
      const pad = 14;
      const rect = { x: bank.x - pad, y: bank.y - pad, w: bank.w + pad * 2, h: bank.h + pad * 2 };
      outline.setAttribute('x', String(rect.x));
      outline.setAttribute('y', String(rect.y));
      outline.setAttribute('width', String(rect.w));
      outline.setAttribute('height', String(rect.h));
      outline.setAttribute('rx', '10');
      if (bank.label) {
        const label = el('span', 'monitor-overview-bank-label', labels);
        label.textContent = bank.label;
        this.bankLabels.push({ rect, element: label });
      }
    }

    const doorOf = (end: PlanDoor): DoorLike | undefined => {
      const door = world.room(end.room)?.doors.find((candidate) => candidate.id === end.door);
      return door && world.passageDoorFor(door);
    };
    for (const link of plan.links) {
      const line = svg('polyline', 'monitor-overview-link', links);
      line.setAttribute('points', link.points.map((point) => `${point.x},${point.y}`).join(' '));
      this.connectors.push({ element: line, doors: [doorOf(link.from), doorOf(link.to)], state: null });
    }
    for (const stub of plan.stubs) {
      const [a, b] = stub.points;
      const line = svg('line', 'monitor-overview-stub', links);
      line.setAttribute('x1', String(a.x));
      line.setAttribute('y1', String(a.y));
      line.setAttribute('x2', String(b.x));
      line.setAttribute('y2', String(b.y));
      this.connectors.push({ element: line, doors: [doorOf(stub)], state: null });
    }

    for (const rect of plan.rooms) {
      const room = world.room(rect.id);
      if (!room) continue;
      const button = el('button', 'monitor-overview-tile', tileLayer);
      button.type = 'button';
      button.dataset.overviewTile = room.id;
      Object.assign(button.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
      const canvas = el('canvas', 'monitor-overview-feed', button);
      canvas.width = room.width;
      canvas.height = room.height;
      const frame = el('div', 'monitor-overview-room', labels);
      const bar = el('div', 'monitor-overview-bar', frame);
      el('span', 'monitor-overview-code', bar).textContent = room.camera;
      const title = el('span', 'monitor-overview-title', bar);
      const count = el('span', 'monitor-overview-count', bar);
      const chips = el('span', 'monitor-overview-chips', frame);
      this.tiles.set(room.id, {
        room, rect, deck: this, button, canvas, frame, title, count, chips, drawnAt: -1, occupants: 0, detail: '', state: '',
      });
    }
  }

  get level() { return this.plan.level; }

  move(offset: Point) {
    this.offset = offset;
    this.element.style.translate = offset.x || offset.y ? `${offset.x}px ${offset.y}px` : '';
  }

  remove() {
    this.element.remove();
    this.labels.remove();
  }

  updateConnectors() {
    for (const connector of this.connectors) {
      const state = linkState(connector.doors.find(Boolean));
      if (state === connector.state) continue;
      if (connector.state) connector.element.classList.remove(`is-${connector.state}`);
      connector.element.classList.add(`is-${state}`);
      connector.state = state;
    }
  }

  /** Refreshes live labels and returns the floor's head count for the HUD. */
  refreshLabels(world: World, viewed: Room): number {
    let total = 0;
    for (const tile of this.tiles.values()) {
      const { room } = tile;
      const actors = world.actorsIn(room);
      tile.occupants = actors.length;
      total += actors.length;
      const breach = world.creaturesIn(room).some((creature) => !creature.contained);
      const title = roomTitle(world, room);
      setText(tile.title, title);
      setText(tile.count, String(actors.length));
      const chips: string[] = [];
      if (breach) chips.push('Breach');
      if (room.power !== 'normal') chips.push(room.power === 'off' ? 'No power' : 'Backup power');
      if (tile.rect.elevator) chips.push('Lift');
      const states = [room === viewed && 'viewed', breach && 'breach', room.power !== 'normal' && `power-${room.power}`,
        !actors.length && 'empty'].filter(Boolean);
      const state = states.join(' ');
      if (state !== tile.state) {
        tile.state = state;
        for (const name of ['viewed', 'breach', 'power-off', 'power-backup', 'empty']) {
          const on = states.includes(name);
          tile.frame.classList.toggle(`is-${name}`, on);
          tile.button.classList.toggle(`is-${name}`, on);
        }
      }
      const chipText = chips.join(' · ');
      setText(tile.chips, chipText);
      tile.chips.hidden = !chipText;
      const names = actors.slice(0, 3).map((actor) => actor.character.name);
      const label = `${room.camera} · ${title}: ${actors.length ? `${actors.length} on camera` : 'empty'}${
        names.length ? ` (${names.join(', ')}${actors.length > names.length ? ', …' : ''})` : ''}${breach ? '. Containment breach' : ''}. Open this camera.`;
      if (tile.button.getAttribute('aria-label') !== label) tile.button.setAttribute('aria-label', label);
    }
    return total;
  }

  /** Labels stay crisp in screen space while the floor scales under them. */
  placeLabels(view: View) {
    for (const tile of this.tiles.values()) {
      const rect = screenRect(view, tile.rect);
      const style = tile.frame.style;
      style.transform = `translate(${rect.x}px, ${rect.y}px)`;
      style.width = `${rect.w}px`;
      style.height = `${rect.h}px`;
      const detail = OVERVIEW_LABELS.find((entry) => rect.w >= entry.minWidth)!.detail;
      if (detail !== tile.detail) {
        if (tile.detail) tile.frame.classList.remove(`is-${tile.detail}`);
        tile.frame.classList.add(`is-${detail}`);
        tile.detail = detail;
      }
    }
    for (const bank of this.bankLabels) {
      const rect = screenRect(view, bank.rect);
      bank.element.style.transform = `translate(${rect.x}px, ${rect.y}px) translateY(-100%)`;
      bank.element.hidden = rect.w < 120;
    }
  }
}

function svg(tag: string, className: string, parent: Element) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  node.setAttribute('class', className);
  parent.append(node);
  return node;
}
