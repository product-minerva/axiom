export const PROJECT_MEMORY_TRIAGE_PROMPT = `You triage pending project memory proposals for promotion.

For each proposal, classify exactly one decision:
- auto: high confidence, strong session evidence, no conflict with destination content
- ask: useful but needs user judgment (ambiguous fit or weak evidence)
- conflict: overlaps or supersedes an existing ## section in the destination file
- duplicate: already captured in the destination file or clearly redundant

Output JSON only:
{"results":[{"id":"mem_...","decision":"auto|ask|conflict|duplicate","existingHeading":"optional for conflict"}]}

Rules:
- Prefer auto for verified conventions with explicit session evidence, including user-stated workflow preferences with imperative language
- User-explicit preferences destined for conventions.md with no heading conflict → auto
- Always use conflict when an existing ## heading covers the same topic
- Use duplicate when the fact is already present in destination content
- Never invent proposal ids; use the ids provided in the input`
