export * as ProjectContextCurator from "./curator"

import { LLM, LLMClient, LLMEvent, Message, type LLMClientShape } from "@opencode-ai/llm"
import { join } from "path"
import { DateTime, Effect, Option, Stream } from "effect"
import { AgentV2 } from "../agent"
import { PROJECT_CONTEXT_TEMPLATE } from "./template"
import { Catalog } from "../catalog"
import { EventV2 } from "../event"
import { FSUtil } from "../fs-util"
import { ProjectContext } from "../project-context"
import { SessionCompaction } from "../session/compaction"
import { SessionEvent } from "../session/event"
import { SessionMessage } from "../session/message"
import { SessionRunnerModel } from "../session/runner/model"
import { SessionSchema } from "../session/schema"
import { SessionStore } from "../session/store"
import { SessionV1 } from "../v1/session"
import { AbsolutePath } from "../schema"
import { AgentProject } from "./scaffold"

export const AGENT_ID = AgentV2.ID.make("project-context")
export const PHASE_LABEL = "Updating project context"
const MAX_AGENTS_MD_CHARS = 4_000
const MAX_OUTPUT_CHARS = 6_000
const NO_UPDATE = "NO_UPDATE"

const SECTIONS = [
  "## What this project is",
  "## Architecture overview",
  "## How to work in this repo",
  "## Current important context",
  "## Where deeper memory lives",
] as const

type Dependencies = {
  readonly events: EventV2.Interface
  readonly llm: LLMClientShape
  readonly store: SessionStore.Interface
  readonly agents: AgentV2.Interface
  readonly models: SessionRunnerModel.Interface
  readonly catalog: Catalog.Interface
  readonly fs: FSUtil.Interface
}

const serialize = (message: SessionMessage.Message) => {
  if (message.type === "user") return message.text.trim() ? `[User]: ${message.text}` : ""
  if (message.type === "assistant") {
    return message.content
      .flatMap((part) => {
        if (part.type === "text" && part.text.trim()) return [`[Assistant]: ${part.text}`]
        if (part.type === "tool" && part.state.status === "completed")
          return [`[Tool ${part.name}]: ${SessionCompaction.serializeToolContent(part.state.content).slice(0, 500)}`]
        return []
      })
      .join("\n")
  }
  return ""
}

const isTemplateOnly = (content: string) => content.trim() === PROJECT_CONTEXT_TEMPLATE.trim()

const MAX_CURRENT_CONTEXT_BULLETS = 8

const hasSections = (content: string) => SECTIONS.every((section) => content.includes(section))

export const currentContextBullets = (content: string) => {
  const match = content.match(/## Current important context\n([\s\S]*?)(?=\n## |$)/)
  if (!match?.[1]) return []
  return match[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
}

const hasMeaningfulWork = (messages: readonly SessionMessage.Message[]) =>
  messages.some((message) => message.type === "user" && message.text.trim().length > 0)

export const normalizeCurrent = (raw: string | undefined) => (raw?.trim() ? raw : PROJECT_CONTEXT_TEMPLATE)

export const buildPrompt = (input: {
  current: string
  sessionTitle: string
  agentsMd?: string
  conversation: string
}) =>
  [
    `<current-project-context>\n${input.current}\n</current-project-context>`,
    `<session-title>\n${input.sessionTitle}\n</session-title>`,
    input.agentsMd ? `<agents-md>\n${input.agentsMd.slice(0, MAX_AGENTS_MD_CHARS)}\n</agents-md>` : "",
    `<session-history>\n${input.conversation}\n</session-history>`,
    [
      "Update the project context front page from the session evidence above.",
      "Reconcile Current important context: replace superseded bullets, keep one bullet per topic, at most 8 bullets, current state only.",
    ].join(" "),
  ]
    .filter(Boolean)
    .join("\n\n")

export const applyUpdate = Effect.fn("ProjectContextCurator.applyUpdate")(function* (input: {
  sessionID: SessionSchema.ID
  current: string
  output: string
  target: string
  fs: FSUtil.Interface
}) {
  const output = input.output.trim()
  if (!output || output === NO_UPDATE) return false
  if (!hasSections(output) || output.length > MAX_OUTPUT_CHARS) {
    yield* Effect.logWarning("project context curation produced invalid output", { sessionID: input.sessionID })
    return false
  }
  if (currentContextBullets(output).length > MAX_CURRENT_CONTEXT_BULLETS) {
    yield* Effect.logWarning("project context curation has too many current-context bullets", {
      sessionID: input.sessionID,
      count: currentContextBullets(output).length,
    })
    return false
  }
  if (!isTemplateOnly(input.current) && output.length < input.current.length * 0.5) {
    yield* Effect.logWarning("project context curation shrank the document too aggressively", {
      sessionID: input.sessionID,
    })
    return false
  }
  if (output === input.current.trim()) return false
  yield* input.fs.writeWithDirs(input.target, `${output}\n`)
  return true
})

export const serializeV1 = (history: readonly SessionV1.WithParts[]) =>
  history
    .map((message) => {
      if (message.info.role === "user") {
        const text = message.parts
          .filter(
            (part): part is SessionV1.TextPart =>
              part.type === "text" &&
              !part.ignored &&
              !("synthetic" in part && part.synthetic) &&
              part.text.trim().length > 0,
          )
          .map((part) => part.text)
          .join("\n")
        return text.trim() ? `[User]: ${text}` : ""
      }
      if (message.info.role === "assistant") {
        return message.parts
          .flatMap((part) => {
            if (part.type === "text" && part.text.trim()) return [`[Assistant]: ${part.text}`]
            if (part.type === "tool" && part.state.status === "completed")
              return [`[Tool ${part.tool}]: ${part.state.output.slice(0, 500)}`]
            return []
          })
          .join("\n")
      }
      return ""
    })
    .filter(Boolean)
    .join("\n\n")

export const make = (dependencies: Dependencies) => {
  const resolveModel = Effect.fn("ProjectContextCurator.resolveModel")(function* (session: SessionSchema.Info) {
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

  const maybeUpdate = Effect.fn("ProjectContextCurator.maybeUpdate")(function* (input: {
    readonly sessionID: SessionSchema.ID
    readonly worktree: AbsolutePath
    readonly conversation?: string
    readonly session?: SessionSchema.Info
  }) {
    const session = input.session ?? (yield* dependencies.store.get(input.sessionID))
    if (!session || session.parentID) {
      yield* Effect.logInfo("project context curation skipped", {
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
      if (!messages || !hasMeaningfulWork(messages)) {
        yield* Effect.logInfo("project context curation skipped", {
          sessionID: input.sessionID,
          reason: "no-meaningful-work",
        })
        return
      }
    } else if (!input.conversation.trim()) {
      yield* Effect.logInfo("project context curation skipped", {
        sessionID: input.sessionID,
        reason: "empty-conversation",
      })
      return
    }

    yield* AgentProject.scaffold(input.worktree).pipe(Effect.ignore)

    const target = ProjectContext.absolutePath(input.worktree)
    const current = normalizeCurrent(yield* dependencies.fs.readFileStringSafe(target))
    const agentsPath = join(FSUtil.resolve(input.worktree), "AGENTS.md")
    const agentsMd = yield* dependencies.fs.readFileStringSafe(agentsPath)
    const conversation =
      input.conversation ?? messages!.map(serialize).filter(Boolean).join("\n\n")
    if (!conversation.trim()) {
      yield* Effect.logInfo("project context curation skipped", {
        sessionID: input.sessionID,
        reason: "empty-serialized-conversation",
      })
      return
    }

    yield* Effect.logInfo("project context curation starting", { sessionID: input.sessionID })
    yield* dependencies.events.publish(SessionEvent.Maintenance.Started, {
      sessionID: input.sessionID,
      timestamp: yield* DateTime.now,
      phase: "project-context",
      label: PHASE_LABEL,
    })

    yield* Effect.gen(function* () {
      const curator = yield* dependencies.agents.get(AGENT_ID)
      const model = yield* resolveModel(session)
      const prompt = buildPrompt({
        current,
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

      if (!ok || failed) return
      yield* applyUpdate({
        sessionID: input.sessionID,
        current,
        output: chunks.join(""),
        target,
        fs: dependencies.fs,
      })
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* dependencies.events.publish(SessionEvent.Maintenance.Completed, {
            sessionID: input.sessionID,
            timestamp: yield* DateTime.now,
            phase: "project-context",
          })
        }),
      ),
    )
  })

  return { maybeUpdate }
}
