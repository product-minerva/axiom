export const TASK_WORKFLOW_POLICY = `Project tasks workflow:
- tasks/active.md is the resume surface: current goal, status, completed steps, blocker, and next step.
- tasks/backlog.md holds discovered work that is not started yet.
- Keep active.md current during work. Update it when the goal, status, blocker, or next step changes.
- Do not edit tasks/completed/* during turns — archives are written after post-drain curation.
- Post-drain curation reconciles task state from session evidence.
- Tasks track what we are doing now. Project context holds repo facts. Memory holds durable cross-session knowledge.
- When a goal finishes, curation archives a summary to tasks/completed/ and resets active.md.`
