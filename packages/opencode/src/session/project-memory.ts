export * as SessionProjectMemory from "./project-memory"

import path from "path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { MemoryCurator } from "@opencode-ai/core/agent-project/memory-curator"
import {
  buildPromotionPrompt,
  processPromotion,
  processReview,
  PHASE_LABEL,
} from "@opencode-ai/core/agent-project/memory-reconcile"
import { PROJECT_MEMORY_PROMOTION_PROMPT } from "@opencode-ai/core/agent-project/memory-promotion-prompt"
import { PROJECT_MEMORY_AGENT_PROMPT } from "@opencode-ai/core/agent-project/memory-prompt"
import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { ProjectContextCurator } from "@opencode-ai/core/agent-project/curator"
import { AgentProject } from "@opencode-ai/core/agent-project/scaffold"
import { MEMORY_FILES } from "@opencode-ai/core/agent-project/memory-template"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceState } from "@/effect/instance-state"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectContext } from "@opencode-ai/core/project-context"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { SessionEvent } from "@opencode-ai/core/session/event"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { SessionCuratorStream } from "@/session/curator-stream"
import { SessionProjectCuratorLog } from "@/session/project-curator-log"
import { Session } from "./session"
import { SessionID } from "./schema"
import { Question } from "@/question"
import { QuestionV2 } from "@opencode-ai/core/question"
import * as DateTime from "effect/DateTime"
import { Context, Effect, Layer } from "effect"

export interface Interface {
  readonly maybeUpdate: (input: {
    sessionID: SessionID
    session: Session.Info
    history: readonly SessionV1.WithParts[]
  }) => Effect.Effect<void>
  readonly reconcilePending: (input: {
    sessionID: SessionID
    session: Session.Info
    history: readonly SessionV1.WithParts[]
  }) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionProjectMemory") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const fs = yield* FSUtil.Service
    const llm = yield* LLM.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service
    const question = yield* Question.Service

    const questions: QuestionV2.Interface = {
      ask: (input) =>
        question
          .ask({
            sessionID: input.sessionID as SessionID,
            questions: input.questions,
            tool: input.tool
              ? { messageID: input.tool.messageID as SessionID, callID: input.tool.callID }
              : undefined,
          })
          .pipe(Effect.mapError(() => new QuestionV2.RejectedError())),
      reply: (input) =>
        question
          .reply({ requestID: input.requestID as Question.ID, answers: input.answers })
          .pipe(Effect.mapError(() => new QuestionV2.NotFoundError({ requestID: input.requestID }))),
      reject: (requestID) =>
        question
          .reject(requestID as Question.ID)
          .pipe(Effect.mapError(() => new QuestionV2.NotFoundError({ requestID }))),
      list: () => Effect.succeed([]),
    }

    const maybeUpdate = Effect.fn("SessionProjectMemory.maybeUpdate")(function* (input: {
      sessionID: SessionID
      session: Session.Info
      history: readonly SessionV1.WithParts[]
    }) {
      if (input.session.parentID) {
        yield* SessionProjectCuratorLog.info("project memory curation skipped", {
          sessionID: input.sessionID,
          reason: "child-session",
        })
        return
      }
      const conversation = ProjectContextCurator.serializeV1(input.history)
      if (!conversation.trim()) {
        yield* SessionProjectCuratorLog.info("project memory curation skipped", {
          sessionID: input.sessionID,
          reason: "empty-conversation",
          messages: input.history.length,
        })
        return
      }

      const ctx = yield* InstanceState.context
      const worktree = AbsolutePath.make(ctx.worktree)
      yield* AgentProject.scaffold(worktree).pipe(Effect.provideService(FSUtil.Service, fs), Effect.ignore)

      const memory: Record<string, string> = {}
      let memoryCorpus = ""
      for (const file of MEMORY_FILES) {
        const target = ProjectMemory.absolutePath(worktree, file)
        const content = yield* fs.readFileStringSafe(target).pipe(Effect.orDie)
        if (content?.trim()) {
          memory[file] = content
          memoryCorpus += `${content}\n`
        }
      }

      const projectContext = yield* fs
        .readFileStringSafe(ProjectContext.absolutePath(worktree))
        .pipe(Effect.orDie)
      if (projectContext?.trim()) memoryCorpus += `${projectContext}\n`

      const reviewTarget = ProjectMemory.absolutePath(worktree, "memory/review.md")
      const review = MemoryCurator.normalizeReview(yield* fs.readFileStringSafe(reviewTarget).pipe(Effect.orDie))
      memoryCorpus += `${review}\n`
      const agentsMd = yield* fs.readFileStringSafe(path.join(FSUtil.resolve(worktree), "AGENTS.md")).pipe(Effect.orDie)

      yield* Effect.logDebug("project memory capture inputs", {
        sessionID: input.sessionID,
        memoryFiles: Object.keys(memory).filter((file) => file !== "memory/review.md"),
        projectContextChars: projectContext?.length ?? 0,
        reviewPending: MemoryPromotion.pendingReviewCount(review),
        conversationChars: conversation.length,
      })

      yield* SessionProjectCuratorLog.info("project memory curation starting", {
        sessionID: input.sessionID,
        worktree: FSUtil.resolve(worktree),
        reviewPending: MemoryPromotion.pendingReviewCount(review),
      })
      yield* events.publish(SessionEvent.Maintenance.Started, {
        sessionID: input.sessionID,
        timestamp: yield* DateTime.now,
        phase: "project-memory",
        label: MemoryCurator.PHASE_LABEL,
      })

      yield* Effect.gen(function* () {
        const ag = yield* agents.get("project-memory")
        if (!ag) {
          yield* SessionProjectCuratorLog.warn("project memory curation agent not found", { sessionID: input.sessionID })
          return
        }

        const lastUser = [...input.history]
          .reverse()
          .find((message): message is SessionV1.WithParts & { info: SessionV1.User } => message.info.role === "user")
        if (!lastUser) return

        const mdl = ag.model
          ? yield* provider.getModel(ag.model.providerID, ag.model.modelID)
          : ((yield* provider.getSmallModel(lastUser.info.model.providerID)) ??
            (yield* provider.getModel(lastUser.info.model.providerID, lastUser.info.model.modelID)))

        const { text, failed } = yield* SessionCuratorStream.collectText(
          llm.stream({
            agent: ag,
            user: lastUser.info,
            system: ag.prompt ? [ag.prompt] : [PROJECT_MEMORY_AGENT_PROMPT],
            small: true,
            tools: {},
            model: mdl,
            sessionID: input.session.id,
            retries: 2,
            messages: [
              {
                role: "user",
                content: MemoryCurator.buildCapturePrompt({
                  memory,
                  projectContext,
                  review,
                  sessionTitle: input.session.title,
                  agentsMd,
                  conversation,
                }),
              },
            ],
          }),
        )
        if (failed) {
          yield* SessionProjectCuratorLog.warn("project memory capture LLM failed", { sessionID: input.sessionID })
          return
        }

        const trimmed = text.trim()
        const updates = MemoryCurator.parseCaptureOutput(text)
        yield* Effect.logDebug("project memory capture output", {
          sessionID: input.sessionID,
          outputChars: trimmed.length,
          updateCount: updates.length,
          outputPreview: trimmed.slice(0, 160),
        })
        if (updates.length === 0) {
          yield* SessionProjectCuratorLog.info("project memory curation made no file change", {
            sessionID: input.sessionID,
            reason: "no-captures",
            outputLength: trimmed.length,
          })
          return
        }

        const wrote = yield* MemoryCurator.applyCaptureAppend({
          sessionID: SessionSchema.ID.make(input.sessionID),
          review,
          updates,
          target: reviewTarget,
          memoryCorpus,
          fs,
        }).pipe(Effect.orDie)
        if (wrote) {
          yield* SessionProjectCuratorLog.info("project memory curation captured updates", {
            sessionID: input.sessionID,
            captured: updates.length,
            reviewPending: MemoryPromotion.pendingReviewCount(nextReview),
          })
          const nextReview = MemoryCurator.normalizeReview(yield* fs.readFileStringSafe(reviewTarget).pipe(Effect.orDie))
          yield* events.publish(SessionEvent.MemoryReview.Updated, {
            sessionID: input.sessionID,
            timestamp: yield* DateTime.now,
            pending: MemoryPromotion.pendingReviewCount(nextReview),
            promoted: 0,
          })
          return
        }
        yield* SessionProjectCuratorLog.info("project memory curation made no file change", {
          sessionID: input.sessionID,
          reason: "duplicate-or-filtered",
          updates: updates.length,
        })
      }).pipe(
        Effect.catch((cause) => SessionProjectCuratorLog.warn("project memory curation failed", { cause })),
        Effect.ensuring(
          Effect.gen(function* () {
            yield* events.publish(SessionEvent.Maintenance.Completed, {
              sessionID: input.sessionID,
              timestamp: yield* DateTime.now,
              phase: "project-memory",
            })
          }),
        ),
      )
    })

    const reconcilePending = Effect.fn("SessionProjectMemory.reconcilePending")(function* (input: {
      sessionID: SessionID
      session: Session.Info
      history: readonly SessionV1.WithParts[]
    }) {
      if (input.session.parentID) return
      const ctx = yield* InstanceState.context
      const worktree = AbsolutePath.make(ctx.worktree)
      const reviewTarget = ProjectMemory.absolutePath(worktree, "memory/review.md")
      const review = MemoryCurator.normalizeReview(yield* fs.readFileStringSafe(reviewTarget).pipe(Effect.orDie))
      const captured = MemoryPromotion.pendingCapturedUpdates(review)
      const legacy = MemoryPromotion.pendingProposals(review)
      const pending = MemoryPromotion.pendingReviewCount(review)
      if (pending === 0) {
        yield* SessionProjectCuratorLog.info("project memory reconcile skipped", {
          sessionID: input.sessionID,
          reason: "no-pending-review",
        })
        return
      }

      yield* SessionProjectCuratorLog.info("project memory reconcile starting", {
        sessionID: input.sessionID,
        worktree: FSUtil.resolve(worktree),
        pending,
        captured: captured.length,
        legacy: legacy.length,
      })
      yield* events.publish(SessionEvent.Maintenance.Started, {
        sessionID: input.sessionID,
        timestamp: yield* DateTime.now,
        phase: "project-memory-reconcile",
        label: PHASE_LABEL,
      })

      yield* Effect.gen(function* () {
        if (captured.length === 0) {
          const remaining = yield* processReview({
            sessionID: SessionSchema.ID.make(input.sessionID),
            worktree,
            review,
            triage: [],
            fs,
            events,
            questions,
          })
          yield* SessionProjectCuratorLog.info("project memory reconcile finished", {
            sessionID: input.sessionID,
            path: "legacy-review",
            remaining,
          })
          return
        }

        const ag = yield* agents.get("project-memory")
        if (!ag) {
          yield* SessionProjectCuratorLog.warn("project memory reconcile agent not found, using captured-update fallback", {
            sessionID: input.sessionID,
          })
          const remaining = yield* processPromotion({
            sessionID: SessionSchema.ID.make(input.sessionID),
            worktree,
            review,
            plan: MemoryPromotion.PromotionPlan.make({ updateRefs: [], ops: [] }),
            fs,
            events,
          })
          yield* SessionProjectCuratorLog.info("project memory reconcile finished", {
            sessionID: input.sessionID,
            path: "captured-fallback",
            remaining,
          })
          return
        }
        const lastUser = [...input.history]
          .reverse()
          .find((message): message is SessionV1.WithParts & { info: SessionV1.User } => message.info.role === "user")
        if (!lastUser) {
          yield* SessionProjectCuratorLog.warn("project memory reconcile missing user message, using captured-update fallback", {
            sessionID: input.sessionID,
          })
          const remaining = yield* processPromotion({
            sessionID: SessionSchema.ID.make(input.sessionID),
            worktree,
            review,
            plan: MemoryPromotion.PromotionPlan.make({ updateRefs: [], ops: [] }),
            fs,
            events,
          })
          yield* SessionProjectCuratorLog.info("project memory reconcile finished", {
            sessionID: input.sessionID,
            path: "captured-fallback",
            remaining,
          })
          return
        }

        const files: Record<string, string> = {}
        for (const file of MEMORY_FILES) {
          if (file === "memory/review.md") continue
          const content = yield* fs.readFileStringSafe(ProjectMemory.absolutePath(worktree, file)).pipe(Effect.orDie)
          if (content?.trim()) files[file] = content
        }
        const projectContext = yield* fs
          .readFileStringSafe(ProjectContext.absolutePath(worktree))
          .pipe(Effect.orDie)

        const mdl = ag.model
          ? yield* provider.getModel(ag.model.providerID, ag.model.modelID)
          : ((yield* provider.getSmallModel(lastUser.info.model.providerID)) ??
            (yield* provider.getModel(lastUser.info.model.providerID, lastUser.info.model.modelID)))

        const promotionSystem = [
          ag.prompt ?? PROJECT_MEMORY_AGENT_PROMPT,
          PROJECT_MEMORY_PROMOTION_PROMPT,
        ]
        const { text, failed } = yield* SessionCuratorStream.collectText(
          llm.stream({
            agent: ag,
            user: lastUser.info,
            system: promotionSystem,
            small: true,
            tools: {},
            model: mdl,
            sessionID: input.session.id,
            retries: 2,
            messages: [
              {
                role: "user",
                content: buildPromotionPrompt({
                  updates: captured,
                  legacyProposals: legacy,
                  files,
                  projectContext,
                }),
              },
            ],
          }),
        )
        if (failed) {
          yield* SessionProjectCuratorLog.warn("project memory promotion LLM failed, using captured-update fallback", {
            sessionID: input.sessionID,
          })
        }

        const plan =
          failed || !text.trim()
            ? MemoryPromotion.PromotionPlan.make({ updateRefs: [], ops: [] })
            : MemoryPromotion.parsePromotionPlan(text)
        if (!failed && plan.ops.length === 0 && captured.length > 0) {
          yield* SessionProjectCuratorLog.warn("project memory promotion plan empty, using captured-update fallback", {
            sessionID: input.sessionID,
          })
        }
        const remaining = yield* processPromotion({
          sessionID: SessionSchema.ID.make(input.sessionID),
          worktree,
          review,
          plan,
          fs,
          events,
        })
        yield* SessionProjectCuratorLog.info("project memory reconcile finished", {
          sessionID: input.sessionID,
          path: "promotion-plan",
          planOps: plan.ops.length,
          remaining,
        })
      }).pipe(
        Effect.catch((cause) => SessionProjectCuratorLog.warn("project memory reconcile failed", { cause })),
        Effect.ensuring(
          Effect.gen(function* () {
            yield* events.publish(SessionEvent.Maintenance.Completed, {
              sessionID: input.sessionID,
              timestamp: yield* DateTime.now,
              phase: "project-memory-reconcile",
            })
          }),
        ),
      )
    })

    return Service.of({ maybeUpdate, reconcilePending })
  }),
)

export const node = LayerNode.make(layer, [
  EventV2Bridge.node,
  FSUtil.node,
  Agent.node,
  Provider.node,
  LLM.node,
  Question.node,
])
