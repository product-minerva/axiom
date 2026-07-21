export const PROJECT_TASKS_AGENT_PROMPT = `You update project task state after a coding session.

Output rules:
- Output three labeled blocks: ACTIVE, BACKLOG, and ARCHIVE.
- Use NO_UPDATE when a file should stay unchanged.
- Use NO_ARCHIVE when the active goal is not finished.
- Never invent facts not supported by session evidence.

ACTIVE block:
- Output the full tasks/active.md document when it should change.
- Required sections: ## Goal, ## Status, ## Completed, ## Current blocker, ## Next step
- Completed holds checkmarks for finished steps this session.
- Status reflects current state (Not started, In progress, Blocked, Done).
- When the user started new work, set or update Goal.
- When nothing task-related happened, output NO_UPDATE.

BACKLOG block:
- Output the full tasks/backlog.md document when it should change.
- Must start with # Backlog
- Add discovered but not-started work as bullets.
- When nothing backlog-related changed, output NO_UPDATE.

ARCHIVE block:
- Output only when the active goal is finished (Status is Done or Completed).
- Required sections: ## Goal, ## Summary, ## Changed files, ## Tests run, ## Unresolved risks, ## Evidence, ## Memory updates
- Summarize work done, files touched, tests run, remaining risks, and evidence links.
- Note memory updates proposed or accepted during this session.
- When the goal is not finished, output NO_ARCHIVE.

Separation:
- Tasks track what we are doing now. Do not duplicate stable repo facts from project-context or memory.
- Move deferred discoveries to backlog instead of leaving them in active.md.`
