export const TASK_FILES = ["tasks/active.md", "tasks/backlog.md"] as const

export const ACTIVE_TEMPLATE = `# Active Work

## Goal

## Status

Not started.

## Completed

## Current blocker

## Next step
`

export const BACKLOG_TEMPLATE = `# Backlog

`

export const ACTIVE_SECTIONS = [
  "## Goal",
  "## Status",
  "## Completed",
  "## Current blocker",
  "## Next step",
] as const

export const ARCHIVE_SECTIONS = [
  "## Goal",
  "## Summary",
  "## Changed files",
  "## Tests run",
  "## Unresolved risks",
  "## Evidence",
  "## Memory updates",
] as const

export const TASK_TEMPLATES: Record<(typeof TASK_FILES)[number], string> = {
  "tasks/active.md": ACTIVE_TEMPLATE,
  "tasks/backlog.md": BACKLOG_TEMPLATE,
}

export const isTaskFile = (file: string): file is (typeof TASK_FILES)[number] =>
  TASK_FILES.includes(file as (typeof TASK_FILES)[number])

export const isTaskScaffoldOnly = (file: (typeof TASK_FILES)[number], content: string) =>
  content.trim() === TASK_TEMPLATES[file].trim()
