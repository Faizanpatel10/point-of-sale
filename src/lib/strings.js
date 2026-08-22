import { readFileSync, statSync } from 'node:fs';

// User-facing strings never live in the templates. English only for now;
// Gujarati and Hindi get their own file when the shop asks for them.
//
// Re-read when the file changes so a new phrase cannot sit in memory as its
// key (till.nextCustomer) after the locale file was edited.

const FILE = 'locales/en.json';
let strings = null;
let loadedMtime = -1;

function load() {
  const mtime = statSync(FILE).mtimeMs;
  if (strings === null || mtime !== loadedMtime) {
    strings = JSON.parse(readFileSync(FILE, 'utf8'));
    loadedMtime = mtime;
  }
  return strings;
}

export function t(key) {
  return load()[key] ?? key;
}
