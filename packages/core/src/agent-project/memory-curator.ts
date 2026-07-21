export * as MemoryCurator from "./memory-curator"

import { LLM, LLMEvent, Message, type LLMClientShape } from "@opencode-ai/llm"
import { join } from "path"
import { DateTime, Effect, Option, Stream } from "effect"
import { AgentV2 } from "../agent"
import { Catalog } from "../catalog"
import { EventV2 } from "../event"
import { FSUtil } from "../fs-util"
import { ProjectContext } from "../project-context"
import { ProjectMemory } from "../project-memory"
import { SessionCompaction } from "../session/compaction"
import { SessionEvent } from "../session/event"
import { SessionMessage } from "../session/message"
import { SessionRunnerModel } from "../session/runner/model"
import { SessionSchema } from "../session/schema"
import { SessionStore } from "../session/store"
import { AbsolutePath } from "../schema"
import { CAPTURED_UPDATES_SECTION, MEMORY_FILES, PROPOSED_MEMORY_SECTION, REVIEW_TEMPLATE } from "./memory-template"
import { AgentProject } from "./scaffold"
import { MemoryPromotion } from "./memory-promotion"

export const AGENT_ID = AgentV2.ID.make("project-memory")
export const PHASE_LABEL = "Updating project memory"
const MAX_AGENTS_MD_CHARS = 4_000
const MAX_OUTPUT_CHARS = 4_000

type Dependencies = {
  readonly events: EventV2.Interface
  readonly llm: LLMClientShape
  readonly store: SessionStore.Interface
  readonly agents: AgentV2.Interface
  readonly models: SessionRunnerModel.Interface
  readonly catalog: Catalog.Interface
  readonly fs: FSUtil.Interface
}

export const normalizeReview = (raw: string | undefined) => (raw?.trim() ? raw : REVIEW_TEMPLATE)

/** @deprecated Use parseCaptureOutput for capture LLM output. */
export const parseProposals = (output: string) => {
  const captured = parseCaptureOutput(output)
  if (captured.length > 0) {
    return captured.map((update) =>
      MemoryPromotion.Proposal.make({
        id: update.id,
        fact: update.summary,
        source: update.evidence,
        destination: update.hints?.split(",")[0]?.trim() ?? "memory/conventions.md",
        status: "pending",
        block: update.block,
      }),
    )
  }
  const review = output.includes(PROPOSED_MEMORY_SECTION)
    ? output
    : `${PROPOSED_MEMORY_SECTION}\n\n${output}`
  return MemoryPromotion.parseProposals(review).filter((proposal) => proposal.status === "pending")
}

export const parseCaptureOutput = (output: string) => MemoryPromotion.parseCaptureOutput(output)

export const pendingSummaries = (review: string) =>
  MemoryPromotion.pendingCapturedUpdates(review).map((update) => update.summary.toLowerCase())

export const isDuplicateSummary = (summary: string, corpus: string) =>
  MemoryPromotion.isDuplicateSummary(summary, corpus)

export const buildCapturePrompt = (input: {
  memory: Record<string, string>
  projectContext?: string
  review: string
  sessionTitle: string
  agentsMd?: string
  conversation: string
}) =>
  [
    input.projectContext?.trim()
      ? `<project-context>\n${input.projectContext}\n</project-context>`
      : "",
    "<project-memory>",
    ...MEMORY_FILES.filter((file) => file !== "memory/review.md").map((file) => {
      const content = input.memory[file]
      return content ? `<${file}>\n${content}\n</${file}>` : ""
    }).filter(Boolean),
    "</project-memory>",
    `<review-md>\n${input.review}\n</review-md>`,
    `<session-title>\n${input.sessionTitle}\n</session-title>`,
    input.agentsMd ? `<agents-md>\n${input.agentsMd.slice(0, MAX_AGENTS_MD_CHARS)}\n</agents-md>` : "",
    `<session-history>\n${input.conversation}\n</session-history>`,
    "Capture durable memory updates from the session evidence above that are not already captured.",
    "When the user states a durable workflow preference, capture it even if the session already updated code or config.",
    "Output Update blocks only, or nothing when there is nothing durable to capture.",
  ]
    .filter(Boolean)
    .join("\n\n")

/** @deprecated Use buildCapturePrompt. */
export const buildPrompt = buildCapturePrompt

export const applyCaptureAppend = Effect.fn("MemoryCurator.applyCaptureAppend")(function* (input: {
  sessionID: SessionSchema.ID
  review: string
  updates: ReturnType<typeof parseCaptureOutput>
  target: string
  memoryCorpus: string
  fs: FSUtil.Interface
}) {
  if (input.updates.length === 0) return false
  const pending = pendingSummaries(input.review)
  const accepted = input.updates.filter(
    (update) =>
      !pending.includes(update.summary.toLowerCase()) && !isDuplicateSummary(update.summary, input.memoryCorpus),
  )
  if (accepted.length === 0) {
    yield* Effect.logInfo("project memory curation skipped updates", {
      sessionID: input.sessionID,
      reason: "duplicate-summaries",
      skipped: input.updates.length,
    })
    return false
  }
  const appended = appendCapturedUpdates(
    input.review,
    accepted.map((update) =>
      MemoryPromotion.serializeCapturedUpdate({
        id: update.id,
        summary: update.summary,
        evidence: update.evidence,
        hints: update.hints,
      }),
    ),
  )
  if (appended.length > MAX_OUTPUT_CHARS * 4) {
    yield* Effect.logWarning("project memory curation produced too much review content", {
      sessionID: input.sessionID,
    })
    return false
  }
  yield* input.fs.writeWithDirs(input.target, appended)
  return true
})

/** @deprecated Use applyCaptureAppend. */
export const applyAppend = applyCaptureAppend

export const make = (dependencies: Dependencies) => {
  const resolveModel = Effect.fn("MemoryCurator.resolveModel")(function* (session: SessionSchema.Info) {
    const curator = yield* dependencies.agents.get(AGENT_ID)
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

  const maybeUpdate = Effect.fn("MemoryCurator.maybeUpdate")(function* (input: {
    readonly sessionID: SessionSchema.ID
    readonly worktree: AbsolutePath
    readonly conversation?: string
    readonly session?: SessionSchema.Info
  }) {
    const session = input.session ?? (yield* dependencies.store.get(input.sessionID))
    if (!session || session.parentID) {
      yield* Effect.logInfo("project memory curation skipped", {
        sessionID: input.sessionID,
        reason: !session ? "session-not-found" : "child-session",
      })
      return
    }
    const messages =
      input.conversation === undefined
        ? yield* dependencies.store.context(input.sessionID).pipe(Effect.orDie)
        : undefined
    if (input.conversation === undefined) {
      if (!messages?.some((message) => message.type === "user" && message.text.trim().length > 0)) {
        yield* Effect.logInfo("project memory curation skipped", {
          sessionID: input.sessionID,
          reason: "no-meaningful-work",
        })
        return
      }
    } else if (!input.conversation.trim()) {
      yield* Effect.logInfo("project memory curation skipped", {
        sessionID: input.sessionID,
        reason: "empty-conversation",
      })
      return
    }

    yield* AgentProject.scaffold(input.worktree).pipe(
      Effect.provideService(FSUtil.Service, dependencies.fs),
      Effect.ignore,
    )

    const memory: Record<string, string> = {}
    let memoryCorpus = ""
    for (const file of MEMORY_FILES) {
      const target = ProjectMemory.absolutePath(input.worktree, file)
      const content = yield* dependencies.fs.readFileStringSafe(target)
      if (content?.trim()) {
        memory[file] = content
        memoryCorpus += `${content}\n`
      }
    }

    const projectContextPath = ProjectContext.absolutePath(input.worktree)
    const projectContext = yield* dependencies.fs.readFileStringSafe(projectContextPath)
    if (projectContext?.trim()) memoryCorpus += `${projectContext}\n`

    const reviewTarget = ProjectMemory.absolutePath(input.worktree, "memory/review.md")
    const review = normalizeReview(yield* dependencies.fs.readFileStringSafe(reviewTarget))
    memoryCorpus += `${review}\n`
    const agentsPath = join(FSUtil.resolve(input.worktree), "AGENTS.md")
    const agentsMd = yield* dependencies.fs.readFileStringSafe(agentsPath)
    const conversation =
      input.conversation ??
      messages!
        .map((message) => {
          if (message.type === "user") return message.text.trim() ? `[User]: ${message.text}` : ""
          if (message.type === "assistant") {
            return message.content
              .flatMap((part) => {
                if (part.type === "text" && part.text.trim()) return [`[Assistant]: ${part.text}`]
                if (part.type === "tool" && part.state.status === "completed")
                  return [
                    `[Tool ${part.name}]: ${SessionCompaction.serializeToolContent(part.state.content).slice(0, 500)}`,
                  ]
                return []
              })
              .join("\n")
          }
          return ""
        })
        .filter(Boolean)
        .join("\n\n")
    if (!conversation.trim()) {
      yield* Effect.logInfo("project memory curation skipped", {
        sessionID: input.sessionID,
        reason: "empty-serialized-conversation",
      })
      return
    }

    yield* Effect.logDebug("project memory capture inputs", {
      sessionID: input.sessionID,
      memoryFiles: Object.keys(memory).filter((file) => file !== "memory/review.md"),
      projectContextChars: projectContext?.length ?? 0,
      reviewPending: MemoryPromotion.pendingReviewCount(review),
      conversationChars: conversation.length,
    })

    yield* Effect.logInfo("project memory curation starting", { sessionID: input.sessionID })
    yield* dependencies.events.publish(SessionEvent.Maintenance.Started, {
      sessionID: input.sessionID,
      timestamp: yield* DateTime.now,
      phase: "project-memory",
      label: PHASE_LABEL,
    })

    yield* Effect.gen(function* () {
      const curator = yield* dependencies.agents.get(AGENT_ID)
      const model = yield* resolveModel(session)
      const prompt = buildCapturePrompt({
        memory,
        projectContext,
        review,
        sessionTitle: session.title,
        agentsMd,
        conversation,
      })

      const chunks: string[] = []
      let failed = false
      const ok = yield* dependencies.llm
        .stream(
          LLM.request({
            model,
            system: curator?.system ? [{ type: "text", text: curator.system }] : [],
            messages: [Message.user(prompt)],
            tools: [],
            generation: { maxTokens: 2_048 },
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

      if (!ok || failed) return
      const output = chunks.join("").trim()
      const updates = parseCaptureOutput(output)
      yield* Effect.logDebug("project memory capture output", {
        sessionID: input.sessionID,
        outputChars: output.length,
        updateCount: updates.length,
        outputPreview: output.slice(0, 160),
      })
      if (updates.length === 0) {
        yield* Effect.logInfo("project memory curation made no file change", {
          sessionID: input.sessionID,
          reason: "no-captures",
          outputLength: output.length,
        })
        return
      }
      if (output.length > MAX_OUTPUT_CHARS) {
        yield* Effect.logWarning("project memory curation produced invalid output", { sessionID: input.sessionID })
        return
      }
      const wrote = yield* applyCaptureAppend({
        sessionID: input.sessionID,
        review,
        updates,
        target: reviewTarget,
        memoryCorpus,
        fs: dependencies.fs,
      })
      if (!wrote) return
      const nextReview = normalizeReview(yield* dependencies.fs.readFileStringSafe(reviewTarget))
      yield* dependencies.events.publish(SessionEvent.MemoryReview.Updated, {
        sessionID: input.sessionID,
        timestamp: yield* DateTime.now,
        pending: MemoryPromotion.pendingReviewCount(nextReview),
        promoted: 0,
      })
      yield* Effect.logInfo("project memory curation captured updates", {
        sessionID: input.sessionID,
        captured: updates.length,
      })
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* dependencies.events.publish(SessionEvent.Maintenance.Completed, {
            sessionID: input.sessionID,
            timestamp: yield* DateTime.now,
            phase: "project-memory",
          })
        }),
      ),
    )
  })

  return { maybeUpdate }
}

export const appendCapturedUpdates = (review: string, blocks: string[]) => {
  const updates = blocks.join("\n\n")
  if (!updates) return review.trimEnd()

  if (review.includes(PROPOSED_MEMORY_SECTION)) {
    const index = review.indexOf(PROPOSED_MEMORY_SECTION)
    const before = review.slice(0, index).trimEnd()
    const after = review.slice(index).trimStart()
    return `${before}\n\n${updates}\n\n${after}\n`
  }

  if (review.includes(CAPTURED_UPDATES_SECTION)) {
    return `${review.trimEnd()}\n\n${updates}\n`
  }

  return `${review.trimEnd()}\n\n${CAPTURED_UPDATES_SECTION}\n\n${updates}\n\n${PROPOSED_MEMORY_SECTION}\n`
}
