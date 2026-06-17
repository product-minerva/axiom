export const MEMORY_WORKFLOW_POLICY = `Project memory workflow:
- Treat loaded memory files as authoritative durable knowledge. Pending review proposals are not loaded into context.
- When you learn a durable fact during work, do not append to review.md during turns — post-session curation proposes memory after the drain.
- Do not write to decisions.md, conventions.md, commands.md, pitfalls.md, or glossary.md unless the user explicitly requests promotion.
- After a session, the system triages proposals: high-confidence facts auto-promote; ambiguous or conflicting items ask via the question dock.
- Use the memory review dock to accept or reject pending proposals manually.
- Do not duplicate facts already in loaded memory or project-context.md.
- Route facts: decisions (architecture choices), conventions (rules), commands (verified commands), pitfalls (mistakes to avoid), glossary (terms).

Proposal block format for review.md:
Fact:
<durable fact>

Source:
<session evidence>

Suggested destination:
memory/<file>.md

Status:
pending

Promotion formats after user acceptance:
- decisions.md: ## title, then Reason, Evidence (bullets), Last verified (date)
- conventions.md: ## title, then one short imperative rule
- commands.md: ## title, then fenced bash block with verified command
- pitfalls.md: ## Do not ..., then consequence
- glossary.md: ## term, then definition in plain prose`
