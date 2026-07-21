export * as SessionProjectTasks from "./project-tasks"

import path from "path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProjectContextCurator } from "@opencode-ai/core/agent-project/curator"
import { ProjectTasksCurator } from "@opencode-ai/core/agent-project/task-curator"
import { PROJECT_TASKS_AGENT_PROMPT } from "@opencode-ai/core/agent-project/task-prompt"
import { AgentProject } from "@opencode-ai/core/agent-project/scaffold"
import { MEMORY_FILES } from "@opencode-ai/core/agent-project/memory-template"
import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceState } from "@/effect/instance-state"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectContext } from "@opencode-ai/core/project-context"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { ProjectTasks } from "@opencode-ai/core/project-tasks"
import { SessionEvent } from "@opencode-ai/core/session/event"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { SessionCuratorStream } from "@/session/curator-stream"
import { SessionProjectCuratorLog } from "@/session/project-curator-log"
import { Session } from "./session"
import { SessionID } from "./schema"
import * as DateTime from "effect/DateTime"
import { Context, Effect, Layer } from "effect"

export interface Interface {
  readonly maybeUpdate: (input: {
    sessionID: SessionID
    session: Session.Info
    history: readonly SessionV1.WithParts[]
  }) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionProjectTasks") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const fs = yield* FSUtil.Service
    const llm = yield* LLM.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service

    const maybeUpdate = Effect.fn("SessionProjectTasks.maybeUpdate")(function* (input: {
      sessionID: SessionID
      session: Session.Info
      history: readonly SessionV1.WithParts[]
    }) {
      if (input.session.parentID) {
        yield* SessionProjectCuratorLog.info("project tasks curation skipped", {
          sessionID: input.sessionID,
          reason: "child-session",
        })
        return
      }
      const conversation = ProjectContextCurator.serializeV1(input.history)
      if (!conversation.trim()) {
        yield* SessionProjectCuratorLog.info("project tasks curation skipped", {
          sessionID: input.sessionID,
          reason: "empty-conversation",
          messages: input.history.length,
        })
        return
      }

      const ctx = yield* InstanceState.context
      const worktree = AbsolutePath.make(ctx.worktree)
      yield* AgentProject.scaffold(worktree).pipe(Effect.provideService(FSUtil.Service, fs), Effect.ignore)

      const active = ProjectTasksCurator.normalizeActive(
        yield* fs.readFileStringSafe(ProjectTasks.absolutePath(worktree, "tasks/active.md")).pipe(Effect.orDie),
      )
      const backlog = ProjectTasksCurator.normalizeBacklog(
        yield* fs.readFileStringSafe(ProjectTasks.absolutePath(worktree, "tasks/backlog.md")).pipe(Effect.orDie),
      )
      const projectContext = yield* fs.readFileStringSafe(ProjectContext.absolutePath(worktree)).pipe(Effect.orDie)
      let memoryCorpus = ""
      for (const file of MEMORY_FILES) {
        const content = yield* fs.readFileStringSafe(ProjectMemory.absolutePath(worktree, file)).pipe(Effect.orDie)
        if (content?.trim()) memoryCorpus += `${content}\n`
      }
      const review = yield* fs
        .readFileStringSafe(ProjectMemory.absolutePath(worktree, "memory/review.md"))
        .pipe(Effect.orDie)
      const reviewPending = MemoryPromotion.pendingReviewCount(review ?? "")
      const agentsMd = yield* fs.readFileStringSafe(path.join(FSUtil.resolve(worktree), "AGENTS.md")).pipe(Effect.orDie)

      yield* SessionProjectCuratorLog.info("project tasks curation starting", {
        sessionID: input.sessionID,
        worktree: FSUtil.resolve(worktree),
        reviewPending,
      })
      yield* events.publish(SessionEvent.Maintenance.Started, {
        sessionID: input.sessionID,
        timestamp: yield* DateTime.now,
        phase: "project-tasks",
        label: ProjectTasksCurator.PHASE_LABEL,
      })

      yield* Effect.gen(function* () {
        const ag = yield* agents.get("project-tasks")
        if (!ag) {
          yield* SessionProjectCuratorLog.warn("project tasks curation agent not found", { sessionID: input.sessionID })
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
            system: ag.prompt ? [ag.prompt] : [PROJECT_TASKS_AGENT_PROMPT],
            small: true,
            tools: {},
            model: mdl,
            sessionID: input.session.id,
            retries: 2,
            messages: [
              {
                role: "user",
                content: ProjectTasksCurator.buildPrompt({
                  active,
                  backlog,
                  projectContext,
                  memoryCorpus,
                  reviewPending,
                  sessionTitle: input.session.title,
                  agentsMd,
                  conversation,
                }),
              },
            ],
          }),
        )
        if (failed) {
          yield* SessionProjectCuratorLog.warn("project tasks curation LLM failed", { sessionID: input.sessionID })
          return
        }

        const parsed = ProjectTasksCurator.parseOutput(text)
        if (!parsed.active && !parsed.backlog && !parsed.archive) {
          yield* SessionProjectCuratorLog.info("project tasks curation made no file change", { sessionID: input.sessionID })
          return
        }

        const wrote = yield* ProjectTasksCurator.applyUpdate({
          sessionID: SessionSchema.ID.make(input.sessionID),
          active,
          backlog,
          parsed,
          worktree,
          fs,
        }).pipe(Effect.orDie)
        if (wrote) {
          yield* SessionProjectCuratorLog.info("project tasks curation updated files", {
            sessionID: input.sessionID,
            active: Boolean(parsed.active),
            backlog: Boolean(parsed.backlog),
            archive: Boolean(parsed.archive),
          })
        }
      }).pipe(
        Effect.catch((cause) => SessionProjectCuratorLog.warn("project tasks curation failed", { cause })),
        Effect.ensuring(
          Effect.gen(function* () {
            yield* events.publish(SessionEvent.Maintenance.Completed, {
              sessionID: input.sessionID,
              timestamp: yield* DateTime.now,
              phase: "project-tasks",
            })
          }),
        ),
      )
    })

    return Service.of({ maybeUpdate })
  }),
)

export const node = LayerNode.make(layer, [
  EventV2Bridge.node,
  FSUtil.node,
  Agent.node,
  Provider.node,
  LLM.node,
])
