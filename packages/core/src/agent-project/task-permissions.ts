import { PermissionV2 } from "../permission"

export const editPermissions: PermissionV2.Ruleset = [
  { action: "edit", resource: ".agent/tasks/active.md", effect: "allow" },
  { action: "edit", resource: ".agent/tasks/backlog.md", effect: "allow" },
  { action: "edit", resource: ".agent/tasks/completed/*", effect: "ask" },
]
