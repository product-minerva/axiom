export * as MemoryReconcile from "./memory-reconcile"

import { LLM, LLMEvent, Message, type LLMClientShape } from "@opencode-ai/llm"
import { DateTime, Effect, Option, Schema, Stream } from "effect"
import { AgentV2 } from "../agent"
import { Catalog } from "../catalog"
import { EventV2 } from "../event"
import { FSUtil } from "../fs-util"
import { ProjectContext } from "../project-context"
import { ProjectMemory } from "../project-memory"
import { QuestionV2 } from "../question"
import { SessionEvent } from "../session/event"
import { SessionRunnerModel } from "../session/runner/model"
import { SessionSchema } from "../session/schema"
import { SessionStore } from "../session/store"
import { AbsolutePath } from "../schema"
import { MEMORY_FILES } from "./memory-template"
import { MemoryCurator } from "./memory-curator"
import { MemoryPromotion } from "./memory-promotion"
import { PROJECT_MEMORY_PROMOTION_PROMPT } from "./memory-promotion-prompt"

export const PHASE_LABEL = "Reviewing project memory"

export const TriageItem = Schema.Struct({
  id: MemoryPromotion.ID,
  decision: Schema.Literals(["auto", "ask", "conflict", "duplicate"]),
  existingHeading: Schema.optional(Schema.String),
})
export type TriageItem = typeof TriageItem.Type

const TriageResponse = Schema.Struct({
  results: Schema.Array(TriageItem),
})

/** @deprecated Promotion LLM replaced triage JSON. */
export const buildTriagePrompt = (input: {
  proposals: ReadonlyArray<MemoryPromotion.Proposal>
  destinations: Record<string, string>
}) =>
  [
    "<proposals>",
    ...input.proposals.map(
      (proposal) =>
        `<proposal id="${proposal.id}">\n${proposal.fact}\nDestination: ${proposal.destination}\nSource: ${proposal.source}\n</proposal>`,
    ),
    "</proposals>",
    "<destinations>",
    ...Object.entries(input.destinations).map(([file, content]) => `<${file}>\n${content}\n</${file}>`),
    "</destinations>",
  ].join("\n\n")

/** @deprecated Promotion LLM replaced triage JSON. */
export const parseTriage = (output: string) => {
  const start = output.indexOf("{")
  const end = output.lastIndexOf("}")
  if (start === -1 || end === -1) return [] as TriageItem[]
  const decoded = Schema.decodeUnknownOption(TriageResponse)(output.slice(start, end + 1))
  return Option.isSome(decoded) ? decoded.value.results : []
}

export const buildPromotionPrompt = (input: {
  updates: ReadonlyArray<MemoryPromotion.CapturedUpdate>
  legacyProposals: ReadonlyArray<MemoryPromotion.Proposal>
  files: Record<string, string>
  projectContext?: string
}) =>
  [
    input.projectContext?.trim()
      ? `<project-context>\n${input.projectContext}\n</project-context>`
      : "",
    "<captured-updates>",
    ...input.updates.map(
      (update) =>
        `<update id="${update.id}">\nSummary: ${update.summary}\nEvidence: ${update.evidence}${update.hints ? `\nHints: ${update.hints}` : ""}\n</update>`,
    ),
    "</captured-updates>",
    input.legacyProposals.length > 0
      ? [
          "<legacy-proposals>",
          ...input.legacyProposals.map(
            (proposal) =>
              `<proposal id="${proposal.id}">\nFact: ${proposal.fact}\nSource: ${proposal.source}\nSuggested destination: ${proposal.destination}\n</proposal>`,
          ),
          "</legacy-proposals>",
        ].join("\n")
      : "",
    "<memory-files>",
    ...Object.entries(input.files).map(([file, content]) => `<${file}>\n${content}\n</${file}>`),
    "</memory-files>",
    "Promote the captured updates into the correct memory files using the Plan format.",
  ]
    .filter(Boolean)
    .join("\n\n")

export const isExplicitUserPreference = (proposal: MemoryPromotion.Proposal) => {
  if (proposal.destination !== "memory/conventions.md") return false
  const fact = proposal.fact.trim()
  const source = proposal.source
  const userStated =
    /\[user\]/i.test(source) ||
    /\buser (asked|requested|stated|said|wants|prefers|instructed)\b/i.test(source) ||
    /\buser-explicit\b/i.test(source)
  const imperative =
    /^(always|never|do not|don't|must not|must|should not|use .+ instead of)/i.test(fact) ||
    /\b(always|never)\b/i.test(fact)
  return userStated || imperative
}

const applyAutoTriage = (input: {
  proposals: ReadonlyArray<MemoryPromotion.Proposal>
  triage: ReadonlyArray<TriageItem>
  destinations: Record<string, string>
}) => {
  const triageById = new Map(input.triage.map((item) => [item.id, item]))
  for (const proposal of input.proposals) {
    if (!isExplicitUserPreference(proposal)) continue
    if (MemoryPromotion.detectConflict(proposal, input.destinations[proposal.destination] ?? "")) continue
    triageById.set(proposal.id, TriageItem.make({ id: proposal.id, decision: "auto" }))
  }
  return triageById
}

const destinationName = (destination: string) => destination.replace("memory/", "").replace(".md", "")

const firstLine = (text: string) => text.split("\n").map((line) => line.trim()).find(Boolean) ?? text.trim()

const summarize = (text: string, max: number) => {
  const line = firstLine(text)
  if (line.length <= max) return line
  return `${line.slice(0, max - 1)}…`
}

const sectionExcerpt = (content: string, heading: string) => {
  const pattern = new RegExp(`## ${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n([\\s\\S]*?)(?=\\n## |$)`)
  const match = content.match(pattern)
  if (!match?.[1]?.trim()) return undefined
  return summarize(match[1], 180)
}

export const buildReviewQuestion = (input: {
  proposal: MemoryPromotion.Proposal
  decision: "ask" | "conflict"
  conflictHeading?: string
  destinationContent?: string
}) => {
  const file = destinationName(input.proposal.destination)
  const fact = summarize(input.proposal.fact, 220)
  const evidence = summarize(input.proposal.source, 140)
  const existing =
    input.decision === "conflict" && input.conflictHeading && input.destinationContent
      ? sectionExcerpt(input.destinationContent, input.conflictHeading)
      : undefined

  const question =
    input.decision === "conflict"
      ? [
          `This may update ${file} and conflict with "${input.conflictHeading ?? "an existing entry"}".`,
          "",
          "Proposed memory:",
          fact,
          existing ? ["", "Current entry:", existing].join("\n") : "",
          "",
          "How should we handle it?",
        ]
          .filter(Boolean)
          .join("\n")
      : [
          `Save this to project ${file} for future sessions?`,
          "",
          fact,
          evidence ? `Evidence: ${evidence}` : "",
        ]
          .filter(Boolean)
          .join("\n")

  const options =
    input.decision === "conflict"
      ? [
          { label: "Replace entry", description: `Replace the existing ${file} section` },
          { label: "Keep both", description: `Add without replacing the existing section` },
          { label: "Not now", description: "Discard this proposal" },
        ]
      : [
          { label: "Save to memory", description: `Add to ${file}.md` },
          { label: "Not now", description: "Discard this proposal" },
        ]

  return {
    header: `Memory · ${file}`.slice(0, 30),
    question,
    options,
    custom: false,
  }
}

export const processPromotion = Effect.fn("MemoryReconcile.processPromotion")(function* (input: {
  sessionID: SessionSchema.ID
  worktree: AbsolutePath
  review: string
  plan: MemoryPromotion.PromotionPlan
  fs: FSUtil.Interface
  events: EventV2.Interface
}) {
  const reviewTarget = ProjectMemory.absolutePath(input.worktree, "memory/review.md")
  const captured = MemoryPromotion.pendingCapturedUpdates(input.review)
  const legacy = MemoryPromotion.pendingProposals(input.review)

  yield* Effect.logDebug("project memory promotion plan", {
    sessionID: input.sessionID,
    updateRefs: input.plan.updateRefs.length,
    fileOps: input.plan.ops.length,
    files: [...new Set(input.plan.ops.map((op) => op.file))],
  })

  const resolved = new Set<MemoryPromotion.ID>()
  let promoted = 0

  if (input.plan.ops.length > 0) {
    const result = yield* MemoryPromotion.applyPromotionPlan({
      worktree: input.worktree,
      plan: input.plan,
      fs: input.fs,
    })
    for (const id of result.updateRefs) resolved.add(id)
    for (const op of input.plan.ops) {
      if (op.updateRef) resolved.add(op.updateRef)
    }
    promoted = result.filesWritten.length
    yield* Effect.logInfo("project memory promotion applied", {
      sessionID: input.sessionID,
      filesWritten: result.filesWritten,
      updateRefs: result.updateRefs.length,
    })
  }

  const unresolvedCaptured = captured.filter((update) => !resolved.has(update.id))
  if (unresolvedCaptured.length > 0) {
    yield* Effect.logInfo("project memory promotion using captured-update fallback", {
      sessionID: input.sessionID,
      count: unresolvedCaptured.length,
    })
    for (const update of unresolvedCaptured) {
      yield* MemoryPromotion.promoteCaptured({
        update,
        worktree: input.worktree,
        fs: input.fs,
      })
      resolved.add(update.id)
      promoted += 1
    }
  }

  for (const proposal of legacy) {
    if (resolved.has(proposal.id)) continue
    yield* MemoryPromotion.promote({ proposal, worktree: input.worktree, fs: input.fs })
    resolved.add(proposal.id)
    promoted += 1
  }

  yield* MemoryPromotion.writeReview({
    worktree: input.worktree,
    review: input.review,
    resolved,
    fs: input.fs,
  })

  const nextReview = MemoryCurator.normalizeReview(yield* input.fs.readFileStringSafe(reviewTarget))
  const remaining = MemoryPromotion.pendingReviewCount(nextReview)
  yield* input.events.publish(SessionEvent.MemoryReview.Updated, {
    sessionID: input.sessionID,
    timestamp: yield* DateTime.now,
    pending: remaining,
    promoted,
  })
  return remaining
})

/** @deprecated Legacy triage flow for old proposal blocks in tests. */
export const processReview = Effect.fn("MemoryReconcile.processReview")(function* (input: {
  sessionID: SessionSchema.ID
  worktree: AbsolutePath
  review: string
  triage: ReadonlyArray<TriageItem>
  fs: FSUtil.Interface
  events: EventV2.Interface
  questions: QuestionV2.Interface
}) {
  const reviewTarget = ProjectMemory.absolutePath(input.worktree, "memory/review.md")
  const pending = MemoryPromotion.pendingProposals(input.review)
  const destinations: Record<string, string> = {}
  for (const file of MEMORY_FILES) {
    if (file === "memory/review.md") continue
    const content = yield* input.fs.readFileStringSafe(ProjectMemory.absolutePath(input.worktree, file))
    if (content?.trim()) destinations[file] = content
  }

  const triageById = applyAutoTriage({ proposals: pending, triage: input.triage, destinations })
  const resolved = new Set<MemoryPromotion.ID>()
  let promoted = 0

  for (const proposal of pending) {
    const decision = triageById.get(proposal.id)?.decision ?? "ask"
    if (decision === "duplicate") {
      resolved.add(proposal.id)
      continue
    }
    if (decision !== "auto") continue
    const conflict = MemoryPromotion.detectConflict(proposal, destinations[proposal.destination] ?? "")
    if (conflict) continue
    yield* MemoryPromotion.promote({ proposal, worktree: input.worktree, fs: input.fs })
    resolved.add(proposal.id)
    promoted += 1
  }

  const needsUser = pending.filter((proposal) => {
    if (resolved.has(proposal.id)) return false
    const decision = triageById.get(proposal.id)?.decision ?? "ask"
    return decision === "ask" || decision === "conflict"
  })

  if (needsUser.length > 0) {
    const questions = needsUser.map((proposal) => {
      const decision = triageById.get(proposal.id)?.decision ?? "ask"
      const conflictHeading = triageById.get(proposal.id)?.existingHeading
      return buildReviewQuestion({
        proposal,
        decision: decision === "conflict" ? "conflict" : "ask",
        conflictHeading,
        destinationContent: destinations[proposal.destination],
      })
    })

    const response = yield* input.questions
      .ask({ sessionID: input.sessionID, questions })
      .pipe(
        Effect.map((answers) => ({ dismissed: false as const, answers })),
        Effect.catchTag("QuestionV2.RejectedError", () =>
          Effect.succeed({ dismissed: true as const, answers: [] as QuestionV2.Answer[] }),
        ),
      )

    if (!response.dismissed) {
      for (let index = 0; index < needsUser.length; index++) {
        const proposal = needsUser[index]!
        const answer = response.answers[index]?.[0]
        if (!answer || answer === "Not now") {
          resolved.add(proposal.id)
          continue
        }
        const replace = answer === "Replace entry"
        yield* MemoryPromotion.promote({
          proposal,
          worktree: input.worktree,
          fs: input.fs,
          replace,
        })
        resolved.add(proposal.id)
        promoted += 1
      }
    }
  }

  yield* MemoryPromotion.writeReview({
    worktree: input.worktree,
    review: input.review,
    resolved,
    fs: input.fs,
  })

  const nextReview = MemoryCurator.normalizeReview(yield* input.fs.readFileStringSafe(reviewTarget))
  const remaining = MemoryPromotion.pendingReviewCount(nextReview)
  yield* input.events.publish(SessionEvent.MemoryReview.Updated, {
    sessionID: input.sessionID,
    timestamp: yield* DateTime.now,
    pending: remaining,
    promoted,
  })
  return remaining
})

type Dependencies = {
  readonly events: EventV2.Interface
  readonly llm: LLMClientShape
  readonly store: SessionStore.Interface
  readonly agents: AgentV2.Interface
  readonly models: SessionRunnerModel.Interface
  readonly catalog: Catalog.Interface
  readonly fs: FSUtil.Interface
  readonly questions: QuestionV2.Interface
}

export const make = (dependencies: Dependencies) => {
  const resolveModel = Effect.fn("MemoryReconcile.resolveModel")(function* (session: SessionSchema.Info) {
    const curator = yield* dependencies.agents.get(MemoryCurator.AGENT_ID)
    if (curator?.model) {
      const resolved = yield* dependencies.catalog.model
        .get(curator.model.providerID, curator.model.id)
        .pipe(Effect.option)
      if (Option.isSome(resolved) && SessionRunnerModel.supported(resolved.value))
        return yield* SessionRunnerModel.resolve(session, resolved.value)
    }
    if (session.model) {
      const resolved = yield* dependencies.catalog.model
        .get(session.model.providerID, session.model.id)
        .pipe(Effect.option)
      if (Option.isSome(resolved) && SessionRunnerModel.supported(resolved.value))
        return yield* SessionRunnerModel.resolve(session, resolved.value)
      const small = yield* dependencies.catalog.model.small(session.model.providerID)
      if (Option.isSome(small) && SessionRunnerModel.supported(small.value))
        return yield* SessionRunnerModel.resolve(session, small.value)
    }
    return yield* dependencies.models.resolve(session)
  })

  const reconcileOnce = Effect.fn("MemoryReconcile.reconcileOnce")(function* (input: {
    sessionID: SessionSchema.ID
    worktree: AbsolutePath
    session: SessionSchema.Info
  }) {
    const reviewTarget = ProjectMemory.absolutePath(input.worktree, "memory/review.md")
    const review = MemoryCurator.normalizeReview(yield* dependencies.fs.readFileStringSafe(reviewTarget))
    const captured = MemoryPromotion.pendingCapturedUpdates(review)
    const legacy = MemoryPromotion.pendingProposals(review)
    if (captured.length === 0 && legacy.length === 0) return 0

    const files: Record<string, string> = {}
    for (const file of MEMORY_FILES) {
      if (file === "memory/review.md") continue
      const content = yield* dependencies.fs.readFileStringSafe(ProjectMemory.absolutePath(input.worktree, file))
      if (content?.trim()) files[file] = content
    }
    const projectContext = yield* dependencies.fs.readFileStringSafe(ProjectContext.absolutePath(input.worktree))

    if (captured.length === 0) {
      return yield* processReview({
        sessionID: input.sessionID,
        worktree: input.worktree,
        review,
        triage: [],
        fs: dependencies.fs,
        events: dependencies.events,
        questions: dependencies.questions,
      })
    }

    const model = yield* resolveModel(input.session)
    const chunks: string[] = []
    let failed = false
    const ok = yield* dependencies.llm
      .stream(
        LLM.request({
          model,
          system: [{ type: "text", text: PROJECT_MEMORY_PROMOTION_PROMPT }],
          messages: [
            Message.user(
              buildPromotionPrompt({
                updates: captured,
                legacyProposals: legacy,
                files,
                projectContext,
              }),
            ),
          ],
          tools: [],
          generation: { maxTokens: 4_096 },
        }),
      )
      .pipe(
        Stream.runForEach((event) => {
          if (LLMEvent.is.providerError(event)) failed = true
          if (LLMEvent.is.textDelta(event)) chunks.push(event.text)
          return Effect.void
        }),
        Effect.as(true),
        Effect.catchTag("LLM.Error", () => Effect.succeed(false)),
      )

    const plan = ok && !failed ? MemoryPromotion.parsePromotionPlan(chunks.join("")) : MemoryPromotion.PromotionPlan.make({ updateRefs: [], ops: [] })
    return yield* processPromotion({
      sessionID: input.sessionID,
      worktree: input.worktree,
      review,
      plan,
      fs: dependencies.fs,
      events: dependencies.events,
    })
  })

  const reconcilePending = Effect.fn("MemoryReconcile.reconcilePending")(function* (input: {
    readonly sessionID: SessionSchema.ID
    readonly worktree: AbsolutePath
    readonly session?: SessionSchema.Info
  }) {
    const session = input.session ?? (yield* dependencies.store.get(input.sessionID))
    if (!session || session.parentID) return

    const review = MemoryCurator.normalizeReview(
      yield* dependencies.fs.readFileStringSafe(ProjectMemory.absolutePath(input.worktree, "memory/review.md")),
    )
    const remaining = MemoryPromotion.pendingReviewCount(review)
    if (remaining === 0) {
      yield* Effect.logDebug("project memory reconcile skipped", {
        sessionID: input.sessionID,
        reason: "no-pending-review",
      })
      return
    }

    yield* Effect.logInfo("project memory reconcile starting", {
      sessionID: input.sessionID,
      pending: remaining,
    })
    yield* dependencies.events.publish(SessionEvent.Maintenance.Started, {
      sessionID: input.sessionID,
      timestamp: yield* DateTime.now,
      phase: "project-memory-reconcile",
      label: PHASE_LABEL,
    })

    yield* Effect.gen(function* () {
      yield* reconcileOnce({
        sessionID: input.sessionID,
        worktree: input.worktree,
        session,
      })
    }).pipe(
      Effect.catch((cause) => Effect.logWarning("project memory reconcile failed", { cause })),
      Effect.ensuring(
        Effect.gen(function* () {
          yield* dependencies.events.publish(SessionEvent.Maintenance.Completed, {
            sessionID: input.sessionID,
            timestamp: yield* DateTime.now,
            phase: "project-memory-reconcile",
          })
        }),
      ),
    )
  })

  return { reconcilePending }
}
