// How many servings a dispenser or creature feeder holds, checked against its type definition.
import type { PropType } from './propTypes.ts';

const DEFAULT_STOCK_CAPACITY = 12;

/** Servings per refill: 0 for props that don't dispense anything. Throws on a malformed provision or capacity. */
export function stockCapacityFor(type: string, kind: PropType): number {
  const { dispenses, creatureProvision, stockCapacity } = kind;
  if (creatureProvision && (dispenses || !Number.isFinite(creatureProvision.seconds) || creatureProvision.seconds <= 0 ||
    !Number.isFinite(creatureProvision.fraction) || creatureProvision.fraction <= 0 || creatureProvision.fraction > 1)) {
    throw new Error(`${type}: a creature provision needs a positive duration, a fraction in (0, 1], and no item dispenser.`);
  }
  if (!dispenses && !creatureProvision) return 0;
  const capacity = stockCapacity ?? DEFAULT_STOCK_CAPACITY;
  if (!Number.isSafeInteger(capacity) || capacity <= 0) throw new Error(`${type}: stock capacity must be a positive integer.`);
  return capacity;
}
