export const MEMORY_FILES = [
  "memory/decisions.md",
  "memory/conventions.md",
  "memory/commands.md",
  "memory/pitfalls.md",
  "memory/glossary.md",
  "memory/review.md",
] as const

export const DECISIONS_TEMPLATE = `# Decisions

Architecture and product decisions with evidence.
`

export const CONVENTIONS_TEMPLATE = `# Conventions

Project rules agents should follow every session.
`

export const COMMANDS_TEMPLATE = `# Commands

Known-good commands verified in this repo.
`

export const PITFALLS_TEMPLATE = `# Pitfalls

Mistakes agents should not repeat.
`

export const GLOSSARY_TEMPLATE = `# Glossary

Project-specific names and definitions.
`

export const REVIEW_TEMPLATE = `# Memory Review

Memory inbox. Captured updates are promoted into durable memory files after each session.

## Captured updates

## Proposed memory

`

export const CAPTURED_UPDATES_SECTION = "## Captured updates"
export const PROPOSED_MEMORY_SECTION = "## Proposed memory"

export const MEMORY_TEMPLATES: Record<(typeof MEMORY_FILES)[number], string> = {
  "memory/decisions.md": DECISIONS_TEMPLATE,
  "memory/conventions.md": CONVENTIONS_TEMPLATE,
  "memory/commands.md": COMMANDS_TEMPLATE,
  "memory/pitfalls.md": PITFALLS_TEMPLATE,
  "memory/glossary.md": GLOSSARY_TEMPLATE,
  "memory/review.md": REVIEW_TEMPLATE,
}

export const isMemoryFile = (file: string): file is (typeof MEMORY_FILES)[number] =>
  MEMORY_FILES.includes(file as (typeof MEMORY_FILES)[number])

export const LEGACY_MEMORY_TEMPLATES: Record<(typeof MEMORY_FILES)[number], string> = {
  "memory/decisions.md": `# Decisions

Architecture and product decisions with evidence.

## Use Redis TTL as source of truth for checkout expiry
Reason:
Checkout expiry must be consistent across backend workers and webhook retries.

Evidence:
- src/checkout/session.ts
- tests/checkout-timeout.spec.ts

Last verified:
2026-06-16
`,
  "memory/conventions.md": `# Conventions

Project rules agents should follow every session.

## API tests run from packages/api
Do not run API tests from the repo root. The package-level test command sets the correct environment.
`,
  "memory/commands.md": `# Commands

Known-good commands verified in this repo.

## Run API tests
\`\`\`bash
cd packages/api
bun test
\`\`\`
`,
  "memory/pitfalls.md": `# Pitfalls

Mistakes agents should not repeat.

## Do not edit generated Prisma client files
They are regenerated during build and should not be patched directly.
`,
  "memory/glossary.md": `# Glossary

Project-specific names and definitions.

## Checkout Session
A backend-owned payment session. Expiry is controlled by Redis TTL, not the frontend timer.
`,
  "memory/review.md": `# Memory Review

Memory inbox. Proposals here are not final memory until accepted.

## Proposed memory

Fact:
API tests must run from packages/api.

Source:
Command failed at repo root, passed inside packages/api.

Suggested destination:
memory/conventions.md

Status:
pending
`,
}

export const isScaffoldOnly = (file: (typeof MEMORY_FILES)[number], content: string) => {
  const trimmed = content.trim()
  return trimmed === MEMORY_TEMPLATES[file].trim() || trimmed === LEGACY_MEMORY_TEMPLATES[file].trim()
}

