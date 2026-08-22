import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function autostartFiles({ startCmd, startupDir }) {
  return {
    wrapperPath: join(startupDir, 'Spaza POS.cmd'),
    wrapper: `@echo off\r\ncall "${startCmd}"\r\n`,
  };
}

if (import.meta.main) {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const startupDir = join(
    process.env.APPDATA,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup'
  );
  const { wrapperPath, wrapper } = autostartFiles({
    startCmd: join(repoRoot, 'scripts', 'start-till.cmd'),
    startupDir,
  });

  mkdirSync(dirname(wrapperPath), { recursive: true });
  writeFileSync(wrapperPath, wrapper);
  console.log(`This PC will start the till when you sign in to Windows.\nWrote ${wrapperPath}`);
}
