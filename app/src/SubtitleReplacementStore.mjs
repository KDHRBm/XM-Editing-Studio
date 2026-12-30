import { DEFAULT_SUBTITLE_REPLACEMENTS, validateSubtitleReplacements } from '../shared/subtitle-replacements.mjs';

const storageKey = 'xm.subtitle-replacements.v1';
const listeners = new Set();
let rules = DEFAULT_SUBTITLE_REPLACEMENTS;
try {
  const previous = globalThis.localStorage?.getItem(storageKey);
  if (previous != null) rules = validateSubtitleReplacements(JSON.parse(previous));
} catch { /* Keep the built-in rule when the preference cannot be read. */ }

export const subtitleReplacementRules = () => rules;
export function subscribeSubtitleReplacements(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function saveSubtitleReplacements(entries) {
  const next = validateSubtitleReplacements(entries);
  globalThis.localStorage.setItem(storageKey, JSON.stringify(next));
  rules = next;
  listeners.forEach(listener => listener());
}
