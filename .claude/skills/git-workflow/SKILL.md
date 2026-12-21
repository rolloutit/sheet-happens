---
name: git-workflow
description: Git workflow for this repo — feature branches off develop, Conventional Commit messages, staging and reviewing a diff, integrating develop, pushing a feature branch, opening and merging PRs into develop, and local history repair. Never touches main.
when_to_use: Use when creating or switching branches, staging changes, writing a commit message, splitting or amending commits, rebasing on develop, resolving conflicts, pushing, opening or merging a pull request into develop, or recovering from a bad git state.
allowed-tools: Bash(git add:*) Bash(git branch:*) Bash(git commit:*) Bash(git fetch:*) Bash(git switch:*)
---

# Git workflow

Multi-developer repo: `main` is released code and deploys to production, `develop` is the
integration branch and deploys to the dev environment, all work happens on short-lived feature
branches merged into `develop` through GitHub pull requests.

## Hard rules

These are standing rules for the whole session, not one-time steps.

1. **Never touch `main`.** `main` is production. No push to it, no PR into it (`gh pr create`
   defaults to `main` here, so always pass `--base develop`), no merging, retargeting or approving a
   PR whose base is `main`, no release PRs. Hand those to the developer as commands to run.
2. **What you may write to `origin`**, and nothing else:
   - push your own feature branch: `git push -u origin <branch>` — always that exact form;
   - open a PR into develop: `gh pr create --base develop …`;
   - merge a PR whose base is `develop` (see "Merging into develop").

   Never push to `develop` directly, never force push, never delete a remote branch, never
   `--no-verify`, never `gh pr merge --admin`, never `git remote set-url`, no `gh api` writes.
   `.claude/hooks/guard-prod.mjs` and `scripts/githooks/pre-push` refuse these; a refusal is the
   answer, not an obstacle to route around.

3. **Commit, push and merge only when the developer asks.** Staging and committing locally is
   allowed; deciding on your own that work is "ready to commit" is not. "Commit and open a PR"
   covers the push; merging needs its own ask ("merge it", "merge into develop").
4. **Never commit on `develop` or `main`.** Check `git branch --show-current` first; if you are on
   either, create a feature branch before staging anything.
5. **Never rewrite history that exists on `origin`.** Amend, rebase, reset, and squash are for
   commits that are local only. Once you have pushed a branch, its commits are on `origin` too:
   fix forward with a new commit. Verify with `git log --oneline origin/<branch>..HEAD` (or
   `origin/develop..HEAD` before the first push) — only those commits are yours to rewrite.
6. **Never run a destructive command on unreviewed working-tree changes** — `git reset --hard`,
   `git checkout -- .`, `git clean -fd`, `git stash drop`. Show the developer what would be lost and
   get explicit confirmation first.
7. **Never stage secrets or noise**: `.env`, `.env*.local`, `src/server/db/generated/`,
   `playwright-report/`, `test-results/`, `storybook-static/`, `coverage/`, `*.log`. Stage explicit
   paths rather than `git add -A`, and read `git diff --cached` before committing.
8. **No merge commits from the local side.** Merging into `develop` happens in the GitHub PR.

## Branch model

| Branch            | Role                                                                |
| ----------------- | ------------------------------------------------------------------- |
| `main`            | Production. Only release PRs from `develop`, merged by a developer. |
| `develop`         | Integration, dev environment. Feature PRs merge here.               |
| `feature/<topic>` | Your work. Also `fix/`, `chore/`, `docs/`, `refactor/`.             |

Branch names are lowercase kebab-case after the prefix, scoped to one deliverable:
`feature/timesheet`, `fix/sidebar-collapse`, `docs/qa-report-exports`.

Start a branch from up-to-date `develop`:

```bash
git fetch origin                                  # read-only, allowed
git switch -c feature/<topic> --no-track origin/develop
```

`--no-track` is not optional. Branching off a remote-tracking ref otherwise makes `origin/develop`
the new branch's upstream, and a later push with no refspec resolves its destination from that
upstream — sending the feature commits straight to `develop`. The flag overrides it per command, so
it holds even in a clone where `pnpm setup:git` has not been run.

If the developer already has uncommitted work on the wrong branch, carry it over with
`git stash push -m "wip"` → `git switch -c …` → `git stash pop` rather than committing it in place.

## Commit messages

Conventional Commits, matching the existing history:

```
type(scope): imperative subject
```

- **Types**: `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `style`.
- **Scope** is the feature area, never a file path: `timesheets`, `reports`, `rates`, `projects`,
  `project-groups`, `time`, `auth`, `layout`, `shell`, `ui`, `i18n`, `settings`, `system`,
  `storage`, `deploy`, `deps`, `dev`, `qa` (with `docs`).
- Subject: imperative mood, lowercase after the colon, no trailing period, ≤ 72 characters.
- Body: this repo ships subject-only commits by default. Add a body only when the _why_ is not
  obvious from the diff; wrap at 72 columns. Keep any assistant attribution trailers your session
  requires last, after a blank line.

See `reference/commit-examples.md` for real examples from this repo's history, including how a
feature is split across commits.

**One logical change per commit.** The established pattern for a feature is a sequence:
service/domain layer → UI → i18n copy → `docs(qa):` manual test coverage. If a diff needs "and" to
describe it, split it with `git add <paths>` per commit.

## Standard flow

Copy this checklist and tick items off:

```
- [ ] 1. Inspect state: git status --short, git branch --show-current
- [ ] 2. On a feature branch off origin/develop, created with --no-track (create one if not)
- [ ] 3. Implement, then run the gates the change touches
- [ ] 4. Stage explicit paths, read git diff --cached
- [ ] 5. Commit with a Conventional Commit subject
- [ ] 6. Run /code-review on the branch diff, fix what it finds
- [ ] 7. If asked: push the branch and open the PR into develop
- [ ] 8. If asked to merge: checks green, then merge into develop (see below)
- [ ] 9. Report branch, commits, PR link and whether it was merged
```

Step 3 gates, matched to the change (full chain is `pnpm verify` — `pnpm ci` is a pnpm built-in that
runs a clean install, not the gates):

- any code: `pnpm typecheck` · `pnpm lint` · `pnpm format`
- logic under `src/`: `pnpm test`
- component or story changes: `pnpm test-storybook`, and `pnpm test:visual` if visuals moved
- route or flow changes: `pnpm e2e`

Step 7 — run exactly this (check "Pushing and upstreams" below first):

```bash
git push -u origin <branch>
gh pr create --base develop --title "<subject>" --body "<what changed, why, how to test>"
```

PR body: what changed, why, how to verify. Link the `docs/manual-qa-test-plan.md` scenarios for
user-visible changes. If the developer did not ask for the push, stop at step 6 and give them these
two commands instead.

## Merging into develop

Only when the developer asked for the merge, and only a PR whose base is `develop`:

```bash
gh pr view <PR> --json baseRefName,mergeable,reviewDecision,statusCheckRollup
gh pr checks <PR>                     # every check must pass; pending is not passing
gh pr merge <PR> --merge --subject "merge: #<PR>" --body "<short title>"
```

- Base must be `develop` — the guard checks it too and refuses anything else.
- Checks pending: say so and stop; do not merge on red or pending, and never with `--admin`.
- Conflicts: integrate `develop` into the branch (below), push, let CI run again.
- `merge: #<PR>` subject and short title body is the repo's merge-commit convention. Keep the remote
  branch unless the developer asks to delete it.
- After the merge: `git fetch origin` and report the merge commit on `origin/develop`; the dev
  environment redeploys from it.

Release PRs (`develop` → `main`, `merge: #<PR> - release`) are the developer's: you may draft the
title and body, but never create or merge them.

## Pushing and upstreams

A feature branch pushes to a remote branch of its own name, always. It reaches `develop` through a
pull request, never through a push:

```bash
git push -u origin <branch>        # the only push form for a feature branch
```

Never hand over a bare `git push`, and never a `HEAD:<other-branch>` refspec. When git refuses with
_"The upstream branch of your current branch does not match the name of your current branch"_, its
**first** suggestion — `git push origin HEAD:develop` — is the wrong one for this repo: it puts the
feature commits directly on `develop`. Clear the bad upstream instead, then push with `-u`:

```bash
git branch --unset-upstream
```

Check this before handing off. It must either fail with "no upstream configured" or print
`origin/<current branch>`:

```bash
git rev-parse --abbrev-ref --symbolic-full-name @{upstream}
```

If it prints `origin/develop` on a feature branch, unset it and say so in the handoff.

`scripts/githooks/pre-push` (installed by `pnpm setup:git`) refuses a push from a branch onto a
differently-named `develop` or `main`, and refuses a non-fast-forward push to either. From a Claude
Code shell (`CLAUDECODE` set) it refuses every push to `develop` or `main`. It is a backstop, not a
substitute for the check above — it only runs in clones where `pnpm setup:git` has been run, which
is why `.claude/hooks/guard-prod.mjs` checks the same pushes before they run.

## Integrating develop

Rebase while the branch is local-only; merge once it has been pushed and others may have it:

```bash
git fetch origin
git rebase origin/develop      # local-only branch
git merge origin/develop       # branch already on origin
```

On conflict: resolve, re-run the affected gates, `git add <paths>`, `git rebase --continue`. Bail out
with `git rebase --abort` (or `git merge --abort`) — never resolve by taking a whole side blindly on
`messages/*.json` or Prisma migrations, where both sides usually need to survive.

Prisma migrations conflict by directory name. Two branches that both added migrations need the newer
one regenerated after rebasing, not hand-edited.

## Repair and recovery

Undo a commit, amend, split, unstage, restore a file, find a lost commit: see
`reference/recovery.md`. Read it before running anything with `reset`, `restore`, or `reflog` —
confirm the destructive variants with the developer first.

## Inspecting history

```bash
git log --oneline -20                      # recent work
git log --oneline origin/develop..HEAD     # commits that are yours to rewrite
git log --first-parent --oneline develop   # integration history (merge: #N)
git log -p --follow -- <path>              # how one file evolved
git log --oneline -S"<symbol>"             # when a symbol appeared or vanished
git diff origin/develop...HEAD --stat      # full branch diff, ignoring develop's moves
```
