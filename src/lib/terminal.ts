import { navigate } from 'astro:transitions/client';
import { terminalKey } from './terminalKey';
import { formatWatchlist, type WatchlistEntry } from './watchlist';

export type OutputTone = 'default' | 'ok' | 'denied' | 'muted';

export interface TerminalContext {
  args: string[];
  raw: string;
  print: (text: string, tone?: OutputTone) => void;
  clear: () => void;
  open: (href: string) => void;
  /** How many monospace characters fit on one output line. */
  columns: () => number;
  history: readonly string[];
}

export interface TerminalCommand {
  description: string;
  usage?: string;
  aliases?: string[];
  /** Hidden commands work but are never listed by `help`. */
  hidden?: boolean;
  run: (ctx: TerminalContext) => void | Promise<void>;
}

type Destination = readonly [href: string, name: string];

const destinations: Record<string, Destination> = {
  home: ['/', 'home'],
  database: ['/database', 'database'],
  archive: ['/database', 'database'],
  facility: ['/facility', 'facility overview'],
  about: ['/about', 'About Axion'],
  contact: ['/contact', 'comms channel'],
  submit: ['/submit', 'file submission'],
  reports: ['/Articles', 'report archive'],
  articles: ['/Articles', 'report archive'],
};

// Filled at runtime from the page's data-destinations attribute (database slugs and nicknames).
const databaseDestinations: Record<string, Destination> = {};

// Filled at runtime from the page's data-watchlist attribute (published records with a wanted block).
const watchlist: WatchlistEntry[] = [];

function resolveDestination(target: string): Destination | null {
  const key = terminalKey(target);
  if (Object.hasOwn(destinations, key)) return destinations[key];
  if (Object.hasOwn(databaseDestinations, key)) return databaseDestinations[key];
  const level = key.match(/^(?:level-?|l)?([0-5])$/);
  if (level) return [`/Levels/${level[1]}`, `Level ${level[1]}`];
  const cls = key.match(/^class-?([acmsx])$/);
  if (cls) return [`/Classes/${cls[1]}`, `Class ${cls[1].toUpperCase()}`];
  return null;
}

export const commands: Record<string, TerminalCommand> = {
  help: {
    description: 'List available commands',
    aliases: ['?'],
    run: ({ print }) => {
      print('Available commands:');
      const visible = Object.entries(commands).filter(([, cmd]) => !cmd.hidden);
      const width = Math.max(...visible.map(([name, cmd]) => (cmd.usage ?? name).length));
      for (const [name, cmd] of visible) {
        print(`  ${(cmd.usage ?? name).padEnd(width)}  ${cmd.description}`, 'muted');
      }
    },
  },
  open: {
    description: 'Open a page (try: open database, open level 2)',
    usage: 'open <page>',
    aliases: ['goto', 'cd'],
    run: ({ args, print, open }) => {
      const target = args.join(' ');
      if (!target) {
        print(`Usage: open <page>`);
        print(`Pages: ${Object.keys(destinations).join(', ')}, level <0-5>`, 'muted');
        print('...or any database ID or nickname, e.g. m-031, mei, nagi, revie', 'muted');
        return;
      }
      const destination = resolveDestination(target);
      if (!destination) {
        print(`open: destination "${args.join(' ')}" not found`, 'denied');
        return;
      }
      const [href, name] = destination;
      print(`Opening ${name}...`, 'ok');
      open(href);
    },
  },
  watchlist: {
    description: 'List active security notices',
    run: ({ print, columns }) => {
      if (!watchlist.length) return print('No active security notices.', 'muted');
      print('AXION SECURITY WATCHLIST');
      for (const row of formatWatchlist(watchlist, columns())) print(row);
    },
  },
  echo: {
    description: 'Print text back to the console',
    usage: 'echo <text>',
    aliases: ['print'],
    run: ({ args, print }) => print(args.join(' ')),
  },
  date: {
    description: 'Show facility time',
    aliases: ['time'],
    run: ({ print }) => print(new Date().toString()),
  },
  whoami: {
    description: 'Show current user',
    run: ({ print }) => print('skye@axion-labs [ID: 6382] [clearance: Level 4]'),
  },
  history: {
    description: 'Show command history',
    run: ({ print, history }) => {
      if (!history.length) return print('No history.', 'muted');
      history.forEach((entry, i) => print(`  ${String(i + 1).padStart(3)}  ${entry}`, 'muted'));
    },
  },
  meow: {
    description: 'Make the cat sound',
    hidden: true,
    run: ({ print }) => print('meow! :3'),
  },
  
  clear: {
    description: 'Clear the console',
    aliases: ['cls'],
    run: ({ clear }) => clear(),
  },
};

function findCommand(name: string): TerminalCommand | undefined {
  const key = name.toLowerCase();
  if (commands[key]) return commands[key];
  return Object.values(commands).find((cmd) => cmd.aliases?.includes(key));
}

const HISTORY_LIMIT = 50;
const history: string[] = [];

export function initTerminal(root: HTMLElement) {
  if (root.dataset.terminalReady) return;
  root.dataset.terminalReady = 'true';

  try {
    Object.assign(databaseDestinations, JSON.parse(root.dataset.destinations ?? '{}'));
  } catch {}
  try {
    watchlist.splice(0, watchlist.length, ...JSON.parse(root.dataset.watchlist ?? '[]'));
  } catch {}

  const output = root.querySelector<HTMLOListElement>('[data-terminal-output]');
  const input = root.querySelector<HTMLInputElement>('[data-terminal-input]');
  const mirror = root.querySelector<HTMLElement>('[data-terminal-mirror]');
  if (!output || !input || !mirror) return;

  let historyIndex = history.length;
  let draft = '';

  const scrollToBottom = () => { root.scrollTop = root.scrollHeight; };

  const print = (text: string, tone: OutputTone = 'default') => {
    const line = document.createElement('li');
    line.className = 'console-output console-reply';
    if (tone !== 'default') line.classList.add(`console-${tone}`);
    line.textContent = text;
    output.append(line);
  };

  const columns = () => {
    const line = document.createElement('li');
    line.className = 'console-output console-reply';
    line.style.visibility = 'hidden';
    const probe = document.createElement('span');
    probe.textContent = '0'.repeat(20);
    line.append(probe);
    output.append(line);
    const style = getComputedStyle(line);
    const width = line.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const count = Math.floor(width / (probe.getBoundingClientRect().width / 20));
    line.remove();
    return count || Infinity;
  };

  const echoCommand = (text: string) => {
    const line = document.createElement('li');
    line.className = 'console-output';
    const prompt = document.createElement('span');
    prompt.className = 'console-dollar';
    prompt.textContent = '$';
    line.append(prompt, ` ${text}`);
    output.append(line);
  };

  const render = () => {
    mirror.replaceChildren();
    const value = input.value;
    const start = input.selectionStart ?? value.length;
    const end = input.selectionEnd ?? start;

    if (start !== end) {
      const selected = document.createElement('span');
      selected.className = 'console-selection';
      selected.textContent = value.slice(start, end);
      mirror.append(value.slice(0, start), selected, value.slice(end));
      return;
    }

    // Replacing the caret restarts its blink from the solid phase on each edit.
    const caret = document.createElement('span');
    caret.className = 'console-caret';
    caret.textContent = value[start] ?? '\u00a0';
    mirror.append(value.slice(0, start), caret, value.slice(start + 1));

    // Keep the cursor in view when the command is wider than the console.
    const caretLeft = caret.offsetLeft - mirror.offsetLeft;
    if (caretLeft < mirror.scrollLeft) mirror.scrollLeft = caretLeft;
    else if (caretLeft + caret.offsetWidth > mirror.scrollLeft + mirror.clientWidth) {
      mirror.scrollLeft = caretLeft + caret.offsetWidth - mirror.clientWidth;
    }
  };

  const run = async (raw: string) => {
    const trimmed = raw.trim();
    echoCommand(raw);
    if (!trimmed) return;

    if (history[history.length - 1] !== trimmed) history.push(trimmed);
    if (history.length > HISTORY_LIMIT) history.shift();

    const [name, ...args] = trimmed.split(/\s+/);
    const command = findCommand(name);
    if (!command) {
      print(`'${name}' is not recognized as a command. Type 'help' for a list of commands.`, 'denied');
      return;
    }

    try {
      await command.run({
        args,
        raw: trimmed,
        print,
        clear: () => output.replaceChildren(),
        open: (href) => { void navigate(href); },
        columns,
        history,
      });
    } catch (error) {
      print(`${name}: process terminated unexpectedly`, 'denied');
      console.error(error);
    }
  };

  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.defaultPrevented) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      // Preserve terminal clear without canceling the browser's address-bar shortcut.
      if (event.key === 'l' && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        output.replaceChildren();
      }
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      const value = input.value;
      input.value = '';
      draft = '';
      const done = run(value);
      historyIndex = history.length;
      render();
      scrollToBottom();
      void done.then(scrollToBottom);
      return;
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      if (!history.length) return;
      event.preventDefault();
      if (historyIndex === history.length) draft = input.value;
      historyIndex = event.key === 'ArrowUp'
        ? Math.max(0, historyIndex - 1)
        : Math.min(history.length, historyIndex + 1);
      input.value = historyIndex === history.length ? draft : history[historyIndex];
      input.setSelectionRange(input.value.length, input.value.length);
      render();
      scrollToBottom();
    }
  });

  for (const type of ['input', 'focus', 'blur', 'select', 'selectionchange', 'keyup', 'mouseup']) {
    input.addEventListener(type, render);
  }

  // Reading or selecting scrollback should leave it in place until the next edit.
  input.addEventListener('input', scrollToBottom);

  root.addEventListener('click', () => {
    if (window.getSelection()?.isCollapsed === false) return;
    if (document.activeElement !== input) input.focus({ preventScroll: true });
  });

  render();
  scrollToBottom();
}
