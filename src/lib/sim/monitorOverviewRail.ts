// The floor overview's lift panel: a button per floor, top floor first, with head counts and warning
// lights. A car marker sits behind the floor on show and slides along the rail as the camera rides the
// lift, so the panel always says where in the building you are.

import type { EventListeners } from './monitorDom.ts';
import type { World } from './world.ts';

/** Warning lights on a floor's button, most urgent first; every one that matches is lit. Colours live in the page CSS by id. */
export const FLOOR_FLAGS = [
  {
    id: 'breach', label: 'containment breach',
    test: (world: World, level: number) => world.creatures.some((creature) => creature.onCamera && !creature.contained && creature.room.level === level),
  },
  {
    id: 'alert', label: 'alert',
    test: (world: World, level: number) => (world.level(level)?.activeAlerts.length ?? 0) > 0,
  },
] as const;

interface Stop {
  level: number;
  button: HTMLButtonElement;
  count: HTMLElement;
  flags: string;
  label: string;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent: Element) => {
  const node = document.createElement(tag);
  node.className = className;
  parent.append(node);
  return node;
};

/** People on camera on a floor, as counted on the floor buttons under the feed. */
export const peopleOnLevel = (world: World, level: number) =>
  world.agents.filter((agent) => agent.room.level === level).length +
  world.creatures.filter((creature) => creature.onCamera && creature.room.level === level).length;

export class FloorRail {
  readonly element: HTMLElement;
  private readonly stops: Stop[];
  private readonly car: HTMLElement;
  private readonly up: HTMLButtonElement;
  private readonly down: HTMLButtonElement;

  /** `levels` in any order; `pick` asks for a floor. Deeper levels have higher numbers and sit lower on the rail. */
  constructor(parent: HTMLElement, levels: readonly number[], listeners: EventListeners, pick: (level: number) => void) {
    const rail = this.element = el('nav', 'monitor-overview-rail', parent);
    rail.setAttribute('aria-label', 'Floors');
    rail.hidden = levels.length < 2;
    const step = (direction: -1 | 1, text: string, label: string) => {
      const button = el('button', 'monitor-overview-rail-step', rail);
      button.type = 'button';
      button.textContent = text;
      button.setAttribute('aria-label', label);
      listeners.listen(button, 'click', () => {
        const at = this.stops.findIndex((stop) => stop.button.getAttribute('aria-current') === 'true');
        const next = this.stops[at + direction];
        if (next) pick(next.level);
      });
      return button;
    };
    this.up = step(-1, '▲', 'Up one floor');
    const list = el('ol', 'monitor-overview-rail-floors', rail);
    this.car = el('span', 'monitor-overview-rail-car', list);
    this.car.setAttribute('aria-hidden', 'true');
    this.stops = [...levels].sort((a, b) => a - b).map((level) => {
      const button = el('button', 'monitor-overview-rail-floor', el('li', '', list));
      button.type = 'button';
      button.dataset.level = String(level);
      el('span', 'monitor-overview-rail-level', button).textContent = `L${level}`;
      const count = el('span', 'monitor-overview-rail-count', button);
      listeners.listen(button, 'click', () => pick(level));
      return { level, button, count, flags: '', label: '' };
    });
    this.down = step(1, '▼', 'Down one floor');
  }

  /** Re-reads head counts and warning lights, and marks `current` as the floor on show. */
  update(world: World, current: number) {
    for (const [index, stop] of this.stops.entries()) {
      const people = peopleOnLevel(world, stop.level);
      if (stop.count.textContent !== String(people)) stop.count.textContent = String(people);
      const flags = FLOOR_FLAGS.filter((flag) => flag.test(world, stop.level));
      const ids = flags.map((flag) => flag.id).join(' ');
      if (ids !== stop.flags) {
        for (const flag of FLOOR_FLAGS) stop.button.classList.toggle(`is-${flag.id}`, flags.includes(flag));
        stop.flags = ids;
      }
      const here = stop.level === current;
      const label = `Level ${stop.level}: ${people} on camera${flags.map((flag) => `, ${flag.label}`).join('')}${here ? ' (on show)' : ''}`;
      if (label !== stop.label) {
        stop.label = label;
        stop.button.setAttribute('aria-label', label);
        stop.button.title = label;
      }
      if (here !== (stop.button.getAttribute('aria-current') === 'true')) {
        if (here) stop.button.setAttribute('aria-current', 'true');
        else stop.button.removeAttribute('aria-current');
      }
      if (here) {
        this.up.disabled = index === 0;
        this.down.disabled = index === this.stops.length - 1;
      }
    }
  }

  /** Puts the car marker at `level`, which may lie between two floors mid-ride. */
  moveCar(level: number) {
    if (!this.stops.length) return;
    let index = this.stops.findIndex((stop) => stop.level >= level);
    if (index < 0) index = this.stops.length - 1;
    const below = this.stops[index].button.parentElement!;
    const above = this.stops[Math.max(0, index - 1)];
    const span = this.stops[index].level - above.level;
    const k = span ? Math.min(1, Math.max(0, (level - above.level) / span)) : 1;
    const top = above.button.parentElement!.offsetTop + (below.offsetTop - above.button.parentElement!.offsetTop) * k;
    const transform = `translateY(${top}px)`;
    if (this.car.style.transform !== transform) this.car.style.transform = transform;
    this.car.style.height = `${below.offsetHeight}px`;
  }
}
