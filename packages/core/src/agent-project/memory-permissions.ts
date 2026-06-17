import { PermissionV2 } from "../permission"

export const editPermissions: PermissionV2.Ruleset = [
  { action: "edit", resource: ".agent/memory/review.md", effect: "allow" },
  { action: "edit", resource: ".agent/memory/decisions.md", effect: "ask" },
  { action: "edit", resource: ".agent/memory/conventions.md", effect: "ask" },
  { action: "edit", resource: ".agent/memory/commands.md", effect: "ask" },
  { action: "edit", resource: ".agent/memory/pitfalls.md", effect: "ask" },
  { action: "edit", resource: ".agent/memory/glossary.md", effect: "ask" },
]
