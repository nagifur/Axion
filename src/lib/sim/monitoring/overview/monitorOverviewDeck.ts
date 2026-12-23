import type { FloorPlan, PlanDoor, PlanRoom } from './floorPlan.ts';
import { appendEl as el, setText } from '../monitorDom.ts';
import type { Point, Rect } from '../../rooms/navMap.ts';
import { linkState, screenRect, type DoorLike, type LinkState, type View } from './overviewView.ts';
import type { Room } from '../../rooms/room.ts';
import { roomTitle } from '../../rooms/roomTitles.ts';
import type { World } from '../../world.ts';

/** Room label detail by on-screen tile width; first match wins. */
const OVERVIEW_LABELS = [
  { minWidth: 190, detail: 'full' },
  { minWidth: 84, detail: 'compact' },
  { minWidth: 0, detail: 'minimal' },
] as const;

/** Padding and corner radius of a bank's outline around its rooms, and the narrowest on-screen bank that keeps its label. */
const BANK_PAD = 14;
const BANK_RADIUS = 10;
const BANK_LABEL_MIN_WIDTH = 120;
/** How many occupants a feed's accessible label names before it trails off. */
const LABEL_NAMES = 3;
/** The tile states that map to an `is-` class, besides the label detail. */
const TILE_STATES = ['viewed', 'breach', 'power-off', 'power-backup', 'empty'];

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
    setAttributes(links, { viewBox: `0 0 ${plan.width} ${plan.height}`, width: plan.width, height: plan.height });
    const tileLayer = el('div', 'monitor-overview-tiles', element);
    this.labels = el('div', 'monitor-overview-deck-labels', labelLayer);

    this.buildBanks(links);
    this.buildConnectors(links, world);
    this.buildTiles(tileLayer, world);
  }

  private buildBanks(links: Element) {
    for (const bank of this.plan.banks) {
      const outline = svg('rect', 'monitor-overview-bank', links);
      const rect = { x: bank.x - BANK_PAD, y: bank.y - BANK_PAD, w: bank.w + BANK_PAD * 2, h: bank.h + BANK_PAD * 2 };
      setAttributes(outline, { x: rect.x, y: rect.y, width: rect.w, height: rect.h, rx: BANK_RADIUS });
      if (bank.label) {
        const label = el('span', 'monitor-overview-bank-label', this.labels);
        label.textContent = bank.label;
        this.bankLabels.push({ rect, element: label });
      }
    }
  }

  private buildConnectors(links: Element, world: World) {
    const doorOf = (end: PlanDoor): DoorLike | undefined => {
      const door = world.room(end.room)?.doors.find((candidate) => candidate.id === end.door);
      return door && world.passageDoorFor(door);
    };
    for (const link of this.plan.links) {
      const line = svg('polyline', 'monitor-overview-link', links);
      line.setAttribute('points', link.points.map((point) => `${point.x},${point.y}`).join(' '));
      this.connectors.push({ element: line, doors: [doorOf(link.from), doorOf(link.to)], state: null });
    }
    for (const stub of this.plan.stubs) {
      const [a, b] = stub.points;
      const line = svg('line', 'monitor-overview-stub', links);
      setAttributes(line, { x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      this.connectors.push({ element: line, doors: [doorOf(stub)], state: null });
    }
  }

  private buildTiles(tileLayer: HTMLElement, world: World) {
    for (const rect of this.plan.rooms) {
      const room = world.room(rect.id);
      if (!room) continue;
      const button = el('button', 'monitor-overview-tile', tileLayer);
      button.type = 'button';
      button.dataset.overviewTile = room.id;
      Object.assign(button.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
      const canvas = el('canvas', 'monitor-overview-feed', button);
      canvas.width = room.width;
      canvas.height = room.height;
      const frame = el('div', 'monitor-overview-room', this.labels);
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
    for (const tile of this.tiles.values()) total += this.refreshTile(tile, world, viewed);
    return total;
  }

  private refreshTile(tile: OverviewTile, world: World, viewed: Room): number {
    const { room } = tile;
    const actors = world.actorsIn(room);
    tile.occupants = actors.length;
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
      for (const name of TILE_STATES) {
        const on = states.includes(name);
        tile.frame.classList.toggle(`is-${name}`, on);
        tile.button.classList.toggle(`is-${name}`, on);
      }
    }
    const chipText = chips.join(' · ');
    setText(tile.chips, chipText);
    tile.chips.hidden = !chipText;
    const names = actors.slice(0, LABEL_NAMES).map((actor) => actor.character.name);
    const label = `${room.camera} · ${title}: ${actors.length ? `${actors.length} on camera` : 'empty'}${
      names.length ? ` (${names.join(', ')}${actors.length > names.length ? ', …' : ''})` : ''}${breach ? '. Containment breach' : ''}. Open this camera.`;
    if (tile.button.getAttribute('aria-label') !== label) tile.button.setAttribute('aria-label', label);
    return actors.length;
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
      bank.element.hidden = rect.w < BANK_LABEL_MIN_WIDTH;
    }
  }
}

function svg(tag: string, className: string, parent: Element) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  node.setAttribute('class', className);
  parent.append(node);
  return node;
}

function setAttributes(node: Element, values: Record<string, number | string>) {
  for (const [name, value] of Object.entries(values)) node.setAttribute(name, String(value));
}
