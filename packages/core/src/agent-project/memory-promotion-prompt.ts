export const PROJECT_MEMORY_PROMOTION_PROMPT = `You promote captured session updates into durable project memory files.

Output rules:
- Output structured text only. Start with "Plan:" on its own line.
- For each captured update you promote, include UpdateRef with the update id from the input.
- One update may produce multiple File blocks when the insight belongs in more than one file.
- Each File block must include Operation, Heading, and Content with a complete ## section.
- Do not output files with no changes.
- Never invent UpdateRef ids; use only ids from the input.

File semantics:
- memory/decisions.md: ## title, Reason, Evidence bullets, Last verified date
- memory/conventions.md: ## title, short imperative rule
- memory/commands.md: ## title, fenced bash command block
- memory/pitfalls.md: ## Do not ..., consequence (append unless correcting an error)
- memory/glossary.md: ## term, definition

Operation rules:
- replace: supersede an existing ## heading on the same topic
- append: add a new ## section (default for new topics; pitfalls prefer append)

Promotion block format:

Plan:

UpdateRef: mem_...

File: memory/conventions.md
Operation: replace
Heading: Section title
Content:
## Section title
Full section markdown for this file.

File: memory/commands.md
Operation: append
Heading: Section title
Content:
## Section title
\`\`\`bash
verified command
\`\`\`

When nothing should be promoted, output exactly:

Plan:
`
