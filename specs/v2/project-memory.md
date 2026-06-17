# Project Memory

`.agent/memory/` is the durable knowledge layer for a repository. It survives across sessions and complements the short front page in `.agent/project-context.md`.

## File contract

| File | Purpose |
|------|---------|
| `memory/decisions.md` | Architecture and product decisions with evidence |
| `memory/conventions.md` | Project rules agents should follow |
| `memory/commands.md` | Known-good commands verified in this repo |
| `memory/pitfalls.md` | Mistakes agents should not repeat |
| `memory/glossary.md` | Project-specific names and definitions |
| `memory/review.md` | Memory inbox — captured updates pending promotion |

Scaffolding writes skeleton files (title, purpose line, empty review inbox) when files are missing or empty. Skeleton content is not loaded into agent context. Examples and format contracts live in this spec and in the memory workflow policy, not on disk.

## Two-phase curation

Memory curation is a two-phase structured pipeline:

1. **Capture** — after a session drain, the memory curator extracts durable `Update` blocks into `review.md` under `## Captured updates`.
2. **Promotion** — reconcile reads pending updates plus full memory file content and `project-context.md`, emits a structured per-file section plan, and applies merges deterministically in code.

One captured update may promote into multiple memory files (for example a convention plus a verified command).

### Capture block format

```text
Update:
Summary: <what was learned>
Evidence: <brief session evidence>
Hints: <optional comma-separated memory file paths>
```

An empty capture list means nothing durable was learned. `NO_UPDATE` is not used.

### Promotion plan format

```text
Plan:

UpdateRef: mem_...

File: memory/conventions.md
Operation: replace|append
Heading: Section title
Content:
## Section title
Full section markdown for this file.
```

Code validates headings, file paths, and fenced blocks, then applies `mergeSection` / `replaceSection` per file.

## Runtime loading

`core/project-memory` reads non-empty memory files at each safe provider-turn boundary. Template-only scaffold content is omitted from the baseline. The baseline includes a memory workflow policy and labels each loaded file.

Read failures on an existing file use stale-while-revalidate semantics, matching project context.

## Permission model

Primary agents may:

- **Allow** `edit` on `.agent/memory/review.md`
- **Ask** before `edit` on `decisions.md`, `conventions.md`, `commands.md`, `pitfalls.md`, and `glossary.md`

Hidden `project-memory` curator agents write via direct filesystem access, not edit tools.

## In-session updates

During work, durable facts are proposed after the session drain by the memory curator. Do not append to `review.md` during turns unless the user explicitly says to remember something now.

### Routing

| Kind of fact | Destination |
|--------------|-------------|
| Architecture/product choice with rationale | `decisions.md` |
| Repo rule or workflow norm | `conventions.md` |
| Verified command | `commands.md` |
| Mistake to avoid | `pitfalls.md` |
| Project-specific term | `glossary.md` |

### Promotion semantics

- `decisions.md`, `conventions.md`, `commands.md`, `glossary.md`: replace superseded `##` entries; append new topics
- `pitfalls.md`: append new pitfalls; replace only when correcting an entry
- `review.md`: append captured updates; remove resolved blocks after promotion

## Post-drain capture

After a root session drain settles, `MemoryCurator.maybeUpdate` appends durable updates to `review.md`:

1. Publish `session.next.maintenance.started` with label `Updating project memory`
2. Ask the `project-memory` agent for `Update` blocks (or nothing when no durable facts exist)
3. Append validated updates under `## Captured updates` in `review.md`
4. Publish `session.next.maintenance.completed`

The curator reads all memory files, `project-context.md`, pending review content, session history, and `AGENTS.md`. It never writes final memory files or `project-context.md`.

## Post-drain promotion

After capture, `MemoryReconcile.reconcilePending` promotes pending captured updates:

1. Publish `session.next.maintenance.started` with phase `project-memory-reconcile`
2. Promotion LLM reads captured updates, legacy proposals (if any), all memory files, and `project-context.md`
3. LLM outputs a structured `Plan` with per-file section operations (`append` or `replace`)
4. Code applies section merges deterministically; one update may touch multiple files
5. `compactReview` removes resolved update blocks; reset `review.md` to skeleton when empty
6. Emit `memory.review.updated` with pending count
7. Publish `session.next.maintenance.completed`

Legacy `## Proposed memory` Fact blocks still reconcile through the older triage/question path when no captured updates are pending.

Session stays busy until reconcile completes. Pending review items are not loaded into `core/project-memory` baseline.

## Review inbox

`review.md` is not final memory. Captured updates are promoted automatically after each session. Legacy proposals can still be accepted via the memory review dock (App/TUI), question replies during reconcile, or the memory review API.

Captured update blocks receive a stable `Id:` (`mem_…`) when appended. Legacy proposal blocks include the same id format for API and dock targeting.
