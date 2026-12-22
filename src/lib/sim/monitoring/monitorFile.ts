import type { Agent } from '../actors/agent.ts';
import { Creature } from '../actors/creature.ts';
import { el, setText } from './monitorDom.ts';
import { NEEDS } from '../actors/needs.ts';
import type { Room } from '../rooms/room.ts';
import { roomTitle } from '../rooms/roomTitles.ts';
import { entityDisplayName } from '../actors/roster.ts';
import { scheduleFor } from '../actors/schedule.ts';
import type { LiveStats } from '../actors/stats.ts';
import { MOOD_LABELS, moodOf } from '../actors/satisfaction.ts';
import { voreTypeLabel } from '../vore/vore.ts';
import type { CameraActor, World } from '../world.ts';

const SCHEDULE_LABELS = { work: 'Working hours', lunch: 'Lunch break', break: 'Short break', free: 'Free time' } as const;
const STAT_LABELS = [
  ['hp', 'HP'], ['stamina', 'Stamina'], ['magic', 'Magic'],
  ['hunger', 'Hunger'], ['thirst', 'Thirst'], ['satisfaction', 'Satisfaction'],
] as const;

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

  render(actor: CameraActor | null, viewed: Room) {
    const world = this.world;
    const creature = actor instanceof Creature ? actor : null;
    const agent = actor instanceof Creature ? null : actor;
    const twin = agent ? hasTwin(world, agent) : false;
    const onScreen = actor?.room === viewed;
    const period = agent ? scheduleFor(agent.character, world.now()) : 'free';
    const key = creature ? `resident|${creature.character.id}|${onScreen}|${creature.contained}|${creature.away}|${creature.escaped}|${creature.room.id}|${voreKey(world, creature)}` :
      agent ? `${agent.uid}|${agent.revealed}|${agent.removed}|${twin}|${agent.room.id}|${onScreen}|${period}|${agent.item?.type ?? ''}|${agent.inventory.map((item) => item.type).join(',')}|${voreKey(world, agent)}` : '';
    if (key === this.key) {
      if (actor && this.activityNode) setText(this.activityNode, this.statusText(actor));
      if (actor) this.updateStats(actor);
      return;
    }
    this.key = key;
    this.statNodes.clear();

    if (!actor) {
      this.node.replaceChildren(el('p', 'monitor-file-empty', 'Select someone on the feed to pull up their file.'));
      this.activityNode = null;
      return;
    }

    const revealed = agent?.revealed && agent.impostor;
    const character = actor.character;
    const entity = creature?.character || revealed;
    const head = el('div', 'monitor-file-head');
    const image = entity ? entity.image : character.image;
    if (image) {
      const photo = el('img', 'monitor-file-photo');
      photo.src = image;
      photo.alt = '';
      photo.width = 72;
      photo.height = 72;
      head.append(photo);
    }
    const titleBlock = el('div', 'monitor-file-title');
    titleBlock.append(
      el('p', 'panel-kicker', entity ? `Entity file · ID ${entity.name}` : `${character.href ? 'Personnel file' : 'Facility badge'} · ID ${agent!.character.employeeID}`),
      el('h3', undefined, entity ? entityDisplayName(entity) : character.name),
      el('p', 'monitor-file-role', creature ? `${creature.character.containmentClass} class` :
        revealed ? `Shapeshifter posing as ${character.name}` : agent!.character.position),
    );
    head.append(titleBlock);
    this.node.style.setProperty('--file-tint', revealed ? 'var(--danger)' : character.tint);

    const stats = el('dl', 'monitor-file-stats');
    const stat = (label: string, value: string) => {
      const row = el('div');
      const dd = el('dd', undefined, value);
      row.append(el('dt', undefined, label), dd);
      stats.append(row);
      return dd;
    };
    if (creature) stat('Species', creature.character.species);
    if (agent && !revealed) {
      const character = agent.character;
      stat('Clearance', /^\d+$/.test(character.accessLevel) ? `Level ${character.accessLevel}` : character.accessLevel);
      stat('Species', character.species);
      const shift = agent.security && character.schedule?.[0];
      stat('Schedule', shift ? `Security watch ${shift.start}–${shift.end}` : SCHEDULE_LABELS[period]);
      if (agent.security) stat('Assigned post', `${roomTitle(world, agent.security.post)} · ${agent.security.post.camera}`);
    }
    this.activityNode = stat('Status', this.statusText(actor));
    const { inside, contents } = actor.vore;
    if (inside) stat('Inside', `${inside.predator.character.name} · ${voreTypeLabel(inside.type)}`);
    if (contents.length) {
      stat('Holding', contents.map(({ prey, phase }) =>
        phase.kind === 'absorbing' ? `${prey.character.name} (absorbing)` : prey.character.name).join(', '));
    }
    if (agent) {
      stat('Item', agent.item?.type ?? 'Empty');
      stat('Inventory', agent.inventory.map((item) => item.type.replaceAll('_', ' ')).join(', ') || 'Empty');
    }
    for (const [statKey, label] of STAT_LABELS) {
      const node = stat(label, '');
      if (statKey === 'hunger' || statKey === 'thirst') {
        const need = NEEDS[statKey];
        node.title = `0 = ${need.emptyLabel}; maximum = ${need.fullLabel}`;
      }
      this.statNodes.set(statKey, node);
    }
    this.updateStats(actor);
    const loose = creature && !creature.contained && !creature.away && !creature.consumed;
    if (loose) stat('Assigned cell', `${roomTitle(world, creature.home)} · ${creature.home.camera}`);
    if (creature?.escaped) stat('Location', 'Outside the facility');
    else if (!agent?.removed && !creature?.consumed) {
      const location = stat(creature && !loose ? 'Assigned cell' : 'Location', `${roomTitle(world, actor.room)} · ${actor.room.camera}`);
      if (!onScreen) {
        const jump = el('button', 'monitor-file-jump', `View ${actor.room.camera} →`);
        jump.type = 'button';
        jump.addEventListener('click', () => this.jumpTo(actor.room));
        location.append(jump);
      }
    }

    const parts: HTMLElement[] = [head, stats];
    if (twin) parts.push(el('p', 'monitor-file-warning', 'A1: Duplicate badge signal detected for this ID.'));
    if (agent && !revealed && agent.character.traits.length) {
      const traits = el('ul', 'monitor-file-traits');
      traits.append(...agent.character.traits.map((trait) => el('li', undefined, trait)));
      parts.push(traits);
    }
    const href = entity ? entity.href : character.href;
    if (href) {
      const link = el('a', 'btn monitor-file-link', 'Open database file →');
      link.href = href;
      parts.push(link);
    }
    this.node.replaceChildren(...parts);
  }

  /** What the file's status line says: the activity, or why there is none. */
  private statusText(actor: CameraActor) {
    if (actor.vore.ownRemains) {
      return actor.vore.ownRemains.label;
    }
    if (actor instanceof Creature || !actor.removed) return actor.activity;
    return this.world.vore.consumed.has(actor.character.id) ? 'Absorbed' : 'Off camera';
  }

  private updateStats(actor: CameraActor) {
    for (const [key, node] of this.statNodes) {
      const { current, max } = actor.stats[key];
      const value = `${Math.round(current)} / ${max}`;
      setText(node, key === 'magic' && !actor.hasMagic ? 'None'
        : key === 'satisfaction' ? `${value} · ${MOOD_LABELS[moodOf(actor)]}` : value);
    }
  }
}
