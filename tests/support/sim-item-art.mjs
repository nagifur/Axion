// Preloaded by the sim test scripts (node --import): agents spawn with access cards, and
// Item.create sizes new items from crops measured from the real item artwork.
import { loadItemArt } from '../../src/lib/sim/rooms/roomAssets.ts';

await loadItemArt();
