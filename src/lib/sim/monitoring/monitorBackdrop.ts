/** Seconds between backdrop refreshes; the glow is heavily blurred, so a few updates a second look live. */
const REFRESH_SECONDS = 0.25;

/**
 * Soft glow of the live feed behind the room, filling the screen edges a room's shape leaves free.
 * The canvas is tiny and blurred by CSS, so copying the feed into it stays cheap.
 */
export class FeedBackdrop {
  private readonly context: CanvasRenderingContext2D | null;
  private wait = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.context = canvas.getContext('2d');
  }

  /** Redraws on the next update, e.g. right after switching cameras. */
  invalidate() {
    this.wait = 0;
  }

  update(feed: HTMLCanvasElement, elapsed: number) {
    this.wait -= elapsed;
    if (this.wait > 0 || !this.context || !feed.width || !feed.height) return;
    this.wait = REFRESH_SECONDS;
    const { canvas } = this.context;
    // Stretched to the whole screen, so each edge glows in the colours of the room's nearest side.
    this.context.drawImage(feed, 0, 0, canvas.width, canvas.height);
  }
}
