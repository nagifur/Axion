import type { Agent } from '../actors/agent.ts';
import { Creature } from '../actors/creature.ts';
import { el, setText } from './monitorDom.ts';
import { NEEDS } from '../actors/needs.ts';
import type { Room } from '../rooms/room.ts';
import { roomTitle } from '../rooms/roomTitles.ts';
import { entityDisplayName } from '../actors/roster.ts';
import { scheduleFor, type SchedulePeriod } from '../actors/schedule.ts';
import type { LiveStats } from '../actors/stats.ts';
import { MOOD_LABELS, moodOf } from '../actors/satisfaction.ts';
import { voreTypeLabel } from '../vore/vore.ts';
import type { CameraActor, World } from '../world.ts';
import { CHARACTER_STATS, UNAVAILABLE_STAT } from './characterData.ts';

const SCHEDULE_LABELS: Record<SchedulePeriod, string> = { work: 'Working hours', lunch: 'Lunch break', break: 'Short break', free: 'Free time' };
const PHOTO_SIZE = 72;

/** Facts besides the actor itself that decide how its file reads. */
interface FileFacts {
  onScreen: boolean;
  twin: boolean;
  period: SchedulePeriod;
}

/** How a file names its subject: the face, the headline lines and the database link. */
interface FileIdentity {
  image?: string;
  href?: string;
  kicker: string;
  name: string;
  role: string;
}

/** True while the agent's badge ID is shared with an undetected shapeshifter. */
function hasTwin(world: World, agent: Agent) {
  return world.everyone().some((other) =>
    other !== agent && other.character.id === agent.character.id
    && ((other.impostor && !other.revealed) || (agent.impostor && !agent.revealed)));
}

/** What changes in a file when someone is swallowed, holds prey, or has been absorbed. */
function voreKey(world: World, actor: CameraActor) {
  const { inside, contents } = actor.vore;
  const holding = contents.map(({ prey, phase }) => `${prey.character.id}:${phase.kind}`).join(',');
  return `${inside ? `${inside.predator.character.id}:${inside.type}` : ''}|${holding}|${world.vore.consumed.has(actor.character.id)}`;
}

function fileFacts(world: World, actor: CameraActor | null, viewed: Room): FileFacts {
  const agent = actor instanceof Creature ? null : actor;
  return {
    onScreen: actor?.room === viewed,
    twin: agent ? hasTwin(world, agent) : false,
    period: agent ? scheduleFor(agent.character, world.now()) : 'free',
  };
}

/** Identifies the facts a file shows, so an unchanged file is left alone. */
function fileKey(world: World, actor: CameraActor | null, { onScreen, twin, period }: FileFacts) {
  if (!actor) return '';
  const vore = voreKey(world, actor);
  if (actor instanceof Creature) {
    return `resident|${actor.character.id}|${onScreen}|${actor.contained}|${actor.away}|${actor.escaped}|${actor.room.id}|${vore}`;
  }
  const reception = world.reception.checkInStatus(actor) ?? '';
  return `${actor.uid}|${actor.revealed}|${actor.removed}|${twin}|${actor.room.id}|${onScreen}|${period}|${actor.item?.type ?? ''}|${actor.inventory.map((item) => item.type).join(',')}|${reception}|${actor.receptionist?.prop.type ?? ''}|${vore}`;
}

/** The shapeshifter's entity record once it has been unmasked. */
function unmasked(actor: CameraActor) {
  return actor instanceof Creature ? null : actor.revealed && actor.impostor || null;
}

function identityOf(actor: CameraActor, revealed: ReturnType<typeof unmasked>): FileIdentity {
  if (actor instanceof Creature) {
    const entity = actor.character;
    return {
      image: entity.image,
      href: entity.href,
      kicker: `Entity file · ID ${entity.name}`,
      name: entityDisplayName(entity),
      role: `${entity.containmentClass} class`,
    };
  }
  const { character } = actor;
  if (revealed) {
    return {
      image: revealed.image,
      href: revealed.href,
      kicker: `Entity file · ID ${revealed.name}`,
      name: entityDisplayName(revealed),
      role: `Shapeshifter posing as ${character.name}`,
    };
  }
  return {
    image: character.image,
    href: character.href,
    kicker: `${character.href ? 'Personnel file' : 'Facility badge'} · ID ${character.employeeID}`,
    name: character.name,
    role: character.position,
  };
}

function fileHead({ image, kicker, name, role }: FileIdentity) {
  const head = el('div', 'monitor-file-head');
  if (image) {
    const photo = el('img', 'monitor-file-photo');
    photo.src = image;
    photo.alt = '';
    photo.width = PHOTO_SIZE;
    photo.height = PHOTO_SIZE;
    head.append(photo);
  }
  const titleBlock = el('div', 'monitor-file-title');
  titleBlock.append(el('p', 'panel-kicker', kicker), el('h3', undefined, name), el('p', 'monitor-file-role', role));
  head.append(titleBlock);
  return head;
}

/** The file's labelled rows; `add` hands back the value node so callers can update or decorate it. */
class FileRows {
  readonly node = el('dl', 'monitor-file-stats');

  add(label: string, value: string) {
    const row = el('div');
    const dd = el('dd', undefined, value);
    row.append(el('dt', undefined, label), dd);
    this.node.append(row);
    return dd;
  }
}

function addVoreRows(rows: FileRows, actor: CameraActor) {
  const { inside, contents } = actor.vore;
  if (inside) rows.add('Inside', `${inside.predator.character.name} · ${voreTypeLabel(inside.type)}`);
  if (contents.length) {
    rows.add('Holding', contents.map(({ prey, phase }) =>
      phase.kind === 'absorbing' ? `${prey.character.name} (absorbing)` : prey.character.name).join(', '));
  }
}

function addCarriedRows(rows: FileRows, agent: Agent) {
  rows.add('Item', agent.item?.type ?? 'Empty');
  rows.add('Inventory', agent.inventory.map((item) => item.type.replaceAll('_', ' ')).join(', ') || 'Empty');
}

/** The selected database file; only rebuilds its DOM when the file's facts change. */
export class MonitorFile {
  private key?: string;
  private activityNode: HTMLElement | null = null;
  private readonly statNodes = new Map<keyof LiveStats, HTMLElement>();
  private readonly node: HTMLElement;
  private readonly world: World;
  private readonly jumpTo: (room: Room) => void;

  constructor(
    node: HTMLElement,
    world: World,
    jumpTo: (room: Room) => void,
  ) {
    this.node = node;
    this.world = world;
    this.jumpTo = jumpTo;
  }

  render(actor: CameraActor | null, viewed: Room, unavailable?: ReadonlySet<keyof LiveStats>) {
    const facts = fileFacts(this.world, actor, viewed);
    const key = fileKey(this.world, actor, facts);
    if (key === this.key) {
      if (actor) {
        if (this.activityNode) setText(this.activityNode, this.statusText(actor));
        this.updateStats(actor, unavailable);
      }
      return;
    }
    this.key = key;
    this.statNodes.clear();

    if (!actor) {
      this.node.replaceChildren(el('p', 'monitor-file-empty', 'Select someone on the feed to pull up their file.'));
      this.activityNode = null;
      return;
    }

    const revealed = unmasked(actor);
    this.node.style.setProperty('--file-tint', revealed ? 'var(--danger)' : actor.character.tint);
    this.node.replaceChildren(...this.build(actor, facts, revealed));
    this.updateStats(actor, unavailable);
  }

  private build(actor: CameraActor, facts: FileFacts, revealed: ReturnType<typeof unmasked>) {
    const identity = identityOf(actor, revealed);
    const parts: HTMLElement[] = [fileHead(identity), this.buildRows(actor, facts, revealed)];
    if (facts.twin) parts.push(el('p', 'monitor-file-warning', 'A1: Duplicate badge signal detected for this ID.'));
    if (!(actor instanceof Creature) && !revealed && actor.character.traits.length) {
      const traits = el('ul', 'monitor-file-traits');
      traits.append(...actor.character.traits.map((trait) => el('li', undefined, trait)));
      parts.push(traits);
    }
    if (identity.href) {
      const link = el('a', 'btn monitor-file-link', 'Open database file →');
      link.href = identity.href;
      parts.push(link);
    }
    return parts;
  }

  private buildRows(actor: CameraActor, { onScreen, period }: FileFacts, revealed: ReturnType<typeof unmasked>) {
    const rows = new FileRows();
    if (actor instanceof Creature) rows.add('Species', actor.character.species);
    else if (!revealed) this.addBadgeRows(rows, actor, period);
    this.activityNode = rows.add('Status', this.statusText(actor));
    if (!(actor instanceof Creature)) {
      const checkIn = this.world.reception.checkInStatus(actor);
      if (checkIn) rows.add('Reception', checkIn);
    }
    addVoreRows(rows, actor);
    if (!(actor instanceof Creature)) addCarriedRows(rows, actor);
    this.addStatRows(rows);
    this.addLocationRows(rows, actor, onScreen);
    return rows.node;
  }

  private place(room: Room) {
    return `${roomTitle(this.world, room)} · ${room.camera}`;
  }

  private addBadgeRows(rows: FileRows, agent: Agent, period: SchedulePeriod) {
    const { character, security, receptionist } = agent;
    rows.add('Clearance', /^\d+$/.test(character.accessLevel) ? `Level ${character.accessLevel}` : character.accessLevel);
    rows.add('Species', character.species);
    const shift = security && character.schedule?.[0];
    rows.add('Schedule', shift ? `Security watch ${shift.start}–${shift.end}` : SCHEDULE_LABELS[period]);
    if (security) rows.add('Assigned post', this.place(security.post));
    if (receptionist) rows.add('Assigned duty', `Operating reception · ${this.place(receptionist.room)}`);
  }

  private addStatRows(rows: FileRows) {
    for (const [statKey, label] of CHARACTER_STATS) {
      const node = rows.add(label, '');
      if (statKey === 'hunger' || statKey === 'thirst') {
        const need = NEEDS[statKey];
        node.title = `0 = ${need.emptyLabel}; maximum = ${need.fullLabel}`;
      }
      this.statNodes.set(statKey, node);
    }
  }

  /** Where they are now, plus the home cell of a resident that is loose from it. */
  private addLocationRows(rows: FileRows, actor: CameraActor, onScreen: boolean) {
    const creature = actor instanceof Creature ? actor : null;
    const loose = creature && !creature.contained && !creature.away && !creature.consumed;
    if (loose) rows.add('Assigned cell', this.place(creature.home));
    if (creature?.escaped) {
      rows.add('Location', 'Outside the facility');
    } else if (actor instanceof Creature ? !actor.consumed : !actor.removed) {
      const location = rows.add(creature && !loose ? 'Assigned cell' : 'Location', this.place(actor.room));
      if (!onScreen) {
        const jump = el('button', 'monitor-file-jump', `View ${actor.room.camera} →`);
        jump.type = 'button';
        jump.addEventListener('click', () => this.jumpTo(actor.room));
        location.append(jump);
      }
    }
  }

  /** What the file's status line says: the activity, or why there is none. */
  private statusText(actor: CameraActor) {
    if (actor.vore.ownRemains) {
      return actor.vore.ownRemains.label;
    }
    if (actor instanceof Creature || !actor.removed) return actor.activity;
    return this.world.vore.consumed.has(actor.character.id) ? 'Absorbed' : 'Off camera';
  }

  private updateStats(actor: CameraActor, unavailable?: ReadonlySet<keyof LiveStats>) {
    for (const [key, node] of this.statNodes) {
      if (unavailable?.has(key)) {
        setText(node, UNAVAILABLE_STAT);
        continue;
      }
      const { current, max } = actor.stats[key];
      const value = `${Math.round(current)} / ${max}`;
      setText(node, key === 'magic' && !actor.hasMagic ? 'None'
        : key === 'satisfaction' ? `${value} · ${MOOD_LABELS[moodOf(actor)]}` : value);
    }
  }
}
