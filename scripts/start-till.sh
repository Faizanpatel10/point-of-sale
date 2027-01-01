#!/bin/sh
# Start the till on this PC and open it in the browser. A second start does
# nothing if the till is already listening.
cd "$(dirname "$0")/.." || exit 1

if curl -sf http://127.0.0.1:3000/health >/dev/null 2>&1; then
  xdg-open http://127.0.0.1:3000 >/dev/null 2>&1 || true
  exit 0
fi

mkdir -p "$HOME/.local/state"
node src/server.js >> "$HOME/.local/state/spaza-pos.log" 2>&1 &

i=0
while [ "$i" -lt 20 ]; do
  if curl -sf http://127.0.0.1:3000/health >/dev/null 2>&1; then
    xdg-open http://127.0.0.1:3000 >/dev/null 2>&1 || true
    exit 0
  fi
  i=$((i + 1))
  sleep 0.3
done

echo "The till did not start. See $HOME/.local/state/spaza-pos.log" >&2
exit 1
