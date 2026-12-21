#!/usr/bin/env node

// PreToolUse guard for Claude Code's Bash tool (wired up in .claude/settings.json).
//
// Claude may push its own feature branches, open pull requests into develop and merge
// them there. Nothing it runs may land on main: main is production (Railway deploys it,
// see docs/railway-projects.md), and it moves only by a release PR a developer merges.
//
// Exit 2 blocks the call and hands stderr back to Claude; exit 0 lets it through.
// It fails closed: a merge whose target cannot be confirmed as develop is refused.
//
// Layers, outermost first: GitHub branch protection on main (the only server-side one),
// this guard, scripts/githooks/pre-push (refuses an agent push to develop or main), and
// the git-workflow skill's rules. The guard parses a command line, it does not run a
// shell, so a push hidden inside `bash -c` or `eval` is refused rather than inspected.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const PRODUCTION = "main";
const INTEGRATION = "develop";

function main() {
  const input = readInput();
  if (input.tool_name !== "Bash") process.exit(0);

  const command = String(input.tool_input?.command ?? "");
  const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const problems = check(command, cwd);

  if (problems.length > 0) {
    process.stderr.write(
      [
        "Blocked by .claude/hooks/guard-prod.mjs (production is off limits for Claude):",
        ...problems.map((p) => `  - ${p}`),
        "",
        `Claude pushes feature branches and merges PRs into ${INTEGRATION} only.`,
        `Anything that reaches ${PRODUCTION} is the developer's to run.`,
      ].join("\n") + "\n",
    );
    process.exit(2);
  }
  process.exit(0);
}

function readInput() {
  try {
    return JSON.parse(readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

function check(fullCommand, dir) {
  const raw = stripHeredocs(fullCommand);
  const problems = [];

  for (const words of segments(raw).map(stripPrefix)) {
    if (words.length === 0) continue;
    const head = basename(words[0]);
    if (head === "git") problems.push(...checkGit(words.slice(1), dir).problems);
    else if (head === "gh") problems.push(...checkGh(words.slice(1), dir).problems);
    problems.push(...checkHidden(head, words));
  }
  return [...new Set(problems)];
}

// Programs that run a string argument as code.
const WRAPPERS = new Set([
  "bash",
  "sh",
  "zsh",
  "eval",
  "xargs",
  "python",
  "python3",
  "node",
  "perl",
  "ruby",
  "ssh",
]);
const HIDDEN_PUSH = /\bgit\b.*\bpush\b/s;
const HIDDEN_GH = /\bgh\s+(pr\s+(merge|create|edit)|api)\b/;

// A push or merge the parser cannot see as its own command is one it cannot judge: one
// handed to a wrapper program, or inside a quoted $(...) or backtick substitution. Judged
// per command, so a grep pattern or commit message that only mentions them passes.
function checkHidden(head, words) {
  const suspects = WRAPPERS.has(head)
    ? [words.slice(1).join(" ")]
    : words.filter((w) => /\$\(|`/.test(w));
  const problems = [];
  for (const text of suspects) {
    if (HIDDEN_PUSH.test(text))
      problems.push(
        "`git push` inside a wrapper (bash -c, eval, $(...)): run it as a plain command.",
      );
    if (HIDDEN_GH.test(text))
      problems.push(
        "`gh` write inside a wrapper (bash -c, eval, $(...)): run it as a plain command.",
      );
  }
  return problems;
}

// A heredoc body is data (a commit message, a file being written) unless a shell reads it,
// so it is dropped before parsing; one fed to bash/sh/zsh/eval is kept and checked.
function stripHeredocs(cmd) {
  const lines = cmd.split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i++];
    out.push(line);
    const markers = [...line.matchAll(/(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g)].map(
      (m) => m[2],
    );
    if (markers.length === 0) continue;
    // The shell must be a command word: `cases.sh <<EOF` (cat into a file) is data.
    const shellReadsIt = /(^|[\s;&|(])(bash|sh|zsh|eval)(?=\s|$)[^\n]*<</.test(line);
    for (const marker of markers) {
      while (i < lines.length && lines[i].replace(/^\t+/, "") !== marker) {
        if (shellReadsIt) out.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        if (shellReadsIt) out.push(lines[i]);
        i++;
      }
    }
  }
  return out.join("\n");
}

// --- git ---------------------------------------------------------------------------

function checkGit(args, dir) {
  const problems = [];
  let i = 0;
  let workDir = dir;
  while (i < args.length && args[i].startsWith("-")) {
    const opt = args[i];
    if (opt === "-C") {
      workDir = resolveDir(workDir, args[i + 1]);
      i += 2;
    } else if (opt === "-c") {
      if (/^core\.hookspath=/i.test(args[i + 1] ?? ""))
        problems.push("Overriding core.hooksPath skips the pre-push guard.");
      i += 2;
    } else if (["--git-dir", "--work-tree", "--namespace", "--config-env"].includes(opt)) {
      i += 2;
    } else {
      i += 1;
    }
  }
  const sub = args[i];
  const rest = args.slice(i + 1);

  if (sub === "config" && rest.some((a) => /^core\.hookspath$/i.test(a)) && writesConfig(rest)) {
    problems.push("Changing core.hooksPath disables the pre-push guard.");
  }
  if (sub !== "push") return { problems, push: false };

  const positional = [];
  for (let j = 0; j < rest.length; j++) {
    const a = rest[j];
    if (a === "--repo") {
      positional.unshift(rest[++j] ?? "");
      continue;
    }
    if (["-o", "--push-option", "--receive-pack", "--exec"].includes(a)) {
      j++;
      continue;
    }
    if (a.startsWith("--")) {
      const name = a.split("=")[0];
      if (["--force", "--force-with-lease", "--force-if-includes"].includes(name))
        problems.push(`\`git push ${name}\` rewrites remote history.`);
      if (["--mirror", "--all", "--branches", "--tags", "--prune", "--delete"].includes(name))
        problems.push(`\`git push ${name}\` touches more than one named feature branch.`);
      if (name === "--no-verify") problems.push("`git push --no-verify` skips the pre-push guard.");
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      if (a.includes("f")) problems.push("`git push -f` rewrites remote history.");
      if (a.includes("d")) problems.push("`git push -d` deletes a remote branch.");
      continue;
    }
    positional.push(a);
  }

  const refspecs = positional.slice(1);
  if (refspecs.length === 0) {
    problems.push(
      "Name the branch: `git push -u origin <feature-branch>` (a bare push resolves its target from config).",
    );
    return { problems, push: true };
  }

  for (const spec of refspecs) {
    if (spec.startsWith("+")) {
      problems.push(`\`${spec}\` is a force push.`);
      continue;
    }
    if (spec.startsWith(":")) {
      problems.push(`\`${spec}\` deletes a remote branch.`);
      continue;
    }
    const [src, dstRaw] = spec.includes(":") ? spec.split(/:(.*)/s) : [spec, spec];
    let dst = dstRaw || src;
    if (dst === "HEAD" || dst === "@") dst = currentBranch(workDir) ?? dst;
    dst = dst.replace(/^refs\/heads\//, "");
    if (dst === PRODUCTION)
      problems.push(`\`git push … ${spec}\` writes to ${PRODUCTION} (production).`);
    else if (dst === INTEGRATION)
      problems.push(
        `\`git push … ${spec}\` writes to ${INTEGRATION} directly; it changes only through a merged PR.`,
      );
    else if (dst === "HEAD" || dst === "@")
      problems.push("Could not tell which branch HEAD is; push it by name.");
  }
  return { problems, push: true };
}

// `git config` writes when it is given a value after the key, an editing flag, or the
// set/unset subcommand; a bare key, --get or `get` only reads.
function writesConfig(args) {
  if (
    args.some((a) =>
      /^--(unset|unset-all|add|replace-all|edit|rename-section|remove-section)$/.test(a),
    )
  )
    return true;
  const positional = args.filter((a) => !a.startsWith("-"));
  if (positional[0] === "get" || args.includes("--get") || args.includes("--get-all")) return false;
  if (positional[0] === "set" || positional[0] === "unset") return true;
  return positional.length > 1;
}

function currentBranch(dir) {
  try {
    return run("git", ["branch", "--show-current"], dir) || null;
  } catch {
    return null;
  }
}

// --- gh ----------------------------------------------------------------------------

const GH_VALUE_FLAGS = new Set([
  "-R",
  "--repo",
  "-t",
  "--title",
  "--subject",
  "-b",
  "--body",
  "-F",
  "--body-file",
  "-A",
  "--author-email",
  "--match-head-commit",
  "-H",
  "--head",
  "-a",
  "--assignee",
  "-l",
  "--label",
  "-m",
  "--milestone",
  "-p",
  "--project",
  "-r",
  "--reviewer",
  "-T",
  "--template",
  "--add-label",
  "--remove-label",
  "--add-reviewer",
  "--remove-reviewer",
  "--add-assignee",
  "--remove-assignee",
  "--add-project",
  "--remove-project",
]);

function checkGh(args, dir) {
  const problems = [];
  const repo = flagValue(args, ["-R", "--repo"]);
  const [group, action] = args.filter((a) => !a.startsWith("-")).slice(0, 2);
  const repoArgs = repo ? ["--repo", repo] : [];

  if (group === "api") {
    const method = (flagValue(args, ["-X", "--method"]) ?? "").toUpperCase();
    const hasBody = args.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a));
    if ((method && method !== "GET") || (!method && hasBody)) {
      problems.push("`gh api` writes are not covered by this guard; ask the developer to run it.");
    }
    return { problems, gh: true };
  }
  if (group !== "pr") return { problems, gh: false };

  if (action === "create") {
    const base = flagValue(args, ["-B", "--base"]);
    if (base !== INTEGRATION) {
      problems.push(
        `\`gh pr create\` needs \`--base ${INTEGRATION}\` (the repo default is ${PRODUCTION}).`,
      );
    }
  } else if (action === "edit") {
    const base = flagValue(args, ["-B", "--base"]);
    if (base !== undefined && base !== INTEGRATION)
      problems.push(`Retargeting a PR to \`${base}\` is the developer's call.`);
  } else if (action === "merge") {
    if (args.includes("--admin"))
      problems.push("`gh pr merge --admin` bypasses branch protection.");
    const target = prTarget(args);
    let base;
    try {
      base = run(
        "gh",
        [
          "pr",
          "view",
          ...(target ? [target] : []),
          ...repoArgs,
          "--json",
          "baseRefName",
          "--jq",
          ".baseRefName",
        ],
        dir,
      );
    } catch (error) {
      problems.push(
        `Could not confirm the PR's base branch (${firstLine(error)}); not merging blind.`,
      );
    }
    if (base !== undefined && base !== INTEGRATION) {
      problems.push(`That PR targets \`${base}\`; Claude merges only into ${INTEGRATION}.`);
    }
  }
  return { problems, gh: true };
}

function prTarget(args) {
  let seen = 0;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("-")) {
      if (GH_VALUE_FLAGS.has(a)) i++;
      continue;
    }
    seen++;
    if (seen === 3) return a; // pr, merge, <target>
  }
  return undefined;
}

function flagValue(args, names) {
  for (let i = 0; i < args.length; i++) {
    for (const name of names) {
      if (args[i] === name) return args[i + 1] ?? "";
      if (name.startsWith("--") && args[i].startsWith(`${name}=`))
        return args[i].slice(name.length + 1);
    }
  }
  return undefined;
}

// --- shell words -------------------------------------------------------------------

// Splits a command line into simple commands (on ; & | newlines and parentheses) and
// each into words, honouring quotes and backslashes. Not a shell: no expansion.
function segments(cmd) {
  const out = [];
  let words = [];
  let word = "";
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) out.push(words);
    words = [];
  };

  for (let i = 0; i < cmd.length;) {
    const c = cmd[i];
    if (c === "'") {
      const close = cmd.indexOf("'", i + 1);
      const end = close < 0 ? cmd.length : close;
      word += cmd.slice(i + 1, end);
      inWord = true;
      i = end + 1;
    } else if (c === '"') {
      inWord = true;
      i++;
      while (i < cmd.length && cmd[i] !== '"') {
        if (cmd[i] === "\\" && i + 1 < cmd.length) {
          word += cmd[i + 1];
          i += 2;
        } else {
          word += cmd[i++];
        }
      }
      i++;
    } else if (c === "\\" && i + 1 < cmd.length) {
      if (cmd[i + 1] !== "\n") {
        word += cmd[i + 1];
        inWord = true;
      }
      i += 2;
    } else if (";&|\n()".includes(c)) {
      endSegment();
      i++;
    } else if (/\s/.test(c)) {
      endWord();
      i++;
    } else {
      word += c;
      inWord = true;
      i++;
    }
  }
  endSegment();
  return out;
}

// Drops leading VAR=value assignments and transparent wrappers (env, command, time…).
function stripPrefix(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) i++;
    else if (["env", "command", "builtin", "exec", "time", "nohup", "nice", "sudo"].includes(w))
      i++;
    else if (w.startsWith("-") && i > 0)
      i++; // options of those wrappers
    else break;
  }
  return words.slice(i);
}

function resolveDir(base, next) {
  if (!next) return base;
  return next.startsWith("/") ? next : `${base}/${next}`;
}

function run(cmd, args, dir) {
  return execFileSync(cmd, args, {
    cwd: dir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 20_000,
  }).trim();
}

function firstLine(error) {
  return (
    String(error?.stderr || error?.message || error)
      .split("\n")
      .find(Boolean) ?? "unknown error"
  );
}

main();
