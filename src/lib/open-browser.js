import { spawn } from 'node:child_process';

export function openTillBrowser(port, spawnFn = spawn, log = console.error) {
  const child = spawnFn('cmd', ['/c', 'start', '', `http://127.0.0.1:${port}`], {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', (error) => log(`Could not open the browser on the till page: ${error.message}`));
  child.unref();
}

// The bind either took the port or found the till already there. In both
// cases the cashier asked to see the page, so open it before we exit.
export function afterTillBind(server, port, { openBrowser, open = openTillBrowser, log = console.log }) {
  if (openBrowser) open(port);
  if (server === null) {
    log(`Spaza POS is already running on http://127.0.0.1:${port}`);
    return true;
  }
  log(`Spaza POS listening on http://127.0.0.1:${port}`);
  return false;
}
