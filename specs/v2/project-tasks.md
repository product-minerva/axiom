# Project Tasks

`.agent/tasks/` tracks what the agent is working on across sessions. It complements the repo facts in `.agent/project-context.md` and durable knowledge in `.agent/memory/`.

## File contract

| File | Purpose |
|------|---------|
| `tasks/active.md` | Current goal, status, completed steps, blocker, and next step (resume surface) |
| `tasks/backlog.md` | Discovered but not-started work |
| `tasks/completed/` | Archived summaries when a goal finishes |

Scaffolding writes skeleton files when missing or empty. Existing non-empty files are never overwritten by scaffolding.

### `tasks/active.md` sections

- `## Goal`
- `## Status`
- `## Completed`
- `## Current blocker`
- `## Next step`

### `tasks/completed/{YYYY-MM-DD}-{task_id}-{slug}.md` sections

- `## Goal` (original)
- `## Summary`
- `## Changed files`
- `## Tests run`
- `## Unresolved risks`
- `## Evidence`
- `## Memory updates`

## Runtime loading

`core/project-tasks` reads non-scaffold `tasks/active.md` and `tasks/backlog.md` at each safe provider-turn boundary. Completed archives are not loaded into the baseline. Read failures on an existing file use stale-while-revalidate semantics.

## Permission model

Primary agents may:

- **Allow** `edit` on `.agent/tasks/active.md` and `.agent/tasks/backlog.md`
- **Ask** before `edit` on `.agent/tasks/completed/*`

Hidden `project-tasks` curator agents write via direct filesystem access, not edit tools.

## In-session updates

During work, keep `tasks/active.md` current when the goal, status, blocker, or next step changes. Add deferred discoveries to `tasks/backlog.md`. Do not edit `tasks/completed/*` during turns.

## Post-drain curation

After memory reconcile on a root session drain, `ProjectTasksCurator.maybeUpdate` reconciles task state:

1. Publish `session.next.maintenance.started` with label `Updating project tasks`
2. Ask the `project-tasks` agent for `ACTIVE`, `BACKLOG`, and optional `ARCHIVE` blocks
3. Write validated updates to `active.md` and `backlog.md`
4. When the goal is finished, write an archive under `tasks/completed/` and reset `active.md`
5. Publish `session.next.maintenance.completed`

The curator reads current task files, project context, memory corpus, review pending count, session history, and `AGENTS.md`.

Curation runs after memory reconcile so archive `## Memory updates` reflects promoted facts.

## Separation from other project brain layers

| Layer | Tracks |
|-------|--------|
| `project-context.md` | Stable repo facts and current important context |
| `memory/*` | Durable cross-session knowledge |
| `tasks/active.md` | What we are doing now (resume surface) |
| `tasks/backlog.md` | Deferred work not yet started |

## Non-goals (v1)

- `sessions/current.md` and `sessions/checkpoints/` automation
- UI dock for task review
- Automatic goal creation on first prompt admission
