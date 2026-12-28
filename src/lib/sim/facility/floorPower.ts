import type { Prop } from '../props/prop.ts';
import type { Room } from '../rooms/room.ts';
import type { LevelPower } from '../events/levelState.ts';
import { range } from '../random.ts';
import type { World } from '../world.ts';

/** The floor event that trips a floor's breakers; `LevelState` ties its start and end to the breaker hardware. */
export const BLACKOUT_EVENT = 'blackout';
/** Seconds after mains fail before the backup generator takes over. */
export const BLACKOUT_BACKUP_SECONDS = 10;
/** Longest stagger, in seconds, before a room's equipment comes back once mains are restored. */
export const BLACKOUT_RESTORE_SECONDS = 5;

/** One floor's supply: breakers gate mains, transformers feed fixed groups of rooms. */
export class FloorPower {
  private readonly world: World;
  private readonly level: number;
  private readonly rooms: readonly Room[];
  private readonly finishBlackout: () => void;
  private breakers: Prop[] = [];
  private transformers: Prop[] = [];
  private tripped = false;
  private gridMode: LevelPower = 'normal';
  private backupAt: number | undefined;
  private readonly branchBackupAt = new Map<Prop, number>();
  private nextBranchBackupAt = Infinity;

  constructor(world: World, level: number, rooms: readonly Room[], finishBlackout: () => void) {
    this.world = world;
    this.level = level;
    this.rooms = [...rooms].sort((a, b) => a.id.localeCompare(b.id));
    this.finishBlackout = finishBlackout;
    for (const room of rooms) room.onPropsChanged(() => this.rebuild());
    this.rebuild();
  }

  get hasBreakers(): boolean {
    return this.breakers.length > 0;
  }

  get breakersReady(): boolean {
    return this.breakers.every((prop) => prop.operating);
  }

  private branchFor(index: number): Prop | undefined {
    return this.transformers.length ? this.transformers[index % this.transformers.length] : undefined;
  }

  suppliesRoom(prop: Prop, room: Room): boolean {
    const index = this.rooms.indexOf(room);
    return index !== -1 && (this.breakers.includes(prop) || this.branchFor(index) === prop);
  }

  private rebuild() {
    const previousBreakers = new Set(this.breakers);
    for (const prop of [...this.breakers, ...this.transformers]) prop.onGridChange = undefined;
    this.breakers = [];
    this.transformers = [];
    for (const room of this.rooms) {
      for (const prop of room.props) {
        if (prop.kind.gridRole === 'breaker') {
          // The breaker is upstream of the mains it disconnects.
          prop.setPowerSource(() => 'normal');
          if (this.tripped && !previousBreakers.has(prop)) prop.setOn(false);
          this.breakers.push(prop);
        } else if (prop.kind.gridRole === 'transformer') {
          // A transformer draws from floor mains, never from the room or branch it feeds.
          prop.setPowerSource(() => this.gridMode);
          this.transformers.push(prop);
        } else continue;
        prop.onGridChange = () => this.refresh();
      }
    }
    for (const prop of this.branchBackupAt.keys()) {
      if (!this.transformers.includes(prop)) this.branchBackupAt.delete(prop);
    }
    this.refresh();
  }

  trip() {
    this.tripped = true;
    for (const prop of this.breakers) prop.setOn(false);
    this.refresh();
  }

  clearTrip() {
    this.tripped = false;
    this.refresh();
  }

  update() {
    if (this.world.time >= (this.backupAt ?? Infinity) ||
      this.world.time >= this.nextBranchBackupAt) this.refresh();
  }

  private refresh() {
    if (this.tripped && this.hasBreakers && this.breakersReady) {
      this.finishBlackout();
      return;
    }
    const previous = this.gridMode;
    this.updateGridMode();
    this.trackBranchFaults();
    const restored = this.applyRoomPower();
    this.announce(previous, restored);
  }

  /** Mains fall to generator backup after a delay and return once the breakers are ready and not tripped. */
  private updateGridMode() {
    const mainsDown = this.tripped || !this.breakersReady;
    if (!mainsDown) {
      this.gridMode = 'normal';
      this.backupAt = undefined;
    } else if (this.gridMode === 'normal') {
      this.gridMode = 'off';
      this.backupAt = this.world.time + BLACKOUT_BACKUP_SECONDS;
    } else if (this.backupAt !== undefined && this.world.time >= this.backupAt) {
      this.gridMode = 'backup';
      this.backupAt = undefined;
    }
  }

  /** Track hardware faults separately from loss of upstream mains; a breaker trip is not a transformer fault. */
  private trackBranchFaults() {
    this.nextBranchBackupAt = Infinity;
    for (const transformer of this.transformers) {
      if (transformer.on && !transformer.broken) {
        this.branchBackupAt.delete(transformer);
        continue;
      }
      const at = this.branchBackupAt.get(transformer) ?? this.world.time + BLACKOUT_BACKUP_SECONDS;
      this.branchBackupAt.set(transformer, at);
      if (at > this.world.time) this.nextBranchBackupAt = Math.min(this.nextBranchBackupAt, at);
    }
  }

  /** Gives every room the power of its branch, staggering equipment that comes back; returns how many rooms regained mains. */
  private applyRoomPower(): number {
    let restored = 0;
    for (const [index, room] of this.rooms.entries()) {
      // Round-robin in room ID order: fixed branches whose sizes differ by at most one.
      const transformer = this.branchFor(index);
      const branchAt = transformer && this.branchBackupAt.get(transformer);
      const power: LevelPower = this.gridMode !== 'normal' ? this.gridMode
        : branchAt === undefined ? 'normal' : this.world.time < branchAt ? 'off' : 'backup';
      if (room.power === power) continue;
      room.power = power;
      if (power !== 'normal') continue;
      restored++;
      for (const prop of room.props) {
        if (!prop.electric || prop.kind.gridRole) continue;
        const at = this.world.time + range(0, BLACKOUT_RESTORE_SECONDS);
        prop.setPowerSource(() => this.world.time < at && room.power === 'normal' ? 'off' : room.power);
      }
    }
    return restored;
  }

  private announce(previous: LevelPower, restored: number) {
    if (this.gridMode === 'off' && previous !== 'off') {
      this.world.log(`Level ${this.level}: mains power cut. Backup generator starting.`, 'alert');
    }
    if (this.gridMode === 'backup' && previous !== 'backup') {
      this.world.log(`Level ${this.level}: backup power online. Emergency lights and door panels restored.`, 'warn');
    }
    if (restored) {
      this.world.log(`Level ${this.level}: mains restored to ${restored}/${this.rooms.length} rooms. Equipment coming back online.`, 'ok');
    }
  }
}
