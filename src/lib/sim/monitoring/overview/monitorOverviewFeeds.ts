// Redraws the floor overview's feeds. Every tile's canvas is drawn by one shared Renderer, pointed at
// each room in turn, in priority order and within a per-frame time budget (see scheduleTiles, DrawBudget).

import type { OverviewCamera } from './monitorOverviewCamera.ts';
import type { OverviewTile } from './monitorOverviewDeck.ts';
import type { OverviewHover } from './monitorOverviewInput.ts';
import type { OverviewScene } from './monitorOverviewScene.ts';
import type { MonitorSelection } from '../monitorSelection.ts';
import { DrawBudget, scheduleTiles, screenRect } from './overviewView.ts';
import type { Remains } from '../../vore/remains.ts';
import type { Renderer } from '../../rendering/render.ts';
import type { Room } from '../../rooms/room.ts';
import type { CameraActor, World } from '../../world.ts';

/** Feed refresh priority. Higher weights are redrawn more often when the frame budget is tight. */
const TILE_WEIGHT = { base: 0.35, occupied: 1, perOccupant: 0.15, viewed: 3, hovered: 4, tracked: 3 };

interface FeedOptions {
  world: World;
  renderer: Renderer;
  selection: MonitorSelection;
  scene: OverviewScene;
  camera: OverviewCamera;
  /** Selection, follow and pickup highlight colours from the feed. */
  highlights(): Map<CameraActor | Remains, string>;
  hovered(): OverviewHover | null;
}

export class OverviewFeeds {
  private readonly options: FeedOptions;
  private readonly budget = new DrawBudget();

  constructor(options: FeedOptions) {
    this.options = options;
  }

  /** Feeds the length of the last whole frame to the draw budget. */
  frame(elapsed: number) {
    this.budget.frame(elapsed);
  }

  /** The feed's highlights, plus the hovered person in white. */
  highlights() {
    const highlights = this.options.highlights();
    const hovered = this.options.hovered();
    if (hovered?.actor) highlights.set(hovered.actor, '#ffffff');
    return highlights;
  }

  draw(tile: OverviewTile, now: number, highlights = this.highlights()) {
    const { renderer, world, selection } = this.options;
    renderer.attach(tile.canvas, tile.room, 1);
    renderer.draw(world, highlights, { selected: selection.selected, followed: selection.followed });
    tile.drawnAt = now;
  }

  drawAll(now: number) {
    const highlights = this.highlights();
    for (const tile of this.options.scene.tiles.values()) this.draw(tile, now, highlights);
  }

  /** Redraws feeds by priority within the frame budget; `tiles` limits it to the ones on show. */
  drawTiles(now: number, viewed: Room, tiles = this.options.scene.allTiles()) {
    const order = scheduleTiles(tiles.map((tile) => this.demand(tile, now, viewed)));
    if (!order.length) return;
    const byId = new Map(tiles.map((tile) => [tile.room.id, tile]));
    const highlights = this.highlights();
    const start = performance.now();
    for (const id of order) {
      this.draw(byId.get(id)!, now, highlights);
      if (performance.now() - start >= this.budget.ms) break;
    }
  }

  /** How overdue `tile` is, whether it is on screen, and how much it matters. */
  private demand(tile: OverviewTile, now: number, viewed: Room) {
    const { selection, scene, camera } = this.options;
    const rect = screenRect(camera.view, scene.placed(tile));
    let weight = tile.occupants ? TILE_WEIGHT.occupied + tile.occupants * TILE_WEIGHT.perOccupant : TILE_WEIGHT.base;
    if (tile.room === viewed) weight += TILE_WEIGHT.viewed;
    if (this.options.hovered()?.tile === tile) weight += TILE_WEIGHT.hovered;
    if (tile.room === selection.selected?.room || tile.room === selection.followed?.room) weight += TILE_WEIGHT.tracked;
    return {
      id: tile.room.id,
      age: tile.drawnAt < 0 ? Infinity : now - tile.drawnAt,
      visible: rect.x < camera.size.width && rect.y < camera.size.height && rect.x + rect.w > 0 && rect.y + rect.h > 0,
      weight,
    };
  }
}
