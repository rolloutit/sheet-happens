#!/usr/bin/env bash
# Tells CI whether a pull request touches anything besides `docs/` and `website/`: neither is part
# of the app, so the unit, Storybook and e2e jobs have nothing to find in them.
#
# Prints `code=true` or `code=false`, and hands the same line to later jobs through GITHUB_OUTPUT.
# Runs on the merge commit GitHub checks out for a pull request, whose first parent is the base
# branch, so it needs `fetch-depth: 2`.
set -euo pipefail

# On a push there is no such guarantee about the first parent, so everything runs.
code=true
if [[ "${GITHUB_EVENT_NAME:-}" == "pull_request" ]]; then
  # `--no-renames` lists both sides of a move, so a file moved out of `src/` still counts as code.
  files="$(git diff --name-only --no-renames HEAD^1 HEAD)"
  if [[ -n "$files" ]] && ! grep -qvE '^(docs|website)/' <<<"$files"; then
    code=false
  fi
fi

echo "code=$code" | tee -a "${GITHUB_OUTPUT:-/dev/null}"
