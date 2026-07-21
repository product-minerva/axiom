import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { CAPTURED_UPDATES_SECTION, CONVENTIONS_TEMPLATE, REVIEW_TEMPLATE } from "@opencode-ai/core/agent-project/memory-template"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const it = testEffect(Layer.empty)

const captureOutput = `Update:
Summary: Always run API tests from packages/api, not the repo root.
Evidence: [User] stated preference; tests failed at root, passed in package.
Hints: memory/conventions.md, memory/commands.md

Update:
Summary: Use bun typecheck from package directories.
Evidence: AGENTS.md and CI both run typecheck per package.`

describe("MemoryPromotion.parseCaptureOutput", () => {
  test("parses Update blocks from capture LLM output", () => {
    const updates = MemoryPromotion.parseCaptureOutput(captureOutput)
    expect(updates).toHaveLength(2)
    expect(updates[0]?.summary).toContain("packages/api")
    expect(updates[0]?.hints).toContain("memory/conventions.md")
    expect(updates[0]?.id).toMatch(/^mem_/)
  })

  test("returns empty for empty capture output", () => {
    expect(MemoryPromotion.parseCaptureOutput("")).toEqual([])
    expect(MemoryPromotion.parseCaptureOutput("Updates: []")).toEqual([])
  })
})

describe("MemoryPromotion.parseCapturedUpdates", () => {
  test("parses Update blocks from review.md", () => {
    const review = `${REVIEW_TEMPLATE.split("## Proposed memory")[0]!.trimEnd()}
Update:
Id: mem_abc123
Summary: Run tests from packages/opencode.
Evidence: Session showed root failure.
Hints: memory/conventions.md

## Proposed memory
`
    const updates = MemoryPromotion.parseCapturedUpdates(review)
    expect(updates).toHaveLength(1)
    expect(updates[0]?.id).toBe(MemoryPromotion.ID.make("mem_abc123"))
  })
})

describe("MemoryPromotion.parsePromotionPlan", () => {
  test("parses single-update multi-file plan", () => {
    const plan = MemoryPromotion.parsePromotionPlan(`Plan:

UpdateRef: mem_abc123

File: memory/conventions.md
Operation: append
Heading: Run API tests from packages/api
Content:
## Run API tests from packages/api
Always run API tests from \`packages/api\`. Do not run them from the repo root.

File: memory/commands.md
Operation: append
Heading: Run API tests
Content:
## Run API tests
\`\`\`bash
cd packages/api && bun test
\`\`\``)

    expect(plan.updateRefs).toEqual([MemoryPromotion.ID.make("mem_abc123")])
    expect(plan.ops).toHaveLength(2)
    expect(plan.ops[0]?.file).toBe("memory/conventions.md")
    expect(plan.ops[1]?.file).toBe("memory/commands.md")
    expect(plan.ops[0]?.content).toContain("## Run API tests from packages/api")
  })
})

describe("MemoryPromotion.applyPromotionPlan", () => {
  it.live("applies multi-file section ops", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.writeWithDirs(
            ProjectMemory.absolutePath(worktree, "memory/conventions.md"),
            CONVENTIONS_TEMPLATE,
          )
          yield* fs.writeWithDirs(
            ProjectMemory.absolutePath(worktree, "memory/commands.md"),
            `# Commands\n\nKnown-good commands verified in this repo.\n`,
          )

          const plan = MemoryPromotion.parsePromotionPlan(`Plan:

UpdateRef: mem_test

File: memory/conventions.md
Operation: append
Heading: Run API tests from packages/api
Content:
## Run API tests from packages/api
Always run API tests from \`packages/api\`.

File: memory/commands.md
Operation: append
Heading: Run API tests
Content:
## Run API tests
\`\`\`bash
cd packages/api && bun test
\`\`\``)

          const result = yield* MemoryPromotion.applyPromotionPlan({ worktree, plan, fs }).pipe(Effect.provide(layer))
          expect(result.filesWritten).toEqual(["memory/conventions.md", "memory/commands.md"])

          const conventions = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/conventions.md"))
          const commands = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/commands.md"))
          expect(conventions).toContain("Always run API tests from `packages/api`.")
          expect(commands).toContain("cd packages/api && bun test")
        }),
      ),
    ),
  )

  it.live("compactReview clears resolved captured updates", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const id = MemoryPromotion.createId()
          const review = `${REVIEW_TEMPLATE}\n\n${MemoryPromotion.serializeCapturedUpdate({
            id,
            summary: "Test summary",
            evidence: "Test evidence",
          })}`
          const compacted = MemoryPromotion.compactReview(review, new Set([id]))
          expect(compacted.trim()).toBe(REVIEW_TEMPLATE.trim())
          expect(compacted).toContain(CAPTURED_UPDATES_SECTION)
        }),
      ),
    ),
  )
})

describe("MemoryPromotion.promoteCaptured", () => {
  it.live("promotes captured update using hint destination", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.writeWithDirs(
            ProjectMemory.absolutePath(worktree, "memory/conventions.md"),
            CONVENTIONS_TEMPLATE,
          )
          const id = MemoryPromotion.createId()
          yield* MemoryPromotion.promoteCaptured({
            update: MemoryPromotion.CapturedUpdate.make({
              id,
              summary: "Run API tests from packages/api.",
              evidence: "User stated preference in session.",
              hints: "memory/conventions.md",
              block: "",
            }),
            worktree,
            fs,
          }).pipe(Effect.provide(layer))
          const conventions = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/conventions.md"))
          expect(conventions).toContain("Run API tests from packages/api.")
        }),
      ),
    ),
  )
})
