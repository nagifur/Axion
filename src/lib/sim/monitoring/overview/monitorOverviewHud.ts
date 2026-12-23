// The floor overview's text chrome: the HUD (heading, head count and door legend), the controls hint
// and the lift's floor indicator that rides along with the camera.

import { appendEl as el, setText } from '../monitorDom.ts';
import { LINK_STATES } from './overviewView.ts';

const HINT = 'Scroll to zoom · drag to pan · click a feed to open it · double-click someone to follow · PgUp/PgDn floors · Esc to return';

export const cameraCount = (count: number) => `${count} camera${count === 1 ? '' : 's'}`;

export class OverviewHud {
  /** The corner panel, which a fitted floor keeps its feeds out from under. */
  readonly element: HTMLElement;
  private readonly heading: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly liftArrow: HTMLElement;
  private readonly liftLevel: HTMLElement;

  /** `rideLayer` is the screen-space layer the lift indicator sits in. */
  constructor(container: HTMLElement, rideLayer: HTMLElement) {
    const lift = el('div', 'monitor-overview-lift', rideLayer);
    this.liftArrow = el('span', 'monitor-overview-lift-arrow', lift);
    this.liftLevel = el('span', 'monitor-overview-lift-level', lift);
    const hud = this.element = el('div', 'monitor-overview-hud', container);
    this.heading = el('strong', 'monitor-overview-heading', hud);
    this.stats = el('span', 'monitor-overview-stats', hud);
    const legend = el('ul', 'monitor-overview-legend', hud);
    legend.setAttribute('aria-label', 'Door states');
    for (const state of LINK_STATES) {
      const item = el('li', `is-${state.id}`, legend);
      item.textContent = state.label;
    }
    el('p', 'monitor-overview-hint', container).textContent = HINT;
  }

  /** The floor on show, its camera count and how many people are on camera across it. */
  update(level: number | null, cameras: number, onCamera: number) {
    setText(this.heading, `Level ${level}`);
    setText(this.stats, `${cameraCount(cameras)} · ${onCamera} on camera`);
  }

  /** The floor indicator for a ride: which way the lift is heading and the level the camera is at. */
  placeLift(down: boolean, level: number) {
    setText(this.liftArrow, down ? '▼' : '▲');
    setText(this.liftLevel, `L${Math.round(level)}`);
  }
}
