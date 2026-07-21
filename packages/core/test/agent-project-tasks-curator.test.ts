import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { ProjectTasksCurator } from "@opencode-ai/core/agent-project/task-curator"
import { ACTIVE_TEMPLATE } from "@opencode-ai/core/agent-project/task-template"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectTasks } from "@opencode-ai/core/project-tasks"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const it = testEffect(Layer.empty)

const validActive = `# Active Work

## Goal
Fix checkout timeout flake.

## Status
In progress.

## Completed
- Reproduced flaky test.

## Current blocker
E2E test still fails.

## Next step
Inspect webhook retry handler.`

const validBacklog = `# Backlog

- Add integration test for delayed Stripe webhook.`

const validArchive = `## Goal
Fix checkout timeout flake.

## Summary
Reproduced and fixed timeout logic.

## Changed files
- src/checkout/session.ts

## Tests run
- bun test checkout

## Unresolved risks
Webhook delay edge case.

## Evidence
- tests/checkout-timeout.spec.ts

## Memory updates
Promoted checkout convention.`

const curatorOutput = `ACTIVE:
${validActive}

BACKLOG:
${validBacklog}

ARCHIVE:
NO_ARCHIVE`

describe("ProjectTasksCurator", () => {
  test("parseOutput extracts active and backlog blocks", () => {
    const parsed = ProjectTasksCurator.parseOutput(curatorOutput)
    expect(parsed.active).toContain("Fix checkout timeout flake.")
    expect(parsed.backlog).toContain("Add integration test")
    expect(parsed.archive).toBeUndefined()
  })

  test("parseOutput extracts archive block", () => {
    const parsed = ProjectTasksCurator.parseOutput(`ACTIVE:\nNO_UPDATE\n\nBACKLOG:\nNO_UPDATE\n\nARCHIVE:\n${validArchive}`)
    expect(parsed.archive).toContain("## Summary")
  })

  test("normalizeActive uses template for empty input", () => {
    expect(ProjectTasksCurator.normalizeActive(undefined)).toBe(ACTIVE_TEMPLATE)
  })

  test("ensureActiveSections fills missing section headers", () => {
    const partial = `# Active Work

## Goal
Ship tasks curation.

## Status
In progress.`
    const filled = ProjectTasksCurator.ensureActiveSections(partial)
    expect(filled).toContain("## Completed")
    expect(filled).toContain("## Current blocker")
    expect(filled).toContain("## Next step")
  })

  test("archiveFilename slugifies goal", () => {
    expect(ProjectTasksCurator.archiveFilename("Fix checkout timeout flake.")).toMatch(
      /^\d{4}-\d{2}-\d{2}-task_[a-f0-9]+-fix-checkout-timeout-flake\.md$/,
    )
  })

  test("buildPrompt includes active and backlog", () => {
    const prompt = ProjectTasksCurator.buildPrompt({
      active: ACTIVE_TEMPLATE,
      backlog: "# Backlog\n",
      memoryCorpus: "",
      reviewPending: 0,
      sessionTitle: "Test session",
      conversation: "[User]: fix checkout",
    })
    expect(prompt).toContain("<tasks-active>")
    expect(prompt).toContain("<tasks-backlog>")
    expect(prompt).toContain("<session-history>")
  })

  it.live("applyUpdate writes active and backlog files", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const wrote = yield* ProjectTasksCurator.applyUpdate({
            sessionID: SessionSchema.ID.make("ses_test"),
            active: ACTIVE_TEMPLATE,
            backlog: "# Backlog\n",
            parsed: ProjectTasksCurator.parseOutput(curatorOutput),
            worktree,
            fs,
          }).pipe(Effect.provide(layer))
          expect(wrote).toBe(true)
          const active = yield* fs.readFileString(ProjectTasks.absolutePath(worktree, "tasks/active.md"))
          expect(active).toContain("Fix checkout timeout flake.")
          const backlog = yield* fs.readFileString(ProjectTasks.absolutePath(worktree, "tasks/backlog.md"))
          expect(backlog).toContain("Add integration test")
        }),
      ),
    ),
  )

  it.live("applyUpdate archives completed work and resets active", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.writeWithDirs(ProjectTasks.absolutePath(worktree, "tasks/active.md"), `${validActive}\n`)
          const wrote = yield* ProjectTasksCurator.applyUpdate({
            sessionID: SessionSchema.ID.make("ses_test"),
            active: validActive,
            backlog: "# Backlog\n",
            parsed: { archive: validArchive },
            worktree,
            fs,
          }).pipe(Effect.provide(layer))
          expect(wrote).toBe(true)
          const active = yield* fs.readFileString(ProjectTasks.absolutePath(worktree, "tasks/active.md"))
          expect(active).toBe(ACTIVE_TEMPLATE)
          const completedDir = ProjectTasks.absolutePath(worktree, "tasks/completed")
          const entries = yield* Effect.promise(() => import("node:fs/promises").then((mod) => mod.readdir(completedDir)))
          expect(entries.length).toBe(1)
        }),
      ),
    ),
  )
})
