import type { FloorPlan } from './floorPlan.ts';
import { appendEl as el, setText } from '../monitorDom.ts';
import { followCameraTarget } from '../monitorFollow.ts';
import type { OverviewTile } from './monitorOverviewDeck.ts';
import type { MonitorSelection } from '../monitorSelection.ts';
import type { Point, Rect } from '../../rooms/navMap.ts';
import { easeInOutCubic, pointAlong, polylineLength, toScreen, type View } from './overviewView.ts';
import { Remains } from '../../vore/remains.ts';
import type { Renderer } from '../../rendering/render.ts';
import type { Room } from '../../rooms/room.ts';
import type { CameraActor, World } from '../../world.ts';

interface Pulse {
  points: Point[];
  start: number;
  duration: number;
  element: HTMLElement;
}

/** Screen-space actor pins and the short-lived blips showing movement through connectors. */
export class OverviewMarkers {
  private readonly layer: HTMLElement;
  private readonly tuning: { transit: number; maxPulses: number };
  private pulses: Pulse[] = [];
  private readonly pins = new Map<string, HTMLElement>();
  private readonly lastRooms = new Map<CameraActor, Room>();

  constructor(layer: HTMLElement, tuning: { transit: number; maxPulses: number }) {
    this.layer = layer;
    this.tuning = tuning;
  }

  clear() {
    this.layer.replaceChildren();
    this.pulses = [];
    this.pins.clear();
    this.lastRooms.clear();
  }

  trackTransits(world: World, plan: FloorPlan, now: number) {
    const seen = new Set<CameraActor>();
    const actors: CameraActor[] = [...world.agents, ...world.creatures.filter((creature) => creature.onCamera)];
    for (const actor of actors) {
      seen.add(actor);
      const room = actor.room;
      const before = this.lastRooms.get(actor);
      this.lastRooms.set(actor, room);
      if (!before || before === room || room.level !== plan.level || before.level !== plan.level) continue;
      const link = plan.links.find((candidate) =>
        (candidate.from.room === before.id && candidate.to.room === room.id) ||
        (candidate.from.room === room.id && candidate.to.room === before.id));
      if (!link || this.pulses.length >= this.tuning.maxPulses) continue;
      const points = link.from.room === before.id ? link.points : [...link.points].reverse();
      const element = el('span', 'monitor-overview-pulse', this.layer);
      element.style.setProperty('--pulse', actor.character.tint);
      element.title = actor.character.name;
      const duration = Math.min(1600, Math.max(500, polylineLength(points) * 2.2)) * (this.tuning.transit / 900);
      this.pulses.push({ points, start: now, duration, element });
    }
    for (const actor of this.lastRooms.keys()) if (!seen.has(actor)) this.lastRooms.delete(actor);
  }

  placePulses(view: View, now: number) {
    this.pulses = this.pulses.filter((pulse) => {
      const t = (now - pulse.start) / pulse.duration;
      if (t >= 1) {
        pulse.element.remove();
        return false;
      }
      const point = toScreen(view, pointAlong(pulse.points, easeInOutCubic(t)));
      pulse.element.style.transform = `translate(${point.x}px, ${point.y}px)`;
      pulse.element.style.opacity = String(Math.min(1, (1 - t) * 4, t * 8));
      return true;
    });
  }

  /** Resolve both floor offsets and docked positions through the camera controller. */
  placePins(
    world: World, selection: MonitorSelection, renderer: Renderer, view: View,
    tileOf: (id: string) => OverviewTile | undefined, placed: (tile: OverviewTile) => Rect,
  ) {
    const wanted = new Map<string, { actor: CameraActor; followed: boolean }>();
    if (selection.selected) wanted.set('selected', { actor: selection.selected, followed: selection.followed === selection.selected });
    if (selection.followed && selection.followed !== selection.selected) wanted.set('followed', { actor: selection.followed, followed: true });
    for (const [key, pin] of this.pins) {
      if (wanted.has(key)) continue;
      pin.remove();
      this.pins.delete(key);
    }
    for (const [key, { actor, followed }] of wanted) {
      const target = followCameraTarget(world, actor);
      const tile = target && tileOf(target.room.id);
      let pin = this.pins.get(key);
      if (!tile || !target) {
        if (pin) pin.hidden = true;
        continue;
      }
      if (!pin) {
        pin = el('span', 'monitor-overview-pin', this.layer);
        el('span', 'monitor-overview-pin-name', pin);
        this.pins.set(key, pin);
      }
      let point: Point;
      if (target.subject instanceof Remains) point = { x: target.subject.x, y: target.subject.y };
      else {
        renderer.attach(tile.canvas, tile.room, 1);
        const head = renderer.headPosition(target.subject);
        point = { x: head.x, y: head.y };
      }
      const at = placed(tile);
      const screen = toScreen(view, { x: at.x + point.x, y: at.y + point.y });
      pin.hidden = false;
      pin.classList.toggle('is-followed', followed);
      pin.style.setProperty('--pin', actor.character.tint);
      pin.style.transform = `translate(${screen.x}px, ${screen.y}px)`;
      setText(pin.firstElementChild as HTMLElement, `${followed ? 'Following ' : ''}${actor.character.name}`);
    }
  }
}
