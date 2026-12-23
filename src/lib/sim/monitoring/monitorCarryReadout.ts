/** The on-screen text for a carry: the drag status line and the "Carrying …" label that follows the pointer. */
import { setText } from './monitorDom.ts';
import type { Point } from '../rooms/room.ts';

/** Keeps the label this far (px) inside the window, and this far from the pointer. */
const LABEL_EDGE_PX = 8;
const LABEL_POINTER_GAP_PX = 12;

export class CarryReadout {
  private readonly status: HTMLElement | null;
  private readonly label: HTMLElement | null;
  /** The status line's text before any carry, restored when one ends. */
  private readonly help: string;

  constructor(root: HTMLElement) {
    this.status = root.querySelector<HTMLElement>('[data-monitor-drag-status]');
    this.label = root.querySelector<HTMLElement>('[data-monitor-carry]');
    this.help = this.status?.textContent?.trim() ?? '';
  }

  setStatus(text: string) {
    if (this.status) setText(this.status, text);
  }

  reset() {
    if (this.label) this.label.hidden = true;
    this.setStatus(this.help);
  }

  /** The label is hidden while the pointer is over the room, where the carried actor is drawn itself. */
  showLabel(name: string, client: Point, hidden: boolean) {
    const label = this.label;
    if (!label) return;
    label.hidden = hidden;
    label.textContent = `Carrying ${name}`;
    label.style.left = `${Math.max(LABEL_EDGE_PX, Math.min(client.x + LABEL_POINTER_GAP_PX, window.innerWidth - label.offsetWidth - LABEL_EDGE_PX))}px`;
    label.style.top = `${Math.max(LABEL_EDGE_PX, Math.min(client.y + LABEL_POINTER_GAP_PX, window.innerHeight - label.offsetHeight - LABEL_EDGE_PX))}px`;
  }
}
