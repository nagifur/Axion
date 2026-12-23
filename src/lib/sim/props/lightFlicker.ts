// The old-fluorescent flicker of a working light: visual only, so a Prop's `lit` and gameplay darkness never see it.
import { chance, range } from '../random.ts';

/**
 * Every working light has a small chance per second to strobe on and off for a short burst,
 * in irregular phases.
 */
export const LIGHT_FLICKER = {
  /** Chance per second that a lit light starts a flicker burst. */
  chance: 1 / 120,
  /** How long one burst lasts, in seconds. */
  duration: { min: 0.5, max: 2 },
  /** How long each dark or bright phase within a burst lasts, in seconds. */
  phase: { min: 0.04, max: 0.16 },
} as const;

const nextPhase = () => range(LIGHT_FLICKER.phase.min, LIGHT_FLICKER.phase.max);

export class LightFlicker {
  private left = 0;
  private phaseLeft = 0;
  private dark = false;

  /** Mid-burst right now. */
  get active(): boolean {
    return this.left > 0;
  }

  /** Momentarily dark during a burst. */
  get off(): boolean {
    return this.active && this.dark;
  }

  /** Ends any burst at once, as when the light stops being a lit one on mains power. */
  stop() {
    this.left = 0;
    this.dark = false;
  }

  /** Rolls for, and advances, a burst. */
  update(dt: number) {
    if (!this.active) {
      if (!chance(Math.min(1, LIGHT_FLICKER.chance * dt))) return;
      this.left = range(LIGHT_FLICKER.duration.min, LIGHT_FLICKER.duration.max);
      this.phaseLeft = nextPhase();
      this.dark = true;
      return;
    }
    this.left -= dt;
    if (!this.active) {
      this.dark = false;
      return;
    }
    this.phaseLeft -= dt;
    if (this.phaseLeft <= 0) {
      this.dark = !this.dark;
      this.phaseLeft = nextPhase();
    }
  }
}
