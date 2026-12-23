import { drawItemSprite, drawPropSprite, type Assets } from '../rendering/render.ts';
import { Prop, type PlacedProp } from '../props/prop.ts';
import { propBounds } from '../props/propGeometry.ts';
import type { PlacedItem } from '../items/item.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { Rect } from '../rooms/navMap.ts';
import type { PropEditor } from './propEditor.ts';
import type { PropCollisionEditor } from './propCollisionEditor.ts';
import { editorBounds, type EditorSelection } from './propEditorSelection.ts';

const COLORS = {
  floor: 'rgba(5, 255, 0, 0.12)',
  blocked: 'rgba(255, 60, 60, 0.4)',
  seat: '#7ef5ff',
  outline: 'rgba(255, 255, 255, 0.45)',
  selected: '#f5d970',
  ghost: '#33ff99',
  marquee: 'rgba(245, 217, 112, 0.12)',
  interaction: '#7ef5ff',
  unavailable: '#ff6060',
  collision: 'rgba(255, 60, 60, 0.35)',
  collisionEdge: '#ff8a8a',
  frame: 'rgba(255, 255, 255, 0.7)',
  handle: '#ffffff',
  handleEdge: 'rgba(5, 8, 13, 0.9)',
};

/** Editor overlays use live prop geometry, not the navigation cache rebuilt after a drag. */
export function drawEditor(
  editor: PropEditor, ctx: CanvasRenderingContext2D, assets: Assets,
  ghost: PlacedProp | PlacedItem | null, scale: number, time: number,
) {
  const { room, selection, selected, selectedDoor, collision, marquee } = editor;
  const line = 1 / scale;
  ctx.save();

  ctx.fillStyle = COLORS.floor;
  room.floorSpans.forEach((spans, y) => {
    for (let i = 0; i < spans.length; i += 2) ctx.fillRect(spans[i], y, spans[i + 1] - spans[i], 1);
  });
  ctx.fillStyle = COLORS.blocked;
  for (const prop of room.props) {
    for (const rect of prop.blockedAreas) ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  }
  ctx.fillStyle = COLORS.seat;
  for (const prop of room.props) {
    for (const seat of prop.seats) ctx.fillRect(seat.x - 1, seat.y - 1, 3, 3);
  }

  ctx.lineWidth = line;
  ctx.setLineDash([3 * line, 2 * line]);
  ctx.strokeStyle = COLORS.outline;
  for (const object of [...room.props, ...room.items]) {
    const bounds = editorBounds(object);
    if (!selection.has(object)) ctx.strokeRect(bounds.x + line / 2, bounds.y + line / 2, bounds.w - line, bounds.h - line);
  }
  let door: { bounds: Rect; label: string } | undefined;
  for (const { door: passage, part, bounds } of editor.doorParts()) {
    if (passage === selectedDoor?.door && part === selectedDoor.part) {
      door = { bounds, label: `${passage.id} ${part}` };
    } else {
      ctx.strokeRect(bounds.x + line / 2, bounds.y + line / 2, bounds.w - line, bounds.h - line);
    }
  }
  ctx.setLineDash([]);

  if (collision) {
    drawCollision(ctx, room, collision, scale);
  } else if (selected) {
    outline(ctx, room, editorBounds(selected), COLORS.selected, scale, `${selected.type} ${selected.x}, ${selected.y}`);
    if (selected instanceof Prop) drawInteractions(ctx, room, selected, scale);
  } else if (selection.size > 1) {
    drawGroup(ctx, room, selection, scale);
  }
  if (door) outline(ctx, room, door.bounds, COLORS.selected, scale, door.label);

  if (marquee) {
    ctx.fillStyle = COLORS.marquee;
    ctx.fillRect(marquee.x, marquee.y, marquee.w, marquee.h);
    ctx.strokeStyle = COLORS.selected;
    ctx.lineWidth = line;
    ctx.setLineDash([3 * line, 2 * line]);
    ctx.strokeRect(marquee.x, marquee.y, marquee.w, marquee.h);
    ctx.setLineDash([]);
  }

  if (ghost) {
    const isItem = ghost.asset.startsWith('item:');
    ctx.globalAlpha = 0.65;
    if (isItem) drawItemSprite(ctx, assets[ghost.asset], ghost);
    else drawPropSprite(ctx, assets[ghost.asset], ghost.asset, ghost.x, ghost.y, ghost.flip, time, undefined, assets['missing-texture']);
    ctx.globalAlpha = 1;
    outline(ctx, room, isItem ? ghost : propBounds(ghost), COLORS.ghost, scale, `${ghost.type} ${ghost.x}, ${ghost.y}`);
    if (!isItem) {
      const prop = new Prop(ghost);
      ctx.fillStyle = COLORS.blocked;
      for (const blocked of prop.blockedAreas) ctx.fillRect(blocked.x, blocked.y, blocked.w, blocked.h);
      drawInteractions(ctx, room, prop, scale);
    }
  }
  ctx.restore();
}

/** Each selected object outlined, plus one labelled box around the whole group. */
function drawGroup(ctx: CanvasRenderingContext2D, room: Room, selection: EditorSelection, scale: number) {
  const line = 1 / scale;
  ctx.strokeStyle = COLORS.selected;
  ctx.lineWidth = line;
  for (const object of selection) {
    const { x, y, w, h } = editorBounds(object);
    ctx.strokeRect(x - line / 2, y - line / 2, w + line, h + line);
  }
  const bounds = selection.bounds;
  if (!bounds) return;
  const padding = 3 * line;
  const box = { x: bounds.x - padding, y: bounds.y - padding, w: bounds.w + 2 * padding, h: bounds.h + 2 * padding };
  ctx.setLineDash([4 * line, 3 * line]);
  outline(ctx, room, box, COLORS.selected, scale,
    `${selection.size} selected ${Math.round(bounds.x)}, ${Math.round(bounds.y)}`);
  ctx.setLineDash([]);
}

/** Frame-relative collision areas and handles; seat and use markers stay visible. */
function drawCollision(ctx: CanvasRenderingContext2D, room: Room, collision: PropCollisionEditor, scale: number) {
  collision.viewScale = scale;
  const line = 1 / scale;
  const { frame, roomAreas, selected } = collision;
  const count = roomAreas.length;
  outline(ctx, room, frame, COLORS.collisionEdge, scale,
    `Collision: ${collision.type} · ${count ? `${count} area${count === 1 ? '' : 's'}` : 'drag to draw'}`);
  ctx.lineWidth = line;
  ctx.setLineDash([2 * line, 2 * line]);
  ctx.strokeStyle = COLORS.frame;
  ctx.strokeRect(frame.x, frame.y, frame.w, frame.h);
  ctx.setLineDash([]);
  roomAreas.forEach((area, index) => {
    if (index === selected) return;
    ctx.fillStyle = COLORS.collision;
    ctx.fillRect(area.x, area.y, area.w, area.h);
    ctx.strokeStyle = COLORS.collisionEdge;
    ctx.strokeRect(area.x + line / 2, area.y + line / 2, area.w - line, area.h - line);
  });
  const labels: Rect[] = [];
  const area = selected === null ? null : roomAreas[selected];
  const saved = collision.selectedArea;
  if (area && saved && selected !== null) {
    ctx.fillStyle = COLORS.collision;
    ctx.fillRect(area.x, area.y, area.w, area.h);
    ctx.strokeStyle = COLORS.selected;
    ctx.strokeRect(area.x + line / 2, area.y + line / 2, area.w - line, area.h - line);
    for (const { rect } of collision.handles()) {
      ctx.fillStyle = COLORS.handle;
      ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
      ctx.strokeStyle = COLORS.handleEdge;
      ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    }
    drawInteractionLabel(ctx, room, { x: area.x, y: area.y + area.h + 18 * line },
      `#${selected + 1} ${saved.w}×${saved.h} at ${saved.x}, ${saved.y}`, COLORS.selected, scale, labels);
  }
  drawInteractions(ctx, room, collision.prop, scale, { collision: false, labels });
}

function drawInteractions(ctx: CanvasRenderingContext2D, room: Room, prop: Prop, scale: number,
  { collision = true, labels = [] }: { collision?: boolean; labels?: Rect[] } = {}) {
  const blocked = collision ? prop.blockedAreas : [];
  ctx.strokeStyle = COLORS.unavailable;
  ctx.lineWidth = 1 / scale;
  for (const rect of blocked) ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  const lowest = blocked.reduce<Rect | null>((low, rect) => !low || rect.y + rect.h > low.y + low.h ? rect : low, null);
  if (lowest) {
    drawInteractionLabel(ctx, room, { x: lowest.x, y: lowest.y + lowest.h + 14 / scale }, 'Collision', COLORS.unavailable, scale, labels);
  }
  const seats = prop.seats;
  if (seats.length) {
    for (const seat of seats) drawInteractionMarker(ctx, room, seat, `Sit: ${seat.facing}`, COLORS.seat, scale, labels);
  } else {
    const stand = prop.standPoint(room);
    drawInteractionMarker(ctx, room, stand ?? prop.interactionPoint,
      stand ? `Use: ${prop.side}` : `No floor: ${prop.side}`,
      stand ? COLORS.interaction : COLORS.unavailable, scale, labels);
  }
}

function drawInteractionMarker(ctx: CanvasRenderingContext2D, room: Room, point: Point, label: string, color: string, scale: number, labels: Rect[]) {
  const line = 1 / scale;
  const x = Math.max(2 * line, Math.min(room.width - 2 * line, point.x));
  const y = Math.max(2 * line, Math.min(room.height - 2 * line, point.y));
  ctx.fillStyle = color;
  ctx.fillRect(x - 2 * line, y - 2 * line, 4 * line, 4 * line);
  drawInteractionLabel(ctx, room, { x: x + 4 * line, y }, label, color, scale, labels);
}

function drawInteractionLabel(ctx: CanvasRenderingContext2D, room: Room, point: Point, label: string, color: string, scale: number, labels: Rect[]) {
  const line = 1 / scale;
  ctx.font = `${10 * line}px ui-monospace, monospace`;
  const width = ctx.measureText(label).width + 4 * line;
  const labelX = Math.max(0, Math.min(room.width - width, point.x));
  const preferredY = Math.max(0, Math.min(room.height - 12 * line, point.y - 12 * line));
  let labelY = preferredY;
  const overlaps = (y: number) => labels.some((rect) =>
    labelX < rect.x + rect.w && labelX + width > rect.x &&
    y < rect.y + rect.h && y + 12 * line > rect.y);
  for (let row = 1; overlaps(labelY) && row <= labels.length; row++) {
    const above = preferredY - row * 14 * line;
    const below = preferredY + row * 14 * line;
    if (above >= 0 && !overlaps(above)) labelY = above;
    else if (below + 12 * line <= room.height && !overlaps(below)) labelY = below;
  }
  labels.push({ x: labelX, y: labelY, w: width, h: 12 * line });
  ctx.fillStyle = 'rgba(5, 8, 13, 0.85)';
  ctx.fillRect(labelX, labelY, width, 12 * line);
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(label, labelX + 2 * line, labelY + 6 * line);
}

function outline(ctx: CanvasRenderingContext2D, room: Room, bounds: Rect, color: string, scale: number, label: string) {
  const line = 1 / scale;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2 * line;
  ctx.strokeRect(bounds.x - line, bounds.y - line, bounds.w + 2 * line, bounds.h + 2 * line);

  ctx.font = `${11 * line}px ui-monospace, monospace`;
  const width = ctx.measureText(label).width + 6 * line;
  const height = 14 * line;
  const x = Math.min(Math.max(0, bounds.x), room.width - width);
  const y = bounds.y - height - 2 * line < 0 ? bounds.y + bounds.h + 2 * line : bounds.y - height - 2 * line;
  ctx.fillStyle = 'rgba(5, 8, 13, 0.85)';
  ctx.fillRect(x, y, width, height);
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x + 3 * line, y + height / 2);
}
