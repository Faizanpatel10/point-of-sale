import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// User-facing strings live in locale files, never hardcoded in templates.
// Receipts are tax documents and intentionally stay English (receipt.js does
// not call t()).
//
// Re-read each file when it changes on disk so edited phrases take effect
// immediately without a restart.

export const LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'gu', label: 'ગુજરાતી (Gujarati)' },
  { code: 'gu-Latn', label: 'Gujarati (Romanised)' },
  { code: 'hi', label: 'हिन्दी (Hindi)' },
  { code: 'hi-Latn', label: 'Hindi (Romanised)' },
];

const SUPPORTED = new Set(LANGUAGES.map((l) => l.code));
const LOCALES_DIR = 'locales';
const cache = new Map();

export function isSupportedLanguage(code) {
  return SUPPORTED.has(String(code ?? ''));
}

export function normalizeLanguage(code) {
  const value = String(code ?? '').trim();
  return SUPPORTED.has(value) ? value : 'en';
}

// Parse an HTTP Accept-Language header (e.g. "gu-IN,gu;q=0.9,en;q=0.8") into
// one of the five supported codes, defaulting to English.
export function detectBrowserLanguage(header) {
  const raw = String(header ?? '').trim();
  if (!raw) return 'en';

  const parsed = raw
    .split(',')
    .map((part, index) => {
      const [tagPart, ...params] = part.trim().split(';');
      const tag = (tagPart ?? '').trim().toLowerCase();
      let q = 1;
      for (const param of params) {
        const match = /^q\s*=\s*([0-9.]+)$/i.exec(param.trim());
        if (match) q = Number.parseFloat(match[1]);
      }
      return { tag, q: Number.isFinite(q) ? q : 0, index };
    })
    .filter((entry) => entry.tag && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index);

  for (const { tag } of parsed) {
    if (tag === 'gu-latn' || tag.startsWith('gu-latn-')) return 'gu-Latn';
    if (tag === 'gu' || tag.startsWith('gu-')) return 'gu';
    if (tag === 'hi-latn' || tag.startsWith('hi-latn-')) return 'hi-Latn';
    if (tag === 'hi' || tag.startsWith('hi-')) return 'hi';
    if (tag === 'en' || tag.startsWith('en-')) return 'en';
  }
  return 'en';
}

function load(lang) {
  const code = normalizeLanguage(lang);
  const file = join(LOCALES_DIR, `${code}.json`);
  if (!existsSync(file)) return {};

  const mtime = statSync(file).mtimeMs;
  const entry = cache.get(code);
  if (!entry || entry.mtime !== mtime) {
    const strings = JSON.parse(readFileSync(file, 'utf8'));
    cache.set(code, { mtime, strings });
    return strings;
  }
  return entry.strings;
}

export function t(key, lang = 'en') {
  const code = normalizeLanguage(lang);
  if (code !== 'en') {
    const localised = load(code)[key];
    if (localised !== undefined) return localised;
  }
  return load('en')[key] ?? key;
}

export function translator(lang = 'en') {
  const code = normalizeLanguage(lang);
  return (key) => t(key, code);
}
