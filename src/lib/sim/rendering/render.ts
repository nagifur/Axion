// The monitor feed renderer: draws one room's camera view in layers — backdrop, depth-sorted scene
// objects, foregrounds, then lighting. Actor drawing and picking live in renderActors.ts.

import { Creature } from '../actors/creature.ts';
import { roomArtId, type Door, type Point, type Room } from '../rooms/room.ts';
import { propDepth, propDepthAt } from '../props/propGeometry.ts';
import type { Prop } from '../props/prop.ts';
import type { Item } from '../items/item.ts';
import type { Remains } from '../vore/remains.ts';
import type { CameraActor, World } from '../world.ts';
import { ELEVATOR_SPRITES, propFrame } from '../props/propSprites.ts';
import { propTypeOf } from '../props/propTypes.ts';
import { DOOR_STYLES, passageDoorFrame, passageDoorSlide, passagePanelFrame, type DoorAppearance, type PassageDoor } from '../facility/door.ts';
import type { Rect } from '../rooms/navMap.ts';
import { context, fitCanvas, FrameAlphaMasks, makeCanvas, recolor, requireAsset, visualPropFrame, wholeImage, type Assets, type Canvas } from './renderAssets.ts';
import { drawItemSprite, drawParticle, drawPropSprite, drawSpriteFrame, fillGlow } from './renderSprites.ts';
import { ActorRenderer, actorDepth, GHOST_ALPHA, remainsDepth } from './renderActors.ts';

export { loadAssets, type Assets } from './renderAssets.ts';
export { drawItemSprite, drawParticle, drawPropSprite, PropEmissionSampler, PropPicker } from './renderSprites.ts';

const BACKGROUND_COLOR = '#05080d';
/** What shows through the elevator opening behind the doors: the shaft and a lighter lip along its top. */
const ELEVATOR_SHAFT = { color: '#0b141b', lipColor: '#1d3340', lipHeight: 2 };
const LIGHT_OFF = [70, 42, 25];
const LIGHT_ON = [255, 177, 91];
/** The lit elevator arrow flashes: it switches between on and off this many times a second. */
const ELEVATOR_ARROW_BLINKS_PER_SECOND = 3;
/** Edge of the square scratch canvas a passage door is composed on, before it grows to fit a larger frame. */
const PASSAGE_DOOR_SCRATCH_SIZE = 96;
/** Applied to a passage-door panel without power. */
const UNPOWERED_PANEL_FILTER = 'grayscale(1) brightness(0.25)';
/** Passage-door panel indicator light: offset inside the panel artwork and glow radius, in room pixels. */
const DOOR_INDICATOR = {
  sideWall: { x: 8, y: 17 }, facing: { x: 9.5, y: 9.5 },
  radius: 12, darkRadius: 32, alpha: 0.3, darkAlpha: 0.4,
  unlockedRgb: '40, 255, 115', lockedRgb: '255, 35, 65',
};
/** Opacity of the black overlay at full visual darkness. */
const DARKNESS_ALPHA = 0.55;
/** Opacity of the glow around a lit item. */
const ITEM_GLOW_ALPHA = 0.55;
/** Hue applied to the dimmed scene while backup power runs the emergency lights. */
const EMERGENCY_TINT = 'rgb(171, 126, 126)';
/** Halo around emergency lights, drawn above the tint; stretch widens it to suit the wide fixture. */
const EMERGENCY_GLOW = { radius: 36, stretch: 1.6, alpha: 0.6, rgb: '255, 35, 35' };
/** Emergency lights repaint their artwork red: green and blue keep only this fraction of the brightest channel. */
const EMERGENCY_RED_LEAK = 0.08;
/** South doors and their panels sit in front of the room, so they are see-through. */
const FOREGROUND_DOOR_ALPHA = 0.35;
const FOREGROUND_REVEAL_ALPHA = 0.2;

/** One thing in the depth-sorted pass: it draws itself when its turn comes. */
interface Drawable {
  depth: number;
  draw: () => void;
}

/** What the artwork and panel of one passage door look like this frame. */
interface PassageDoorLook {
  image: HTMLImageElement;
  panel: HTMLImageElement;
  frame: Rect;
  panelFrame: Rect;
  integrated: boolean;
}

export interface ForegroundReveal {
  pointer?: Point | null;
  selected?: CameraActor | null;
  followed?: CameraActor | null;
}

export class Renderer extends ActorRenderer {
  private canvas: Canvas;
  private readonly litArrows?: Canvas;
  private readonly passageDoorCanvas = makeCanvas(PASSAGE_DOOR_SCRATCH_SIZE, PASSAGE_DOOR_SCRATCH_SIZE);
  private readonly emergencySheets = new Map<string, Canvas>();
  private readonly foregroundMasks = new FrameAlphaMasks();
  private pixelScale = 1;

  constructor(canvas: Canvas, assets: Assets, room: Room) {
    super(canvas.getContext('2d')!, assets, room);
    this.canvas = canvas;
    const lights = assets[ELEVATOR_SPRITES.lights];
    if (lights) this.litArrows = recolor(lights, LIGHT_OFF, LIGHT_ON);
  }

  /** Switches which room's camera is drawn. */
  setRoom(room: Room) {
    this.room = room;
    this.resize();
  }

  /** Drawing context, already scaled so 1 unit is 1 room pixel (valid after draw()). */
  get context() {
    return this.ctx;
  }

  /** Screen pixels per room pixel. */
  get scale() {
    return this.pixelScale;
  }

  /** Renders at an integer multiple of the room size so pixels stay square and crisp. */
  resize() {
    const ratio = window.devicePixelRatio || 1;
    const cssWidth = this.canvas.clientWidth || this.room.width;
    this.setPixelScale(Math.round((cssWidth * ratio) / this.room.width));
  }

  /** Sizes the canvas to the room at a whole number of screen pixels per room pixel. */
  setPixelScale(scale: number) {
    const { width, height } = this.room;
    scale = Math.max(1, Math.round(scale));
    if (scale === this.pixelScale && this.canvas.width === width * scale && this.canvas.height === height * scale) return;
    this.pixelScale = scale;
    this.canvas.width = width * scale;
    this.canvas.height = height * scale;
  }

  /**
   * Points the renderer at another canvas and room. Sprite caches (scaled sheets, recolours, masks)
   * are kept, so one renderer can draw any number of feeds without rebuilding them for each.
   */
  attach(canvas: Canvas, room: Room, pixelScale: number) {
    if (canvas !== this.canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d')!;
    }
    this.room = room;
    this.setPixelScale(pixelScale);
  }

  /** The elevator car, its sliding doors and arrow lights, drawn behind the room art. */
  private drawElevator(world: World, highlights: ReadonlyMap<CameraActor | Remains, string>) {
    const opening = this.room.elevator;
    const elevator = world.elevatorFor(this.room);
    if (!opening || !elevator) return;
    const ctx = this.ctx;
    const doorAsset = opening.big ? ELEVATOR_SPRITES.bigDoor : ELEVATOR_SPRITES.door;
    const door = this.assets[doorAsset];
    const lights = this.assets[ELEVATOR_SPRITES.lights];

    ctx.fillStyle = ELEVATOR_SHAFT.color;
    ctx.fillRect(opening.x, opening.y, opening.w, opening.h);
    ctx.fillStyle = ELEVATOR_SHAFT.lipColor;
    ctx.fillRect(opening.x, opening.y, opening.w, ELEVATOR_SHAFT.lipHeight);

    for (const agent of world.actorsIn(this.room).filter((a) => !a.held && a.layer === 'inside').sort((a, b) => a.y - b.y)) {
      this.drawAgent(agent, highlights.get(agent));
    }

    if (door) {
      // The room art is drawn on top afterwards, hiding the parts of the doors that slide into the wall.
      const frame = propFrame(doorAsset, door, world.time);
      const slide = Math.round(elevator.open * frame.w);
      drawPropSprite(ctx, door, doorAsset, opening.x - slide, opening.y, false, world.time);
      drawPropSprite(ctx, door, doorAsset, opening.x + opening.w + slide - frame.w, opening.y, true, world.time);
    }

    if (lights && this.litArrows) {
      const frame = propFrame(ELEVATOR_SPRITES.lights, lights, world.time);
      const x = Math.round(opening.x + (opening.w - frame.w) / 2);
      const y = opening.y - ELEVATOR_SPRITES.lightsGap - frame.h;
      drawPropSprite(ctx, lights, ELEVATOR_SPRITES.lights, x, y, false, world.time);
      if (this.room.power !== 'off' && elevator.light && Math.floor(world.time * ELEVATOR_ARROW_BLINKS_PER_SECOND) % 2 === 0) {
        const { upWidth, downX } = ELEVATOR_SPRITES;
        const sx = elevator.light === 'up' ? 0 : downX;
        const sw = elevator.light === 'up' ? upWidth : frame.w - downX;
        ctx.drawImage(this.litArrows, frame.x + sx, frame.y, sw, frame.h, x + sx, y, sw, frame.h);
      }
    }
  }

  private doorState(world: World, door: Door): PassageDoor {
    const state = world.passageDoorFor(door);
    if (!state) throw new Error(`Missing door state for ${this.room.id}/${door.id}.`);
    return state;
  }

  private passageDoorLook(world: World, art: DoorAppearance, state: PassageDoor, side: Door['side']): PassageDoorLook {
    const image = requireAsset(this.assets, art.asset);
    const panel = requireAsset(this.assets, art.panelAsset);
    const frame = passageDoorFrame(side, state.broken, art.big, art.style);
    const integrated = Boolean(art.style && DOOR_STYLES[art.style].panel.integrated);
    const panelFrame = passagePanelFrame(side, state.powered && state.unlocked, world.time, state.panelBroken, panel, art.style);
    return { image, panel, frame, panelFrame, integrated };
  }

  /** Composes the door on the scratch canvas: its artwork slid open, cut to the doorway, with an integrated panel riding on it. */
  private paintPassageDoor(mask: CanvasRenderingContext2D, art: DoorAppearance, state: PassageDoor, look: PassageDoorLook) {
    const { image, panel, frame, panelFrame, integrated } = look;
    fitCanvas(this.passageDoorCanvas, frame.w, frame.h);
    const slide = passageDoorSlide(state.open, frame, art.style);
    mask.globalCompositeOperation = 'source-over';
    mask.clearRect(0, 0, this.passageDoorCanvas.width, this.passageDoorCanvas.height);
    mask.drawImage(image, frame.x, frame.y, frame.w, frame.h, slide.x, slide.y, frame.w, frame.h);
    if (integrated) {
      mask.save();
      if (!state.powered) mask.filter = UNPOWERED_PANEL_FILTER;
      drawSpriteFrame(mask, panel, panelFrame, art.panel.x - art.x + slide.x, art.panel.y - art.y + slide.y, false);
      mask.restore();
    }
    mask.globalCompositeOperation = 'destination-in';
    mask.drawImage(image, frame.x, frame.y, frame.w, frame.h, 0, 0, frame.w, frame.h);
    mask.globalCompositeOperation = 'source-over';
  }

  private drawPassageDoors(world: World, foreground = false) {
    const ctx = this.ctx;
    const mask = context(this.passageDoorCanvas);
    for (const door of this.room.doors ?? []) {
      if ((door.side === 'south') !== foreground) continue;
      const art = door.appearance;
      if (!art) continue;
      const state = this.doorState(world, door);
      const look = this.passageDoorLook(world, art, state, door.side);
      const { panel, frame, panelFrame, integrated } = look;
      this.paintPassageDoor(mask, art, state, look);
      ctx.save();
      if (foreground) ctx.globalAlpha *= FOREGROUND_DOOR_ALPHA;
      drawSpriteFrame(ctx, this.passageDoorCanvas, { x: 0, y: 0, w: frame.w, h: frame.h }, art.x, art.y, false);
      if (!integrated) {
        if (!state.powered) ctx.filter = UNPOWERED_PANEL_FILTER;
        drawSpriteFrame(ctx, panel, panelFrame, art.panel.x, art.panel.y, art.panelFlip);
      }
      ctx.restore();
    }
  }

  private drawDoorGlows(world: World, darkness: number) {
    const ctx = this.ctx;
    for (const door of this.room.doors ?? []) {
      const art = door.appearance;
      if (!art) continue;
      const state = this.doorState(world, door);
      if (!state.powered || state.panelBroken) continue;
      const sideWall = door.side === 'west' || door.side === 'east';
      const panel = passagePanelFrame(door.side, state.unlocked, world.time, false, undefined, art.style);
      const styledPanel = art.style && DOOR_STYLES[art.style].panel;
      const indicator = styledPanel ? styledPanel.indicator : sideWall ? DOOR_INDICATOR.sideWall : DOOR_INDICATOR.facing;
      const radius = DOOR_INDICATOR.radius + (DOOR_INDICATOR.darkRadius - DOOR_INDICATOR.radius) * darkness;
      const alpha = DOOR_INDICATOR.alpha + (DOOR_INDICATOR.darkAlpha - DOOR_INDICATOR.alpha) * darkness;
      const slide = styledPanel && styledPanel.integrated
        ? passageDoorSlide(state.open, passageDoorFrame(door.side, false, art.big, art.style), art.style)
        : { x: 0, y: 0 };
      const x = art.panel.x + (art.panelFlip ? panel.w - indicator.x : indicator.x) + slide.x;
      const y = art.panel.y + indicator.y + slide.y;
      if (styledPanel && styledPanel.integrated && x < art.x) continue;
      ctx.save();
      if (door.side === 'south') ctx.globalAlpha *= FOREGROUND_DOOR_ALPHA;
      ctx.globalCompositeOperation = 'screen';
      fillGlow(ctx, x, y, radius, `rgba(${state.unlocked ? DOOR_INDICATOR.unlockedRgb : DOOR_INDICATOR.lockedRgb}, ${alpha})`);
      ctx.restore();
    }
  }

  /** Emergency lights are light sources, so they stay bright above the dim and tint, with a red halo. */
  private drawEmergencyLights(time: number) {
    const ctx = this.ctx;
    for (const prop of this.room.props) {
      if (!prop.emergency) continue;
      this.drawProp(prop, time);
      const { radius, stretch, alpha, rgb } = EMERGENCY_GLOW;
      ctx.save();
      ctx.translate(prop.x + prop.w / 2, prop.y + prop.h / 2);
      ctx.scale(stretch, 1);
      ctx.globalCompositeOperation = 'screen';
      fillGlow(ctx, 0, 0, radius, `rgba(${rgb}, ${alpha})`);
      ctx.restore();
    }
  }

  /** The artwork recoloured red, cached per asset: each pixel keeps its brightest channel as red and only a trace of green and blue. */
  private emergencySheet(asset: string, image: HTMLImageElement): Canvas {
    let red = this.emergencySheets.get(asset);
    if (!red) {
      red = makeCanvas(image.width, image.height);
      const ctx = context(red);
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, image.width, image.height);
      for (let i = 0; i < pixels.data.length; i += 4) {
        const brightness = Math.max(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]);
        pixels.data[i] = brightness;
        pixels.data[i + 1] = Math.round(brightness * EMERGENCY_RED_LEAK);
        pixels.data[i + 2] = Math.round(brightness * EMERGENCY_RED_LEAK);
      }
      ctx.putImageData(pixels, 0, 0);
      this.emergencySheets.set(asset, red);
    }
    return red;
  }

  private propVisual(prop: Prop, time: number) {
    const image = requireAsset(this.assets, prop.asset);
    const visual = visualPropFrame(prop.asset, image, time, prop.look, this.assets['missing-texture']);
    if (!prop.emergency || visual.image !== image) return visual;
    return { image: this.emergencySheet(prop.asset, image), frame: visual.frame };
  }

  private drawProp(prop: Prop, time: number) {
    const visual = this.propVisual(prop, time);
    drawSpriteFrame(this.ctx, visual.image, visual.frame, prop.x, prop.y, prop.flip);
  }

  private drawItemLight(item: Item, x: number, y: number, scale = 1, flip = item.flip, alpha = 1) {
    const light = item.light;
    if (!light) return;
    const ctx = this.ctx;
    const radius = light.radius * scale;
    const cx = x + Math.max(1, Math.round(item.w * scale)) / 2;
    const cy = y + Math.max(1, Math.round(item.h * scale)) / 2;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = alpha * ITEM_GLOW_ALPHA;
    fillGlow(ctx, cx, cy, radius, light.color);
    ctx.globalAlpha = alpha;
    drawItemSprite(ctx, requireAsset(this.assets, item.asset), item, x, y, scale, flip);
    ctx.restore();
  }

  private drawForeground(file: string, world: World, reveal: ForegroundReveal, depth?: number) {
    const asset = `foreground:${roomArtId(this.room)}:${file}`;
    const image = requireAsset(this.assets, asset);
    const mask = this.foregroundMasks.get(asset, image, wholeImage(image));
    const px = reveal.pointer ? Math.floor(reveal.pointer.x) : -1;
    const py = reveal.pointer ? Math.floor(reveal.pointer.y) : -1;
    const hovered = px >= 0 && py >= 0 && px < mask.w && py < mask.h && mask.alpha[py * mask.w + px] > 0;
    const covered = [reveal.selected, reveal.followed].some((actor) =>
      actor && this.overlapsForeground(actor, world, mask, depth));
    this.ctx.save();
    if (hovered || covered) this.ctx.globalAlpha *= FOREGROUND_REVEAL_ALPHA;
    this.ctx.drawImage(image, 0, 0);
    this.ctx.restore();
  }

  draw(world: World, highlights: ReadonlyMap<CameraActor | Remains, string>, reveal: ForegroundReveal = {}) {
    const ctx = this.ctx;
    const { room } = this;
    ctx.setTransform(this.pixelScale, 0, 0, this.pixelScale, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = BACKGROUND_COLOR;
    ctx.fillRect(0, 0, room.width, room.height);

    this.drawBackdrop(world, highlights);
    this.collectDrawables(world, highlights, reveal).sort((a, b) => a.depth - b.depth).forEach((item) => item.draw());
    this.drawPassageDoors(world, true);
    for (const file of room.foregrounds ?? []) {
      if (room.foregroundDepths?.[file] === undefined) this.drawForeground(file, world, reveal);
    }
    for (const prop of room.props.filter((prop) => prop.layer === 'foreground').sort((a, b) => propDepth(a) - propDepth(b))) {
      this.drawProp(prop, world.time);
    }
    this.drawLighting(world);
  }

  /** Everything visible through openings in the room art is drawn first, then the room covers it. */
  private drawBackdrop(world: World, highlights: ReadonlyMap<CameraActor | Remains, string>) {
    const ctx = this.ctx;
    const { assets, room } = this;
    this.drawElevator(world, highlights);
    ctx.drawImage(requireAsset(assets, `room:${roomArtId(room)}`), 0, 0);
    this.drawPassageDoors(world);
    if (this.underlay) {
      ctx.save();
      this.underlay(ctx, room);
      ctx.restore();
    }
  }

  /** Scene objects share one depth-sorted pass, ordered by where they touch the floor. */
  private collectDrawables(world: World, highlights: ReadonlyMap<CameraActor | Remains, string>, reveal: ForegroundReveal): Drawable[] {
    const ctx = this.ctx;
    const { assets, room } = this;
    const drawables: Drawable[] = [];
    for (const file of room.foregrounds ?? []) {
      const floorY = room.foregroundDepths?.[file];
      if (floorY === undefined) continue;
      const depth = floorY - 0.5;
      drawables.push({ depth, draw: () => this.drawForeground(file, world, reveal, depth) });
    }
    for (const prop of room.props) {
      if (prop.layer === 'foreground') continue;
      if (propTypeOf(prop.type).depthLine) drawables.push(...this.depthLineStrips(prop, world.time));
      else drawables.push({ depth: propDepth(prop) - 0.5, draw: () => this.drawProp(prop, world.time) });
    }
    for (const item of room.items ?? []) {
      drawables.push({ depth: item.y + item.h - 0.5, draw: () => drawItemSprite(ctx, requireAsset(assets, item.asset), item) });
    }
    for (const remains of room.remains ?? []) {
      drawables.push({ depth: remainsDepth(remains), draw: () => this.drawRemains(remains, highlights.get(remains)) });
    }
    for (const particle of world.particles.in(room)) {
      drawables.push({ depth: particle.depth, draw: () => drawParticle(ctx, requireAsset(assets, particle.asset), particle) });
    }
    for (const actor of world.actorsIn(room)) {
      if (actor.insideProp || actor.held || actor.layer !== 'room') continue;
      drawables.push({ depth: actorDepth(actor), draw: () => this.drawAgent(actor, highlights.get(actor)) });
    }
    return drawables;
  }

  /** A prop on an angled floor edge is cut into vertical strips of equal depth, so actors can stand between them. */
  private depthLineStrips(prop: Prop, time: number): Drawable[] {
    const ctx = this.ctx;
    const visual = this.propVisual(prop, time);
    const strips: Drawable[] = [];
    for (let x = 0; x < prop.w;) {
      const depth = propDepthAt(prop, prop.x + x + 0.5) - 0.5;
      let next = x + 1;
      while (next < prop.w && propDepthAt(prop, prop.x + next + 0.5) - 0.5 === depth) next++;
      const offset = x;
      const width = next - x;
      const frame = {
        ...visual.frame,
        x: visual.frame.x + (prop.flip ? visual.frame.w - offset - width : offset),
        w: width,
      };
      strips.push({
        depth,
        draw: () => drawSpriteFrame(ctx, visual.image, frame, prop.x + offset, prop.y, prop.flip),
      });
      x = next;
    }
    return strips;
  }

  /** Dimming and emergency tint first, then the light sources that shine through them. */
  private drawLighting(world: World) {
    const dim = this.drawDimming(world.time);
    this.drawDoorGlows(world, dim);
    this.drawItemLights(world);
  }

  /** Emergency lighting looks as dim as darkness, tinted red, without changing gameplay darkness. Returns how dim the room looks. */
  private drawDimming(time: number): number {
    const ctx = this.ctx;
    const { room } = this;
    const emergency = room.power === 'backup' && room.props.some((prop) => prop.emergency);
    const dim = emergency ? 1 : room.visualDarkness;
    if (dim > 0) {
      ctx.fillStyle = `rgba(0, 0, 0, ${dim * DARKNESS_ALPHA})`;
      ctx.fillRect(0, 0, room.width, room.height);
    }
    if (emergency) {
      ctx.save();
      // 'color' recolours by hue only, keeping each pixel's brightness, so every floor palette tints evenly.
      ctx.globalCompositeOperation = 'color';
      ctx.fillStyle = EMERGENCY_TINT;
      ctx.fillRect(0, 0, room.width, room.height);
      ctx.restore();
      this.drawEmergencyLights(time);
    }
    return dim;
  }

  private drawItemLights(world: World) {
    const { room } = this;
    for (const item of room.items ?? []) this.drawItemLight(item, item.x, item.y);
    for (const actor of world.actorsIn(room)) {
      if (actor instanceof Creature || actor.insideProp || actor.held || actor.layer !== 'room' || !actor.item?.light) continue;
      const carried = this.carriedItemPlacement(actor);
      if (carried) this.drawItemLight(carried.item, carried.x, carried.y, carried.scale, carried.flip,
        actor.alpha * (actor.ghost ? GHOST_ALPHA : 1));
    }
  }
}
