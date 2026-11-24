import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { Refusal } from './refusal.js';
import { t } from './strings.js';

// dotenv reads a single- or backtick-quoted value exactly as written, but no
// quoting holds a newline, a value containing its own quote mark, or one that
// ends in a backslash.
function quoted(value) {
  if (!value.includes('\n') && !value.includes('\r') && !value.endsWith('\\')) {
    for (const mark of ["'", '`']) {
      if (!value.includes(mark)) return `${mark}${value}${mark}`;
    }
  }
  throw new Refusal('BAD_VALUE', t('envFile.badValue'));
}

// Every other line of .env is kept as it was. Written beside it and renamed
// over it, so a power cut mid-write leaves the old file, not half of one.
export function setEnvValue(path, key, value) {
  const line = `${key}=${quoted(value)}`;
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : [];
  const at = lines.findIndex((existing) => existing.startsWith(`${key}=`));
  if (at === -1) {
    if (lines.at(-1) === '') lines.pop();
    lines.push(line, '');
  } else {
    lines[at] = lines[at].endsWith('\r') ? `${line}\r` : line;
  }
  writeFileSync(`${path}.part`, lines.join('\n'), { mode: 0o600 });
  renameSync(`${path}.part`, path);
}
