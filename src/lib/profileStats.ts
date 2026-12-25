export function normalizeStatValue(value: string | number): string {
  const text = String(value);
  return /^-?unknown-?$/i.test(text.trim()) ? 'Unknown' : text;
}
