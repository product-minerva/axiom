export * as SessionProjectContext from "./project-context"

import path from "path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { ProjectContextCurator } from "@opencode-ai/core/agent-project/curator"
import { AgentProject } from "@opencode-ai/core/agent-project/scaffold"
import { EventV2Bridge } from "@/event-v2-bridge"
import { InstanceState } from "@/effect/instance-state"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectContext } from "@opencode-ai/core/project-context"
import { SessionEvent } from "@opencode-ai/core/session/event"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { Agent } from "@/agent/agent"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { SessionProjectCuratorLog } from "@/session/project-curator-log"
import { Session } from "./session"
import { SessionID } from "./schema"
import { LLMEvent } from "@opencode-ai/llm"
import * as DateTime from "effect/DateTime"
import * as Stream from "effect/Stream"
import { Context, Effect, Layer } from "effect"

export interface Interface {
  readonly maybeUpdate: (input: {
    sessionID: SessionID
    session: Session.Info
    history: readonly SessionV1.WithParts[]
  }) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionProjectContext") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const fs = yield* FSUtil.Service
    const llm = yield* LLM.Service
    const agents = yield* Agent.Service
    const provider = yield* Provider.Service

    const maybeUpdate = Effect.fn("SessionProjectContext.maybeUpdate")(function* (input: {
      sessionID: SessionID
      session: Session.Info
      history: readonly SessionV1.WithParts[]
    }) {
      if (input.session.parentID) {
        yield* SessionProjectCuratorLog.info("project context curation skipped", {
          sessionID: input.sessionID,
          reason: "child-session",
        })
        return
      }
      const conversation = ProjectContextCurator.serializeV1(input.history)
      if (!conversation.trim()) {
        yield* SessionProjectCuratorLog.info("project context curation skipped", {
          sessionID: input.sessionID,
          reason: "empty-conversation",
          messages: input.history.length,
        })
        return
      }

      const ctx = yield* InstanceState.context
      const worktree = AbsolutePath.make(ctx.worktree)
      yield* AgentProject.scaffold(worktree).pipe(Effect.provideService(FSUtil.Service, fs), Effect.ignore)

      const target = ProjectContext.absolutePath(worktree)
      const current = ProjectContextCurator.normalizeCurrent(yield* fs.readFileStringSafe(target).pipe(Effect.orDie))
      const agentsMd = yield* fs.readFileStringSafe(path.join(FSUtil.resolve(worktree), "AGENTS.md")).pipe(Effect.orDie)

      yield* SessionProjectCuratorLog.info("project context curation starting", {
        sessionID: input.sessionID,
        worktree: FSUtil.resolve(worktree),
      })
      yield* events.publish(SessionEvent.Maintenance.Started, {
        sessionID: input.sessionID,
        timestamp: yield* DateTime.now,
        phase: "project-context",
        label: ProjectContextCurator.PHASE_LABEL,
      })

      yield* Effect.gen(function* () {
        const ag = yield* agents.get("project-context")
        if (!ag) {
          yield* SessionProjectCuratorLog.warn("project context curation agent not found", { sessionID: input.sessionID })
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

        const text = yield* llm
          .stream({
            agent: ag,
            user: lastUser.info,
            system: [],
            small: true,
            tools: {},
            model: mdl,
            sessionID: input.session.id,
            retries: 2,
            messages: [
              {
                role: "user",
                content: ProjectContextCurator.buildPrompt({
                  current,
                  sessionTitle: input.session.title,
                  agentsMd,
                  conversation,
                }),
              },
            ],
          })
          .pipe(
            Stream.filter(LLMEvent.is.textDelta),
            Stream.map((event) => event.text),
            Stream.mkString,
            Effect.orDie,
          )

        yield* ProjectContextCurator.applyUpdate({
          sessionID: SessionSchema.ID.make(input.sessionID),
          current,
          output: text,
          target,
          fs,
        }).pipe(
          Effect.tap((wrote) =>
            wrote
              ? SessionProjectCuratorLog.info("project context curation wrote file", { sessionID: input.sessionID })
              : SessionProjectCuratorLog.info("project context curation made no file change", {
                  sessionID: input.sessionID,
                  outputLength: text.trim().length,
                }),
          ),
          Effect.orDie,
        )
      }).pipe(
        Effect.catch((cause) => SessionProjectCuratorLog.warn("project context curation failed", { cause })),
        Effect.ensuring(
          Effect.gen(function* () {
            yield* events.publish(SessionEvent.Maintenance.Completed, {
              sessionID: input.sessionID,
              timestamp: yield* DateTime.now,
              phase: "project-context",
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
