# Runbook: event day (10:00–19:00)

Each step names who acts. `!` = Nate types it in Claude Code (runs in the
shell and shows up in the chat log as a human action).

| When | Who | Step |
|---|---|---|
| T−30 min | Nate | `scripts/doctor.sh` in the builder workspace (if built) or check: `docker info`, `claude --version`, `gh auth status`. |
| T=0 | Nate | `~/Developer/antler/hackathon-261205/scripts/new-event-repo.sh ~/Developer/antler/<repo>`. All self-tests must pass. |
| T=0 | Nate | `gh repo create <repo> --private --source . --push` (public only at the end, before emailing the link). Start every session with `scripts/claude.sh` (isolated profile, see HARNESS.md "Privacy gate"). |
| T+0–10 | Nate | Read the spec end to end; note ambiguities and literals. |
| T+10–25 | Claude via `/spec` | Paste the spec after `/spec`. Nate reviews SPEC.md: every literal, the decisions table. Corrects it. |
| T+25–40 | Claude via `/skeleton` | Stack + compose + schema + stubs + `commands.env`. Clean-clone check must pass. From now on the Stop hook gates every turn. |
| T+40–60 | Nate → Claude → Nate | `! scripts/contract-unlock.sh` → `/contract-tests` → review the tests → `! scripts/contract-lock.sh` → commit. |
| Slices | Claude via `/slice F<n>` | One feature per run, in features.json order. Nate reads each diff. |
| Parallel (optional) | Nate | At most 2–3 `claude -w <name>` worktrees, only for disjoint resources, after the skeleton. Merge one at a time, `scripts/check.sh --full` after each. |
| Every 2–3 slices | Nate | "Use the security-reviewer subagent on the last N commits." Fix HIGH/CRITICAL. |
| Core endpoints done | Nate | `scripts/load.sh` (if built) against the running stack. |
| Twist announced | Claude via `/spec-delta` | Phase A → Nate approves impact → `! scripts/contract-unlock.sh` → Phase B → `! scripts/contract-lock.sh` → Phase C. No worktrees. |
| Push regularly | Nate | `git push` after green slices (pushing is Nate's; Claude is set to ask). |
| T−45 min (18:15) | Nate | Feature freeze. `/ship`. Fix only what fails. |
| T−15 min (18:45) | Nate | `scripts/export-logs.sh` (again, to capture the /ship session), commit `chat-logs/`, `git push`, open the public repo in a logged-out browser: README renders, `docker-compose.yml` at root. |

## If something goes wrong
- **Stop hook keeps blocking on something unfixable:** Claude explains; after
  8 consecutive blocks Claude Code ends the turn anyway. Nate decides.
- **A contract test is wrong:** Nate checks SPEC.md, unlocks, has Claude fix
  only that test (with a `// fix:` comment), re-locks.
- **Stack not reachable:** `docker compose up -d --build --wait`; contract
  tests only count when they actually ran.
- **Hook misbehaves:** `tail .harness/hook.log`. Last resort for Nate only:
  `/hooks` to inspect; never let Claude edit `.claude/`.
