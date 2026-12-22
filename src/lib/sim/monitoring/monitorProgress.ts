/** Viewer progress on the monitoring page, persisted in localStorage. */
export interface Progress {
  /** Raw stored IDs, possibly from older catalogs; not narrowed to AchievementId. */
  achievements: string[];
  identified: string[];
  /** Cameras the viewer has looked at, and the one they last had open. */
  cameras: string[];
  camera?: string;
}

const STORAGE_KEY = 'axion-monitor';

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export function loadProgress(): Progress {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    return {
      achievements: strings(stored.achievements),
      identified: strings(stored.identified),
      cameras: strings(stored.cameras),
      camera: typeof stored.camera === 'string' ? stored.camera : undefined,
    };
  } catch {
    return { achievements: [], identified: [], cameras: [] };
  }
}

export function saveProgress(progress: Progress) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Storage can be unavailable (private mode); progress just won't persist.
  }
}
