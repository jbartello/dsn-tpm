#!/usr/bin/env bash
# Auto-sync: keeps this Codespace's checkout up to date with origin/main so the
# running UI5 server (and its public link) always reflects the latest pushed
# changes, including a collaborator's. It ONLY fast-forwards, and ONLY when the
# working tree is clean, so it never overwrites or merges over local edits.
#
# The UI5 server serves files straight from disk, so once new files are pulled,
# a browser refresh of the public link shows them — no rebuild needed. (If a
# change adds npm dependencies or edits ui5.yaml, restart the "Start TPM UI5
# server" task once.)
set -u
REPO="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO" || exit 0

echo "[auto-sync] watching origin/main every 60s (clean-tree, fast-forward only)"
while true; do
  if [ -z "$(git status --porcelain)" ]; then
    if git fetch origin main --quiet 2>/dev/null; then
      if git merge --ff-only origin/main --quiet 2>/dev/null; then
        : # up to date or fast-forwarded; refresh the public link to see changes
      fi
    fi
  else
    echo "[auto-sync] local changes present in this Codespace — skipping this cycle"
  fi
  sleep 60
done
