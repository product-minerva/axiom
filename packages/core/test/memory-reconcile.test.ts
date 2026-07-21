import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import {
  buildReviewQuestion,
  isExplicitUserPreference,
  processPromotion,
  processReview,
} from "@opencode-ai/core/agent-project/memory-reconcile"
import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { REVIEW_TEMPLATE, CONVENTIONS_TEMPLATE, CAPTURED_UPDATES_SECTION, PROPOSED_MEMORY_SECTION } from "@opencode-ai/core/agent-project/memory-template"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { QuestionV2 } from "@opencode-ai/core/question"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const database = Database.layerFromPath(":memory:")
const events = EventV2.layer.pipe(Layer.provide(database))
const it = testEffect(Layer.mergeAll(database, events))

const explicitProposal = MemoryPromotion.Proposal.make({
  id: MemoryPromotion.createId(),
  fact: "Always check npm for the latest package version before adding dependencies; use shell install commands instead of editing package.json directly.",
  source: "[User]: I want you to always check the web for the latest version of dependencies.",
  destination: "memory/conventions.md",
  status: "pending",
  block: "",
})

const ambiguousProposal = MemoryPromotion.Proposal.make({
  id: MemoryPromotion.createId(),
  fact: "Prefer running integration tests with OPENCODE_TEST=1.",
  source: "Integration suite failed without the env var in session history.",
  destination: "memory/conventions.md",
  status: "pending",
  block: "",
})

const reviewWith = (proposal: MemoryPromotion.Proposal) =>
  `${REVIEW_TEMPLATE}\n\n${MemoryPromotion.serializeProposal({
    id: proposal.id,
    fact: proposal.fact,
    source: proposal.source,
    destination: proposal.destination,
    status: proposal.status,
  })}`

describe("MemoryReconcile.buildReviewQuestion", () => {
  test("formats ask prompts with a short lead and evidence", () => {
    const proposal = MemoryPromotion.Proposal.make({
      id: MemoryPromotion.createId(),
      fact: "Run API tests from packages/api, not the repo root.",
      source: "Session history shows root test failure and package-level pass.",
      destination: "memory/conventions.md",
      status: "pending",
      block: "",
    })
    const question = buildReviewQuestion({ proposal, decision: "ask" })
    expect(question.header).toBe("Memory · conventions")
    expect(question.question).toContain("Save this to project conventions")
    expect(question.question).toContain("Run API tests from packages/api")
    expect(question.question).not.toContain("Session history shows creation of")
    expect(question.options.map((option) => option.label)).toEqual(["Save to memory", "Not now"])
  })

  test("formats conflict prompts with existing excerpt", () => {
    const proposal = MemoryPromotion.Proposal.make({
      id: MemoryPromotion.createId(),
      fact: "Use Europe/London for checkout expiry display.",
      source: "London time endpoint added in session.",
      destination: "memory/conventions.md",
      status: "pending",
      block: "",
    })
    const question = buildReviewQuestion({
      proposal,
      decision: "conflict",
      conflictHeading: "Timezone display",
      destinationContent: "## Timezone display\nAlways show UTC in the UI.",
    })
    expect(question.question).toContain("conflict with")
    expect(question.question).toContain("Current entry:")
    expect(question.options[0]?.label).toBe("Replace entry")
  })
})

describe("MemoryReconcile.isExplicitUserPreference", () => {
  test("detects user-stated workflow preferences", () => {
    expect(isExplicitUserPreference(explicitProposal)).toBe(true)
    expect(isExplicitUserPreference(ambiguousProposal)).toBe(false)
  })
})

describe("MemoryReconcile.processReview", () => {
  it.live("auto-promotes explicit user preferences without triage", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const eventService = yield* EventV2.Service.pipe(Effect.provide(events))
          const review = reviewWith(explicitProposal)
          yield* fs.writeWithDirs(ProjectMemory.absolutePath(worktree, "memory/review.md"), review)
          yield* fs.writeWithDirs(
            ProjectMemory.absolutePath(worktree, "memory/conventions.md"),
            CONVENTIONS_TEMPLATE,
          )

          const questions: QuestionV2.Interface = {
            ask: () => Effect.fail(new QuestionV2.RejectedError()),
            reply: () => Effect.fail(new QuestionV2.NotFoundError({ requestID: "que_missing" })),
            reject: () => Effect.fail(new QuestionV2.NotFoundError({ requestID: "que_missing" })),
            list: () => Effect.succeed([]),
          }

          yield* processReview({
            sessionID: SessionSchema.ID.make("ses_test"),
            worktree,
            review,
            triage: [],
            fs,
            events: eventService,
            questions,
          }).pipe(Effect.provide(layer))

          const conventions = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/conventions.md"))
          expect(conventions).toContain("Always check npm for the latest package version")
          const nextReview = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/review.md"))
          expect(MemoryPromotion.pendingProposals(nextReview)).toHaveLength(0)
        }),
      ),
    ),
  )

  it.live("keeps pending proposals when reconcile questions are dismissed", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const eventService = yield* EventV2.Service.pipe(Effect.provide(events))
          const review = reviewWith(ambiguousProposal)
          yield* fs.writeWithDirs(ProjectMemory.absolutePath(worktree, "memory/review.md"), review)
          yield* fs.writeWithDirs(
            ProjectMemory.absolutePath(worktree, "memory/conventions.md"),
            CONVENTIONS_TEMPLATE,
          )

          const questions: QuestionV2.Interface = {
            ask: () => Effect.fail(new QuestionV2.RejectedError()),
            reply: () => Effect.fail(new QuestionV2.NotFoundError({ requestID: "que_missing" })),
            reject: () => Effect.fail(new QuestionV2.NotFoundError({ requestID: "que_missing" })),
            list: () => Effect.succeed([]),
          }

          yield* processReview({
            sessionID: SessionSchema.ID.make("ses_test"),
            worktree,
            review,
            triage: [{ id: ambiguousProposal.id, decision: "ask" }],
            fs,
            events: eventService,
            questions,
          }).pipe(Effect.provide(layer))

          const conventions = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/conventions.md"))
          expect(conventions.trim()).toBe(CONVENTIONS_TEMPLATE.trim())
          const nextReview = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/review.md"))
          expect(MemoryPromotion.pendingProposals(nextReview)).toHaveLength(1)
        }),
      ),
    ),
  )
})

describe("MemoryReconcile.processPromotion", () => {
  it.live("falls back to promoteCaptured when plan has no ops", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = Layer.mergeAll(FSUtil.defaultLayer, events)
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const eventService = yield* EventV2.Service.pipe(Effect.provide(layer))
          yield* fs.writeWithDirs(
            ProjectMemory.absolutePath(worktree, "memory/conventions.md"),
            CONVENTIONS_TEMPLATE,
          )
          const id = MemoryPromotion.createId()
          const captured = MemoryPromotion.serializeCapturedUpdate({
            id,
            summary: "Run API tests from packages/api.",
            evidence: "User stated preference in session.",
            hints: "memory/conventions.md",
          })
          const review = REVIEW_TEMPLATE.replace(
            `${CAPTURED_UPDATES_SECTION}\n\n${PROPOSED_MEMORY_SECTION}`,
            `${CAPTURED_UPDATES_SECTION}\n\n${captured}\n\n${PROPOSED_MEMORY_SECTION}`,
          )
          yield* fs.writeWithDirs(ProjectMemory.absolutePath(worktree, "memory/review.md"), review)
          yield* processPromotion({
            sessionID: SessionSchema.ID.make("ses_test"),
            worktree,
            review,
            plan: MemoryPromotion.PromotionPlan.make({ updateRefs: [], ops: [] }),
            fs,
            events: eventService,
          }).pipe(Effect.provide(layer))

          const conventions = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/conventions.md"))
          expect(conventions).toContain("Run API tests from packages/api.")
          const nextReview = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/review.md"))
          expect(MemoryPromotion.pendingCapturedUpdates(nextReview)).toHaveLength(0)
        }),
      ),
    ),
  )
})
