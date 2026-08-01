import { readFileSync } from 'node:fs';

// User-facing strings never live in the templates. English only for now;
// Gujarati and Hindi get their own file when the shop asks for them.
const strings = JSON.parse(readFileSync('locales/en.json', 'utf8'));

export function t(key) {
  return strings[key] ?? key;
}
