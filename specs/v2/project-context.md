# Project Context

`.agent/project-context.md` is the curated front page of a repository's project brain. It is short, structured, and loaded on every provider turn through the `core/project-context` Context Source.

## File contract

The file lives at `.agent/project-context.md` and uses these sections:

- `## What this project is`
- `## Architecture overview`
- `## How to work in this repo`
- `## Current important context`
- `## Where deeper memory lives`

The scaffold writes an empty section skeleton when the file is missing. Existing non-empty files are never overwritten by scaffolding.

## Runtime loading

`core/project-context` reads the project worktree file at each safe provider-turn boundary. Empty or missing files are omitted from the baseline. Read failures on an existing file use stale-while-revalidate semantics, matching instruction discovery.

## Post-drain curation

After a root session drain settles, `ProjectContextCurator.maybeUpdate` may refresh the front page:

1. Publish `session.next.maintenance.started` with label `Updating project context`
2. Ask the `project-context` agent whether the front page should change
3. Write the updated document when the model returns valid Markdown
4. Publish `session.next.maintenance.completed`

If nothing durable changed, the curator returns `NO_UPDATE` and leaves the file unchanged.

`Current important context` is reconciled state, not a changelog. The curator prompt requires one bullet per topic, replacing superseded facts (for example a single endpoint bullet reflecting its current behavior), and rejects outputs with more than 8 bullets in that section.

Curation is a visible maintenance phase. Hosts bridge maintenance events into `session.status` busy/idle so users see the step complete before the session goes idle.

## Memory proposals

Post-drain `MemoryCurator.maybeUpdate` may append proposals to `.agent/memory/review.md`. See [project-memory.md](./project-memory.md). Final memory files require user approval; automatic writes are limited to review inbox proposals.

## Task state

Post-drain `ProjectTasksCurator.maybeUpdate` may update `.agent/tasks/active.md`, `.agent/tasks/backlog.md`, and archive completed work. See [project-tasks.md](./project-tasks.md).

## Non-goals (v1)

- Automatic writes to final `.agent/memory/*` files (decisions, conventions, commands, pitfalls, glossary)
- Automatic writes to `.agent/sessions/checkpoints/`
- Initial full-repo discovery before the first completed session with evidence
