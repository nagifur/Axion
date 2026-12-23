// Camera glides for the floor overview: changing camera slides across the floor plan, through a docked
// doorway or over the plan, or rides the lift to another floor, instead of cutting. FloorOverview owns
// the frames and what happens on landing; this starts a glide and steps the camera along it.

import type { FloorPlan } from './floorPlan.ts';
import { reducedMotion, type OverviewCamera } from './monitorOverviewCamera.ts';
import type { OverviewTile as Tile } from './monitorOverviewDeck.ts';
import type { OverviewFeeds } from './monitorOverviewFeeds.ts';
import type { OverviewScene } from './monitorOverviewScene.ts';
import type { Rect } from '../../rooms/navMap.ts';
import {
  CAMERA_GLIDE, GLIDE_PATHS, OVERVIEW_MOTION, easeInOutCubic, frameView, glideDuration, liftDuration,
  type GlideMode, type View,
} from './overviewView.ts';
import type { Room } from '../../rooms/room.ts';

/** A camera glide in flight: from wherever the camera was to `room`'s live feed. */
export interface Glide {
  room: Room;
  from: View;
  start: number;
  duration: number;
  /** Flying over the floor plan, sliding through a door between docked rooms, or riding the lift. */
  mode: GlideMode;
  /** The other rooms have started fading out for the hand-off. */
  landing: boolean;
}

interface GlideOptions {
  container: HTMLElement;
  screen: HTMLElement;
  plans: ReadonlyMap<number, FloorPlan>;
  scene: OverviewScene;
  camera: OverviewCamera;
  feeds: OverviewFeeds;
  currentRoom(): Room;
  /** Where the live feed is on the screen right now (screen-local pixels). */
  feedFrame(): Rect | null;
  allowed(): boolean;
  /** The overview proper is open, so there is no feed to glide from. */
  overviewOpen(): boolean;
  /** Makes `level` the home floor the plane is laid out around. */
  build(level: number): void;
  /** Ends the glide at once, handing the screen back to the feed. */
  close(): void;
  landLift(cancel: boolean): void;
  /** The rest of the floor fades in around the watched room from `at`. */
  revealAt(at: number): void;
}

export class OverviewGlide {
  /** The glide in flight, if any. */
  current: Glide | null = null;
  private readonly options: GlideOptions;

  constructor(options: GlideOptions) {
    this.options = options;
  }

  /**
   * Starts a glide from the watched feed to `room`'s, or carries on one in flight. `commit` switches the
   * live camera and runs at once. Returns false when a glide doesn't apply, and the caller cuts instead.
   */
  start(room: Room, commit: () => void): boolean {
    const { plans } = this.options;
    const viewed = this.options.currentRoom();
    if (this.options.overviewOpen() || reducedMotion() || !this.options.allowed()) return false;
    if (!plans.has(room.level) || !plans.has(viewed.level)) return false;
    if (room === viewed) return !!this.current;
    // A lift ride is one continuous shot: being asked somewhere else on the way cuts.
    if (this.current?.mode === 'lift') {
      this.options.close();
      return false;
    }
    return room.level === viewed.level ? this.glideAcross(viewed, room, commit) : this.rideTo(room, commit);
  }

  /** Forgets the glide, once the overview has torn down what it was showing. */
  clear() {
    this.current = null;
  }

  /** Glides to another room on the same floor: through its door if there is one, otherwise over the plan. */
  private glideAcross(viewed: Room, room: Room, commit: () => void): boolean {
    const { scene, camera, feeds, container } = this.options;
    const now = performance.now();
    const fresh = !this.current;
    if (fresh) this.options.build(room.level);
    const source = scene.tiles.get(viewed.id);
    const target = scene.tiles.get(room.id);
    const feed = this.options.feedFrame();
    // Docked rooms only make sense among themselves, so a fly-over never turns into a slide or back.
    const dock = this.current?.mode === 'fly' ? undefined : scene.dockBetween(viewed, room);
    if (!source || !target || !feed || (this.current?.mode === 'dock' && !dock)) {
      this.options.close();
      return false;
    }
    let from = camera.view;
    if (fresh) {
      from = this.begin(source, feed, now);
      if (dock) {
        // Let the hidden state reach the screen, so the next room fades in rather than popping.
        void container.offsetWidth;
      } else {
        this.options.revealAt(now + OVERVIEW_MOTION.reveal);
      }
    }
    if (dock) scene.dock(target, source, dock);
    commit();
    const mode = dock ? 'dock' : 'fly';
    const to = this.target(room)?.view ?? from;
    const duration = glideDuration(GLIDE_PATHS[mode](from, to, camera.size).length);
    this.current = { room, from, start: now, duration, mode, landing: false };
    feeds.draw(target, now);
    return true;
  }

  /**
   * Shows the plane in chrome-less glide mode, exactly over the watched feed, with only `source` drawn
   * (what comes into view next is drawn first). Returns the view it starts from.
   */
  private begin(source: Tile, feed: Rect, now: number): View {
    const { scene, camera, feeds, container, screen } = this.options;
    camera.measure();
    const from = frameView(scene.placed(source), feed);
    camera.view = from;
    camera.apply();
    scene.focusOn(source);
    for (const other of scene.allTiles()) other.drawnAt = -1;
    feeds.draw(source, now);
    container.classList.add('is-glide');
    container.setAttribute('aria-hidden', 'true');
    container.hidden = false;
    screen.classList.add('is-gliding');
    return from;
  }

  /** Rides the lift from the watched room to `room` on another floor, past the lift's stops on the way. */
  private rideTo(room: Room, commit: () => void): boolean {
    const { scene, feeds, container } = this.options;
    if (this.current) this.options.close();
    const viewed = this.options.currentRoom();
    const feed = this.options.feedFrame();
    this.options.build(viewed.level);
    const source = scene.tiles.get(viewed.id);
    if (!source || !feed) return false;
    const lift = scene.stackLift(room.level, viewed, room, false);
    const target = lift.to.tiles.get(room.id);
    if (!target) {
      this.options.landLift(true);
      return false;
    }
    const now = performance.now();
    const from = this.begin(source, feed, now);
    scene.focusOn(...lift.shown);
    container.classList.add('is-riding');
    commit();
    this.current = { room, from, start: now, duration: liftDuration(room.level - viewed.level), mode: 'lift', landing: false };
    feeds.draw(target, now);
    return true;
  }

  /** The view that puts `room`'s tile exactly where its live feed is now (it follows a moving follow target). */
  private target(room: Room): { tile: Tile; view: View } | null {
    const { scene } = this.options;
    const tile = scene.tileOf(room.id);
    const feed = this.options.feedFrame();
    return tile && feed ? { tile, view: frameView(scene.placed(tile), feed) } : null;
  }

  /** Moves the camera along the glide. Returns false once it has landed and handed back to the feed. */
  step(glide: Glide, now: number): boolean {
    const t = Math.min(1, (now - glide.start) / glide.duration);
    const target = this.target(glide.room);
    if (!target || t >= 1) {
      this.options.close();
      return false;
    }
    const { camera, scene } = this.options;
    const path = GLIDE_PATHS[glide.mode](glide.from, target.view, camera.size);
    camera.view = path.at(easeInOutCubic(t));
    if (!glide.landing && now >= glide.start + glide.duration - CAMERA_GLIDE.fade) {
      glide.landing = true;
      scene.focusOn(target.tile);
    }
    return true;
  }
}
