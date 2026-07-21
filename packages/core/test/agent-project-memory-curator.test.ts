import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { MemoryCurator } from "@opencode-ai/core/agent-project/memory-curator"
import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { REVIEW_TEMPLATE } from "@opencode-ai/core/agent-project/memory-template"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const it = testEffect(Layer.empty)

const captureOutput = `Update:
Summary: Run integration tests with OPENCODE_TEST=1.
Evidence: Integration suite failed without the env var.
Hints: memory/conventions.md`

const legacyProposal = `Fact:
Run integration tests with OPENCODE_TEST=1.

Source:
Integration suite failed without the env var.

Suggested destination:
memory/conventions.md

Status:
pending`

describe("MemoryCurator", () => {
  test("parseCaptureOutput accepts Update blocks", () => {
    const parsed = MemoryCurator.parseCaptureOutput(captureOutput)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.summary).toBe("Run integration tests with OPENCODE_TEST=1.")
    expect(parsed[0]?.hints).toBe("memory/conventions.md")
  })

  test("parseCaptureOutput returns empty for NO_UPDATE", () => {
    expect(MemoryCurator.parseCaptureOutput("NO_UPDATE")).toEqual([])
    expect(MemoryCurator.parseCaptureOutput("")).toEqual([])
  })

  test("buildCapturePrompt includes project-context when provided", () => {
    const prompt = MemoryCurator.buildCapturePrompt({
      memory: { "memory/conventions.md": "# Conventions\n" },
      projectContext: "Front page context",
      review: REVIEW_TEMPLATE,
      sessionTitle: "Test session",
      conversation: "[User]: hello",
    })
    expect(prompt).toContain("<project-context>")
    expect(prompt).toContain("Front page context")
    expect(prompt).toContain("<session-history>")
  })

  test("parseProposals still accepts legacy Fact blocks", () => {
    const parsed = MemoryCurator.parseProposals(legacyProposal)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.fact).toBe("Run integration tests with OPENCODE_TEST=1.")
  })

  test("normalizeReview uses template for empty input", () => {
    expect(MemoryCurator.normalizeReview(undefined)).toBe(REVIEW_TEMPLATE)
  })

  it.live("applyCaptureAppend appends updates to review.md", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const target = ProjectMemory.absolutePath(worktree, "memory/review.md")
          const review = REVIEW_TEMPLATE
          const wrote = yield* MemoryCurator.applyCaptureAppend({
            sessionID: SessionSchema.ID.make("ses_test"),
            review,
            updates: MemoryCurator.parseCaptureOutput(captureOutput),
            target,
            memoryCorpus: review,
            fs,
          }).pipe(Effect.provide(layer))
          expect(wrote).toBe(true)
          const content = yield* fs.readFileString(target)
          expect(content).toContain("Run integration tests with OPENCODE_TEST=1.")
          expect(content).toContain("Evidence:")
          expect(content).toContain("## Captured updates")
          expect(MemoryPromotion.pendingReviewCount(content)).toBe(1)
          expect(content.indexOf("Update:")).toBeLessThan(content.indexOf("## Proposed memory"))
        }),
      ),
    ),
  )

  it.live("applyCaptureAppend skips duplicate summaries", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const target = ProjectMemory.absolutePath(worktree, "memory/review.md")
          const review = `${REVIEW_TEMPLATE}\n\n${captureOutput}`
          const wrote = yield* MemoryCurator.applyCaptureAppend({
            sessionID: SessionSchema.ID.make("ses_test"),
            review,
            updates: MemoryCurator.parseCaptureOutput(captureOutput),
            target,
            memoryCorpus: review,
            fs,
          }).pipe(Effect.provide(layer))
          expect(wrote).toBe(false)
        }),
      ),
    ),
  )

  test("pendingCapturedUpdates reads updates appended after proposed memory section", () => {
    const review = `${REVIEW_TEMPLATE}${captureOutput}`
    expect(MemoryPromotion.pendingCapturedUpdates(review)).toHaveLength(1)
  })
})
