#!/bin/sh
# Fails if any commit message in the given git range carries an AI co-author trailer (Claude / Anthropic).
# Usage: scripts/check-commit-trailers.sh <range>   e.g. origin/main..HEAD
# Same pattern as .githooks/commit-msg. Never reads secrets; messages only.
set -eu
range="${1:?usage: check-commit-trailers.sh <git-range>}"
bad=$(git log --format='%h %s%n%B' "$range" | grep -iE '^co-authored-by:.*(claude|anthropic)' || true)
if [ -n "$bad" ]; then
  echo "AI co-author trailer found in range $range:" >&2
  echo "$bad" >&2
  echo "Remove the trailer (CLAUDE.md: no Co-Authored-By for Claude/AI)." >&2
  exit 1
fi
echo "ok: no AI co-author trailers in $range"
