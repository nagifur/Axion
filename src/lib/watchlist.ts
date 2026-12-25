export interface WatchlistRecord {
  /** Database designation shown in its own column, e.g. "M-031"; omit for personnel. */
  id?: string;
  name: string;
  status: string;
}

export interface WatchlistEntry {
  id: string;
  name: string;
  status: string;
}

const keyOf = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// Schema placeholders ("█████", "None") and names that repeat the ID carry no information.
const meaningful = (value: string | undefined, id = '') => {
  const key = keyOf(value ?? '');
  return Boolean(key) && key !== 'none' && key !== keyOf(id);
};

/** Groups stay in the given order; records inside each group sort by ID, then name. */
export function watchlistEntries(groups: WatchlistRecord[][]): WatchlistEntry[] {
  return groups.flatMap((records) => records
    .map((record) => {
      const id = record.id?.trim() ?? '';
      const name = meaningful(record.name, id) ? record.name.trim() : '';
      return { id, name, status: record.status.trim().toUpperCase() || 'WANTED' };
    })
    .filter((entry) => entry.id || entry.name)
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }) || a.name.localeCompare(b.name, 'en')));
}

/**
 * Monospace rows: ID and name share one label column so personnel names start at the
 * left edge. When the table is wider than `columns`, each status moves to an indented
 * line under its record instead of wrapping unpredictably.
 */
export function formatWatchlist(entries: readonly WatchlistEntry[], columns = Infinity, gap = 4): string[] {
  const idWidth = Math.max(0, ...entries.filter((entry) => entry.id).map((entry) => entry.id.length));
  const labelsWith = (space: number) => entries.map((entry) => {
    if (!entry.id) return entry.name;
    return entry.name ? `${entry.id.padEnd(idWidth + space)}${entry.name}` : entry.id;
  });
  const labels = labelsWith(gap);
  const labelWidth = Math.max(0, ...labels.map((label) => label.length));
  const tableWidth = labelWidth + gap + Math.max(0, ...entries.map((entry) => entry.status.length));
  if (tableWidth > columns) {
    return labelsWith(2).flatMap((label, i) => [label, `  ${entries[i].status}`]);
  }
  return labels.map((label, i) => `${label.padEnd(labelWidth + gap)}${entries[i].status}`);
}
