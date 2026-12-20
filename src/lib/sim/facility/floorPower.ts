import type { Prop } from '../props/prop.ts';
import type { Room } from '../rooms/room.ts';
import type { LevelPower } from '../events/levelState.ts';
import { range } from '../random.ts';
import type { World } from '../world.ts';

export const BLACKOUT_BACKUP_SECONDS = 10;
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

  constructor(world: World, level: number, rooms: readonly Room[], finishBlackout: () => void) {
    this.world = world;
    this.level = level;
    this.rooms = [...rooms].sort((a, b) => a.id.localeCompare(b.id));
    this.finishBlackout = finishBlackout;
    for (const room of rooms) room.onPropsChanged = () => this.rebuild();
    this.rebuild();
  }

  get hasBreakers(): boolean {
    return this.breakers.length > 0;
  }

  get breakersReady(): boolean {
    return this.breakers.every((prop) => prop.operating);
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
    if (this.backupAt !== undefined && this.world.time >= this.backupAt) this.refresh();
  }

  private refresh() {
    if (this.tripped && this.hasBreakers && this.breakersReady) {
      this.finishBlackout();
      return;
    }
    const mainsDown = this.tripped || !this.breakersReady;
    const previous = this.gridMode;
    if (!mainsDown) {
      this.gridMode = 'normal';
      this.backupAt = undefined;
    } else if (previous === 'normal') {
      this.gridMode = 'off';
      this.backupAt = this.world.time + BLACKOUT_BACKUP_SECONDS;
    } else if (this.backupAt !== undefined && this.world.time >= this.backupAt) {
      this.gridMode = 'backup';
      this.backupAt = undefined;
    }
    let restored = 0;
    for (const [index, room] of this.rooms.entries()) {
      // Round-robin in room ID order: fixed branches whose sizes differ by at most one.
      const transformer = this.transformers.length ? this.transformers[index % this.transformers.length] : undefined;
      const power: LevelPower = this.gridMode !== 'normal' ? this.gridMode
        : transformer && !transformer.operating ? 'backup' : 'normal';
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
