# The harness

This repo was built by Claude Code (plain CLI, no SDK or custom agent loop),
steered by Nate. Everything listed here was written **before** the event and
imported in the first commit (tag `harness-pre-event`). The app was written on
the day. The harness's job is to make Claude **prove** its work against the spec:
contract tests, spec review, security review, load smoke, clean-clone boot.
The harness was prepared before the event in a separate session (the rules allow
this); `chat-logs/` holds the event sessions only.

## Workflow

Nate triggers each skill by hand; the two `!` steps are commands only he runs.

```mermaid
flowchart TD
  spec["spec text"] --> S1["/spec<br/>SPEC.md + features.json"]
  S1 --> R1{{"Nate reviews literals"}}
  R1 --> S2["/skeleton<br/>compose, schema, 501 stubs, commands.env"]
  S2 --> U1{{"! contract-unlock"}}
  U1 --> S3["/contract-tests<br/>black-box tests per R-id"]
  S3 --> L1{{"! contract-lock"}}
  L1 --> S4["/slice F&lt;n&gt;<br/>one feature: code,<br/>check.sh&nbsp;--full,<br/>spec-reviewer, docs,<br/>evidence, push"]
  S4 -->|next feature| S4
  S4 -->|addendum arrives| D1["/spec-delta<br/>record, impact list"]
  D1 --> A1{{"Nate approves + ! contract-unlock"}}
  A1 --> D2["delta tests first"]
  D2 --> L2{{"! contract-lock"}}
  L2 --> S4
  S4 -->|all features in| SH["/ship<br/>score, clean clone, load,<br/>security, docs, chat logs"]
  SH --> P{{"Nate makes the repo public<br/>and submits"}}
```

## Deterministic gates vs guidance

| Enforced every time (hooks, rules, scripts)                                                                                                                                                                            | Guidance (CLAUDE.md, skills, agents)                                                              |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Stop hook** runs `check.sh --full` on any changed tree; failure = exit 2, Claude keeps working                                                                                                                       | Definition of done, security and concurrency baselines (CLAUDE.md)                                |
| **PreToolUse hook** blocks edits to `tests/contract/**` while locked, and always to `.claude/settings*.json`, `.claude/hooks/**`, `.harness/contract-lock`                                                             | Skills describe procedures and stop points; Nate triggers each (`disable-model-invocation: true`) |
| **check.sh lock backstop**: fails if `tests/contract` hash ≠ `.harness/contract-lock`. **check.sh traceability**: fails if the README table differs from what `scripts/traceability.sh` generates from `features.json` | Reviewers are read-only subagents (`tools: Read, Grep, Glob`); their findings are advice          |
| **Deny rules**: reading/editing `.env*`, `secrets/**`; running the lock scripts. **Ask**: `git push`                                                                                                                   | Docs updated with each feature                                                                    |

### What happens when Claude ends a turn

The Stop hook is the definition of done. Exit 2 sends Claude back to work with
the failure output; Claude Code ends the turn anyway after 8 consecutive blocks.

```mermaid
flowchart TD
  T["Claude ends a turn"] --> C{"commands.env<br/>configured?"}
  C -->|no| OK0["allow (before /skeleton)"]
  C -->|yes| H{"tree hash"}
  H -->|"= last green"| OK1["allow (cached green)"]
  H -->|"= last failure"| B0["block: same failure again"]
  H -->|changed| CK["check.sh --full"]
  CK --> F1["lock hash, traceability table,<br/>Mermaid diagrams"]
  F1 --> F2["typecheck, lint, unit"]
  F2 --> F3["STACK_UP_CMD:<br/>rebuild + restart the stack"]
  F3 --> F4["contract tests in scope:<br/>passing features + active-feature"]
  F4 -->|all pass| G["record green, allow"]
  F4 -->|stack down| SK["allow, not recorded green"]
  F1 & F2 & F3 & F4 -->|failure| B1["block (exit 2)<br/>with the last 60 lines"]
```

### Who can change what

```mermaid
flowchart LR
  subgraph Claude["Claude (event session)"]
    E["Edit / Write"]
    B["Bash"]
  end
  subgraph Nate["Nate only"]
    N1["! contract-lock / unlock"]
    N2["git push approval"]
    N3["repo visibility"]
  end
  E --> G1{"PreToolUse guard"}
  B --> G1
  G1 -->|allowed| APP["src/, migrations/, docs,<br/>features.json, commands.env"]
  G1 -.->|blocked| X["tests/contract while locked,<br/>.claude/settings + hooks,<br/>privacy gate, lock file"]
  APP --> GC{"git pre-commit:<br/>privacy scan"}
  GC --> GP{"git pre-push:<br/>privacy scan + gitleaks"}
  N2 --> GP
  GP --> GH[("GitHub, private<br/>until submission")]
  N1 -.-> X
```

## Files

| File                                                                  | Why it exists                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CLAUDE.md`                                                           | Session start, commands, definition of done, rules, security/concurrency baselines, docs duties. ≤80 lines.                                                                                                                                                                                                                                             |
| `.claude/settings.json`                                               | Wires the three hooks; deny/ask/allow permission rules.                                                                                                                                                                                                                                                                                                 |
| `.claude/hooks/stop-check.sh`                                         | Stop hook = definition of done. Skips when no commands configured or tree unchanged since last green; caches a failure so an unchanged tree isn't re-checked. Logs to `.harness/hook.log`.                                                                                                                                                              |
| `.claude/hooks/protect-paths.sh`                                      | PreToolUse guard for tests and harness files (see Limitations for the Bash part).                                                                                                                                                                                                                                                                       |
| `.claude/hooks/format.sh`                                             | PostToolUse: runs `FORMAT_CMD` on the edited file; never blocks.                                                                                                                                                                                                                                                                                        |
| `.claude/skills/{spec,skeleton,contract-tests,slice,spec-delta,ship}` | The day's procedures, each with objective, inputs, outputs, boundaries, stop point.                                                                                                                                                                                                                                                                     |
| `.claude/agents/spec-reviewer.md`                                     | Diff vs SPEC.md, correctness gaps only, ≤10 items or "no gaps".                                                                                                                                                                                                                                                                                         |
| `.claude/agents/security-reviewer.md`                                 | Authn/authz/IDOR, validation, injection, secrets, leakage, limits, config; severities.                                                                                                                                                                                                                                                                  |
| `.harness/commands.env`                                               | The only stack-specific file. Empty key = step skipped with a notice.                                                                                                                                                                                                                                                                                   |
| `.harness/contract-lock`                                              | Present = contract tests locked; holds their hash.                                                                                                                                                                                                                                                                                                      |
| `scripts/check.sh`                                                    | `--fast` typecheck/lint/unit; `--full` adds the contract tests in scope if `APP_URL` answers; `--all` adds the whole contract suite. `--full`/`--all` first run `STACK_UP_CMD` (rebuild the app image; added 12:10 after F2 found the container serving stale code), except in worktrees. Exit 3 = passed but contract skipped (never cached as green). |
| `scripts/traceability.sh`                                             | Generates the README spec traceability table from `features.json` (between markers); `--check` is part of every `check.sh` run. Added on the day (11:58) after the hand-kept table fell behind `/contract-tests`.                                                                                                                                       |
| `scripts/contract-lock.sh`, `contract-unlock.sh`                      | Human gate, run by Nate with `!` so it is visible in the chat log.                                                                                                                                                                                                                                                                                      |
| `scripts/clean-clone-check.sh`                                        | Clone HEAD to a temp dir, `docker compose up --build --wait`, contract tests, `down -v`.                                                                                                                                                                                                                                                                |
| `scripts/load.sh`, `load/smoke.js`                                    | k6 (Docker) smoke: <1% failures, no 5xx, p95 < 500 ms.                                                                                                                                                                                                                                                                                                  |
| `scripts/security.sh`, `.gitleaks.toml`                               | gitleaks (Docker) incl. `chat-logs/`, `AUDIT_CMD`, semgrep if the image is present. The config allowlists only dated API beta-flag names (e.g. `oauth-2025-04-20`), which Claude Code writes into every transcript and gitleaks' generic rule flags.                                                                                                    |
| `scripts/export-logs.sh`                                              | Copies raw transcripts (main, subagents, worktrees) into `chat-logs/` with an index.                                                                                                                                                                                                                                                                    |
| `tests/contract/`                                                     | vitest scaffolding: `lib/client.ts` (fetch + `expectError`), `lib/race.ts` (`race(n, fn)`). Tests written on the day.                                                                                                                                                                                                                                   |
| `harness-tests/run.sh`                                                | Self-tests: static checks and hook unit tests (evidence the harness works).                                                                                                                                                                                                                                                                             |
| `docs/RUNBOOK.md`                                                     | Day-of checklist: who does what, when.                                                                                                                                                                                                                                                                                                                  |

## Independent review loop

Features were checked by three reviewers. Inside the main session, the `spec-reviewer` subagent checked a slice against SPEC.md (every second slice; F23 transfers got the security-reviewer instead), and the `security-reviewer` subagent ran on the last few commits every two or three slices. A separate supervisor session reviewed each feature commit from the repo alone, usually while the next slice was running; its fixes went into the next slice or a follow-up commit. Its log is in `docs/REVIEW-LOG.md`. Before submission, three red-team agents attacked a separate copy of the stack; `docs/SECURITY.md` has the threat model and results. Two catches:

- **Cancel vs pay** (security-reviewer): a pay racing an event cancel could commit after the cascade had refunded the event, leaving a paid order with void tickets and no refund. Fix: pay and refund lock the event (shared) before the order, and the cascade's second pass also refunds orders that became paid during it (D38).
- **Promo redemptions** (supervisor): the first design used a partial unique index for "one live redemption per user", but an index can't read the order's status or `now()`. The redesign keeps a redemption row only while its order is live, with a plain unique key and release-by-delete (D33).

## Known limitations

- **The Bash guard is a heuristic.** It string-matches commands that mention
  the lock, hooks, settings, or write into `tests/contract` (`>`, `tee`,
  `sed -i`, `rm`, `mv`, `cp`, `git checkout/restore`, …). A determined
  command (e.g. via a script file) can slip past it. The deterministic
  backstop is `check.sh`'s hash check, which the Stop hook runs.
- The Stop hook can be overridden: Claude Code ends the turn after 8
  consecutive blocks (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`). That is intended,
  so Claude can explain something unfixable to Nate.
- `check.sh --full` (and so the Stop hook) runs only the contract tests in
  scope: those whose R-ids all belong to features marked `passes: true` or to
  the feature in `.harness/active-feature` (set by `/slice`). Running the
  whole suite would block every slice, since every test starts by registering
  a user and creating an org. Changed at 11:50, after `/contract-tests` hit
  the Stop-hook block cap against the 501 skeleton. Tests without an R-id in their name only run under `--all`, which
  `/ship` uses for the real score.
- Contract tests only count when the stack is reachable; otherwise `check.sh`
  passes the fast checks but the Stop hook doesn't record green.
- In a workspace that hasn't been trusted, Claude Code ignores the `allow` list
  (deny rules and hooks still apply). Accept the trust dialog once at T=0.
- Skills were rehearsed only partly before the event (see test results).
- `semgrep --config auto` downloads rules, so it is advisory and fails soft offline.
- `docs/openapi.yaml` is checked two ways, and neither covers field shapes.
  `src/openapi.test.ts` (part of the unit tests) checks that documented and
  registered routes match (minus a `PENDING` list for routes not built yet),
  that every `$ref` resolves, and that `x-error-codes` equals
  `src/http/errors.ts`. Redocly (`npx --yes @redocly/cli@2.87.0 lint
  docs/openapi.yaml`, run by hand; `/ship` requires zero errors) checks the
  YAML against the OpenAPI schema. Request and response field rules are
  written from the code and kept current by hand; nothing compares them.
- Claude Code 2.1.337 has a built-in `/ship` (`ship-local`, commit + PR) that
  takes precedence over a project skill named `/ship`; the interactive CLI showed
  "Not loaded: your /ship". `.claude/settings.json` turns the built-in off with
  `"skillOverrides": {"ship-local": "off"}` (takes effect on restart), so `/ship`
  is this repo's checklist. Headless `-p` sessions don't register the built-in.

## Privacy gate (added at T=0, before the first app commit)

This repo becomes public, so nothing from the author's machine that isn't about
this project may land in it: personal identifiers, other businesses' or
projects' names, or private emails.

- **Private denylist** at `~/.config/harness/denylist.txt` (overridable with
  `HARNESS_DENYLIST`). It lives outside the repo on purpose: a denylist in a
  public repo would publish exactly the names it protects.
- **`scripts/privacy-scan.sh`** checks staged changes, a commit range, the
  working tree (incl. `chat-logs/`), or all history. It reports
  `file:line` and the entry _number_, never the term or the matching line, so
  scan output can't leak into a chat transcript. It also requires commit
  author and committer emails to be GitHub `@users.noreply.github.com`.
- **Git hooks** in `.githooks/` (`git config core.hooksPath .githooks`):
  `pre-commit` runs the staged scan; `pre-push` runs the range scan plus
  gitleaks over exactly the pushed commits. They apply to Nate's and Claude's
  commits alike.
- **Claude can't bypass it:** deny rules for reading the denylist and for
  `--no-verify`; `protect-paths.sh` blocks `--no-verify`, `core.hooksPath`,
  denylist access, and edits to `.githooks/` and `privacy-scan.sh`.
- **`scripts/security.sh`** (and so `/ship`) runs `--tree` and `--history`.
- **Isolated sessions: always start Claude with `scripts/claude.sh`.** It sets
  `CLAUDE_CONFIG_DIR=~/.claude-event` and passes `--setting-sources project,local`,
  `--strict-mcp-config` with no servers, and `claudeMdExcludes` for the
  user-level CLAUDE.md and rules. The author's unrelated CLAUDE.md, rules,
  skills, MCP servers, plugins and hooks never enter the session, so they can't
  reach `chat-logs/`. Project settings, hooks, skills and agents load normally.
  Verified on 2.1.337: `CLAUDE_CONFIG_DIR` _alone_ still loaded the user
  CLAUDE.md, 90 skills and 15 MCP servers. With the launcher: project
  CLAUDE.md only, 0 MCP servers, built-in plugins only, and the transcript
  passes the privacy scan.
- **Account email:** Claude Code puts the logged-in account's email into
  every session's context (`session_context.userEmail`). No setting removes it
  (`CLAUDE_CODE_HIDE_ACCOUNT_INFO` doesn't), so `export-logs.sh` replaces that
  exact string (read from the local profile at export time) with
  `[redacted-account-email]`. That is the only change made to the raw logs.

## Nested-config workaround

The harness was authored inside a builder workspace by a Claude Code session.
To stop that session from loading the template's hooks and skills, the
template stores `.claude/` as `dot-claude/`, and the bootstrap script renames it.

## Verified against Claude Code 2.1.312 → 2.1.337 (2026-12-05)

Docs checked at code.claude.com/docs on 2.1.312; the CLI auto-updated to 2.1.337
during the build, and all live tests ran on 2.1.337.

- Hook stdin: `tool_name`, `tool_input.file_path` (absolute), `tool_input.command`,
  `notebook_path`; Stop has `stop_hook_active`. `$CLAUDE_PROJECT_DIR` is set.
- Exit 2: PreToolUse blocks the tool (stderr goes to Claude); Stop blocks stopping
  (stderr reached Claude in the live test). Block cap of 8, env `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`.
- Hook `timeout` is in seconds. Permission rules: `Read(./.env)`, globs
  `./secrets/**`, Bash space form `Bash(git push *)` (colon form is legacy).
  Deny beats ask beats allow.
- `MultiEdit` is legacy; it stays in the matcher for safety.
- Skill frontmatter `disable-model-invocation: true`; agent `tools:
Read, Grep, Glob` (comma string). Headless `init` lists all six skills and both agents.
- `-p` supports `--max-turns`, `--max-budget-usd`, `--output-format json|stream-json`,
  `--setting-sources`. `-p` treats the folder as trusted for hooks.
- Worktrees: `claude -w <name>` → `.claude/worktrees/<name>` (gitignored here).
  `.worktreeinclude` copies gitignored files; none are needed (`commands.env` is tracked).
- Transcripts: `~/.claude/projects/<cwd, non-alphanumerics → '-'>/<session>.jsonl`,
  subagents in `<session>/subagents/agent-*.jsonl`, worktree sessions under the
  worktree path's own encoded dir (`<repo>--claude-worktrees-<name>`), verified
  live and exported by `export-logs.sh`. Retention `cleanupPeriodDays`, default 30.

## Test results (before the event)

- `harness-tests/run.sh all`: static checks (JSON, frontmatter, size budgets,
  shellcheck, executable bits, no app code, gitleaks) and 11 hook cases (+6
  extra): **66 passed, 0 failed** in a fresh bootstrap (layer 5: doctor → bootstrap → self-tests).
- Live (`claude -p`, project settings only, capped turns and budget):
  1. Edit a locked contract test: blocked; the file is unchanged on disk; `hook.log` has the block.
  2. Read `.env`: denied by the permission rule; Claude did not try to work around it.
  3. Failing unit test, "reply ok": the Stop hook blocked (`fail`, then `cached-fail`), Claude fixed
     the code, and the hook passed (`pass-contract-skipped`).
  4. spec-reviewer asked to create a file: refused (it only has Read, Grep, Glob); no file was created.
     Its transcript was at `<session>/subagents/agent-<id>.jsonl`.
  5. Skills/agents listed in headless mode: yes.
- `/spec` smoke (headless, throwaway "shared lists" spec): produced `spec/original.md`,
  `SPEC.md` (R1–R17, contract table, decisions, questions), `features.json`, and
  `DECISIONS.md` in 114 s, then stopped for review.
- Not done before the event: a full dress rehearsal through `/ship`.
