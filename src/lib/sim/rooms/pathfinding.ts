// Coarse walkability grid over a room: nearest-cell lookup, cached connected components for yes/no
// reachability, and A* paths between points. Room supplies the walkability and edge rules.

import type { Point } from './navMap.ts';

const SQRT2 = Math.SQRT2;
const NEIGHBOURS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2],
] as const;

/** Min-heap of cell indices. Each entry keeps the priority it was pushed with. */
class MinHeap {
  private items: number[] = [];
  private keys: number[] = [];

  get size() {
    return this.items.length;
  }

  push(item: number, key: number) {
    const { items, keys } = this;
    let i = items.length;
    items.push(item);
    keys.push(key);
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (keys[parent] <= key) break;
      items[i] = items[parent];
      keys[i] = keys[parent];
      i = parent;
    }
    items[i] = item;
    keys[i] = key;
  }

  pop(): number {
    const { items, keys } = this;
    const top = items[0];
    const lastItem = items.pop()!;
    const lastKey = keys.pop()!;
    if (!items.length) return top;
    // Sift the last entry down from the root.
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let child = -1;
      if (left < items.length) child = left;
      if (right < items.length && keys[right] < keys[left]) child = right;
      if (child < 0 || keys[child] >= lastKey) break;
      items[i] = items[child];
      keys[i] = keys[child];
      i = child;
    }
    items[i] = lastItem;
    keys[i] = lastKey;
    return top;
  }
}

/** Coarse walkability grid over a room, with A* path finding between points. */
export class NavGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cell: number;
  private readonly open: Uint8Array;
  private readonly canConnect: (from: Point, to: Point) => boolean;
  private readonly componentOf: Int32Array;
  private readonly components: number[][] = [];

  constructor(width: number, height: number, cell: number, isOpen: (point: Point) => boolean,
    canConnect: (from: Point, to: Point) => boolean = () => true) {
    this.canConnect = canConnect;
    this.cell = cell;
    this.cols = Math.ceil(width / cell);
    this.rows = Math.ceil(height / cell);
    this.open = new Uint8Array(this.cols * this.rows);
    this.componentOf = new Int32Array(this.open.length).fill(-1);
    for (let index = 0; index < this.open.length; index++) {
      this.open[index] = isOpen(this.center(index)) ? 1 : 0;
    }
  }

  center(index: number): Point {
    const col = index % this.cols;
    const row = (index - col) / this.cols;
    return { x: col * this.cell + (this.cell >> 1), y: row * this.cell + (this.cell >> 1) };
  }

  openCells(): number[] {
    const cells: number[] = [];
    this.open.forEach((open, index) => { if (open) cells.push(index); });
    return cells;
  }

  private neighbours(current: number, unlabelledOnly = false): [number, number][] {
    const col = current % this.cols;
    const row = (current - col) / this.cols;
    const from = this.center(current);
    const neighbours: [number, number][] = [];
    for (const [dc, dr, cost] of NEIGHBOURS) {
      const c = col + dc;
      const r = row + dr;
      if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) continue;
      const next = r * this.cols + c;
      if (!this.open[next] || (unlabelledOnly && this.componentOf[next] >= 0)) continue;
      // No cutting corners past blocked cells.
      if (dc && dr && (!this.open[row * this.cols + c] || !this.open[r * this.cols + col])) continue;
      if (this.canConnect(from, this.center(next))) neighbours.push([next, cost]);
    }
    return neighbours;
  }

  /** Cached cells in the endpoint's walkable component, using the same edges as A*. */
  reachableCells(from: Point): readonly number[] {
    const start = this.nearest(from, (point) => this.canConnect(from, point));
    return start < 0 ? [] : this.components[this.componentFrom(start)];
  }

  /**
   * Whether findPath(from, to) would succeed, without searching: edges are symmetric
   * (canConnect is), so both cells share a component exactly when a path exists.
   */
  connected(from: Point, to: Point): boolean {
    const start = this.nearest(from, (point) => this.canConnect(from, point));
    if (start < 0) return false;
    const goal = this.nearest(to, (point) => this.canConnect(point, to));
    return goal >= 0 && (goal === start || this.componentFrom(start) === this.componentOf[goal]);
  }

  /** Labels the start cell's component on first use. */
  private componentFrom(start: number): number {
    const known = this.componentOf[start];
    if (known >= 0) return known;
    const component = this.components.length;
    const cells = [start];
    this.components.push(cells);
    this.componentOf[start] = component;
    for (let i = 0; i < cells.length; i++) {
      for (const [next] of this.neighbours(cells[i], true)) {
        this.componentOf[next] = component;
        cells.push(next);
      }
    }
    cells.sort((a, b) => a - b);
    return component;
  }

  /** Closest accepted open cell on the first available ring; -1 if no cell qualifies. */
  nearest(point: Point, accepts: (point: Point) => boolean = () => true): number {
    const col = Math.min(this.cols - 1, Math.max(0, Math.floor(point.x / this.cell)));
    const row = Math.min(this.rows - 1, Math.max(0, Math.floor(point.y / this.cell)));
    const maxRadius = Math.max(this.cols, this.rows);
    for (let radius = 0; radius < maxRadius; radius++) {
      let best = -1;
      let bestDistance = Infinity;
      // Visit only the perimeter; scanning each ring's interior makes failed searches cubic.
      for (let r = Math.max(0, row - radius); r <= Math.min(this.rows - 1, row + radius); r++) {
        const edgeRow = Math.abs(r - row) === radius;
        const firstCol = edgeRow ? Math.max(0, col - radius) : col - radius;
        const lastCol = edgeRow ? Math.min(this.cols - 1, col + radius) : col + radius;
        const stride = edgeRow ? 1 : radius * 2;
        for (let c = firstCol; c <= lastCol; c += stride) {
          if (c < 0 || c >= this.cols) continue;
          const index = r * this.cols + c;
          if (!this.open[index]) continue;
          const center = this.center(index);
          if (!accepts(center)) continue;
          const distance = Math.hypot(center.x - point.x, center.y - point.y);
          if (distance < bestDistance) {
            best = index;
            bestDistance = distance;
          }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  /** Cell centres connected to both endpoints, or null if unreachable. */
  findPath(from: Point, to: Point): Point[] | null {
    const start = this.nearest(from, (point) => this.canConnect(from, point));
    const goal = this.nearest(to, (point) => this.canConnect(point, to));
    if (start < 0 || goal < 0) return null;

    const { cols, rows } = this;
    const size = cols * rows;
    const cost = new Float64Array(size).fill(Infinity);
    const cameFrom = new Int32Array(size).fill(-1);
    const closed = new Uint8Array(size);
    const goalCol = goal % cols;
    const goalRow = (goal - goalCol) / cols;
    const estimate = (index: number) => {
      const dx = Math.abs((index % cols) - goalCol);
      const dy = Math.abs(Math.floor(index / cols) - goalRow);
      return Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy);
    };

    const heap = new MinHeap();
    cost[start] = 0;
    heap.push(start, estimate(start));

    while (heap.size) {
      const current = heap.pop();
      if (current === goal) break;
      if (closed[current]) continue;
      closed[current] = 1;
      for (const [next, step] of this.neighbours(current)) {
        if (closed[next]) continue;
        const nextCost = cost[current] + step;
        if (nextCost >= cost[next]) continue;
        cost[next] = nextCost;
        cameFrom[next] = current;
        heap.push(next, nextCost + estimate(next));
      }
    }

    if (start !== goal && cameFrom[goal] < 0) return null;
    const path: Point[] = [];
    for (let index = goal; index >= 0; index = cameFrom[index]) path.push(this.center(index));
    return path.reverse();
  }
}
