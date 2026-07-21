export * as ProjectTasksCurator from "./task-curator"

import { randomBytes } from "node:crypto"
import { LLM, LLMEvent, Message, type LLMClientShape } from "@opencode-ai/llm"
import { join } from "path"
import { DateTime, Effect, Option, Stream } from "effect"
import { AgentV2 } from "../agent"
import { Catalog } from "../catalog"
import { EventV2 } from "../event"
import { FSUtil } from "../fs-util"
import { ProjectContext } from "../project-context"
import { ProjectMemory } from "../project-memory"
import { ProjectTasks } from "../project-tasks"
import { SessionCompaction } from "../session/compaction"
import { SessionEvent } from "../session/event"
import { SessionMessage } from "../session/message"
import { SessionRunnerModel } from "../session/runner/model"
import { SessionSchema } from "../session/schema"
import { SessionStore } from "../session/store"
import { AbsolutePath } from "../schema"
import { MEMORY_FILES } from "./memory-template"
import { MemoryPromotion } from "./memory-promotion"
import { AgentProject } from "./scaffold"
import {
  ACTIVE_SECTIONS,
  ACTIVE_TEMPLATE,
  ARCHIVE_SECTIONS,
  BACKLOG_TEMPLATE,
  isTaskScaffoldOnly,
} from "./task-template"
import { PROJECT_TASKS_AGENT_PROMPT } from "./task-prompt"

export const AGENT_ID = AgentV2.ID.make("project-tasks")
export const PHASE_LABEL = "Updating project tasks"
const MAX_AGENTS_MD_CHARS = 4_000
const MAX_ACTIVE_CHARS = 4_000
const MAX_BACKLOG_CHARS = 2_000
const MAX_ARCHIVE_CHARS = 8_000
const NO_UPDATE = "NO_UPDATE"
const NO_ARCHIVE = "NO_ARCHIVE"

type Dependencies = {
  readonly events: EventV2.Interface
  readonly llm: LLMClientShape
  readonly store: SessionStore.Interface
  readonly agents: AgentV2.Interface
  readonly models: SessionRunnerModel.Interface
  readonly catalog: Catalog.Interface
  readonly fs: FSUtil.Interface
}

export type ParsedOutput = {
  readonly active?: string
  readonly backlog?: string
  readonly archive?: string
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

export const normalizeActive = (raw: string | undefined) => (raw?.trim() ? raw : ACTIVE_TEMPLATE)

export const normalizeBacklog = (raw: string | undefined) => (raw?.trim() ? raw : BACKLOG_TEMPLATE)

export const isActiveScaffoldOnly = (content: string) => isTaskScaffoldOnly("tasks/active.md", content)

export const hasActiveSections = (content: string) => ACTIVE_SECTIONS.every((section) => content.includes(section))

export const ensureActiveSections = (content: string) => {
  if (hasActiveSections(content)) return content.trim()
  let result = content.trim()
  for (const section of ACTIVE_SECTIONS) {
    if (!result.includes(section)) result = `${result}\n\n${section}\n\n`
  }
  return result.trim()
}

export const hasArchiveSections = (content: string) => ARCHIVE_SECTIONS.every((section) => content.includes(section))

export const parseOutput = (output: string): ParsedOutput => {
  const active = parseBlock(output, "ACTIVE")
  const backlog = parseBlock(output, "BACKLOG")
  const archive = parseBlock(output, "ARCHIVE")
  return {
    ...(active && active !== NO_UPDATE ? { active } : {}),
    ...(backlog && backlog !== NO_UPDATE ? { backlog } : {}),
    ...(archive && archive !== NO_ARCHIVE ? { archive } : {}),
  }
}

export const buildPrompt = (input: {
  active: string
  backlog: string
  projectContext?: string
  memoryCorpus: string
  reviewPending: number
  sessionTitle: string
  agentsMd?: string
  conversation: string
}) =>
  [
    input.projectContext?.trim()
      ? `<project-context>\n${input.projectContext}\n</project-context>`
      : "",
    input.memoryCorpus.trim() ? `<project-memory>\n${input.memoryCorpus}\n</project-memory>` : "",
    input.reviewPending > 0
      ? `<memory-review>\n${input.reviewPending} update${input.reviewPending === 1 ? "" : "s"} pending review.\n</memory-review>`
      : "",
    `<tasks-active>\n${input.active}\n</tasks-active>`,
    `<tasks-backlog>\n${input.backlog}\n</tasks-backlog>`,
    `<session-title>\n${input.sessionTitle}\n</session-title>`,
    input.agentsMd ? `<agents-md>\n${input.agentsMd.slice(0, MAX_AGENTS_MD_CHARS)}\n</agents-md>` : "",
    `<session-history>\n${input.conversation}\n</session-history>`,
    "Update project task state from the session evidence above.",
    "When the session changed goals, progress, blockers, or backlog items, output full ACTIVE and/or BACKLOG documents.",
    "Output ACTIVE, BACKLOG, and ARCHIVE blocks.",
  ]
    .filter(Boolean)
    .join("\n\n")

export const archiveFilename = (goal: string) => {
  const date = new Date().toISOString().slice(0, 10)
  const id = `task_${randomBytes(8).toString("hex")}`
  const slug = goal
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "task"
  return `${date}-${id}-${slug}.md`
}

export const applyUpdate = Effect.fn("ProjectTasksCurator.applyUpdate")(function* (input: {
  sessionID: SessionSchema.ID
  active: string
  backlog: string
  parsed: ParsedOutput
  worktree: AbsolutePath
  fs: FSUtil.Interface
}) {
  let wrote = false

  if (input.parsed.active) {
    const active = ensureActiveSections(input.parsed.active)
    if (
      hasActiveSections(active) &&
      active.length <= MAX_ACTIVE_CHARS &&
      active !== input.active.trim() &&
      (isActiveScaffoldOnly(input.active) || active.length >= input.active.trim().length * 0.5)
    ) {
      yield* input.fs.writeWithDirs(ProjectTasks.absolutePath(input.worktree, "tasks/active.md"), `${active}\n`)
      wrote = true
    } else if (input.parsed.active) {
      yield* Effect.logWarning("project tasks curation produced invalid active output", {
        sessionID: input.sessionID,
        hasSections: hasActiveSections(active),
        length: active.length,
        unchanged: active === input.active.trim(),
      })
    }
  }

  if (input.parsed.backlog) {
    const backlog = input.parsed.backlog.trim()
    if (
      backlog.startsWith("# Backlog") &&
      backlog.length <= MAX_BACKLOG_CHARS &&
      backlog !== input.backlog.trim()
    ) {
      yield* input.fs.writeWithDirs(ProjectTasks.absolutePath(input.worktree, "tasks/backlog.md"), `${backlog}\n`)
      wrote = true
    } else if (input.parsed.backlog) {
      yield* Effect.logWarning("project tasks curation produced invalid backlog output", { sessionID: input.sessionID })
    }
  }

  if (input.parsed.archive) {
    const archive = input.parsed.archive.trim()
    if (!hasArchiveSections(archive) || archive.length > MAX_ARCHIVE_CHARS) {
      yield* Effect.logWarning("project tasks curation produced invalid archive output", { sessionID: input.sessionID })
      return wrote
    }
    const goal = archive.match(/## Goal\n([\s\S]*?)(?=\n## |$)/)?.[1]?.trim() ?? "task"
    const filename = archiveFilename(goal)
    yield* input.fs.writeWithDirs(
      join(ProjectTasks.absolutePath(input.worktree, "tasks/completed"), filename),
      `${archive}\n`,
    )
    yield* input.fs.writeWithDirs(ProjectTasks.absolutePath(input.worktree, "tasks/active.md"), ACTIVE_TEMPLATE)
    wrote = true
  }

  return wrote
})

export const make = (dependencies: Dependencies) => {
  const resolveModel = Effect.fn("ProjectTasksCurator.resolveModel")(function* (session: SessionSchema.Info) {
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

  const maybeUpdate = Effect.fn("ProjectTasksCurator.maybeUpdate")(function* (input: {
    readonly sessionID: SessionSchema.ID
    readonly worktree: AbsolutePath
    readonly conversation?: string
    readonly session?: SessionSchema.Info
  }) {
    const session = input.session ?? (yield* dependencies.store.get(input.sessionID))
    if (!session || session.parentID) {
      yield* Effect.logInfo("project tasks curation skipped", {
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
        yield* Effect.logInfo("project tasks curation skipped", {
          sessionID: input.sessionID,
          reason: "no-meaningful-work",
        })
        return
      }
    } else if (!input.conversation.trim()) {
      yield* Effect.logInfo("project tasks curation skipped", {
        sessionID: input.sessionID,
        reason: "empty-conversation",
      })
      return
    }

    yield* AgentProject.scaffold(input.worktree).pipe(
      Effect.provideService(FSUtil.Service, dependencies.fs),
      Effect.ignore,
    )

    const active = normalizeActive(
      yield* dependencies.fs.readFileStringSafe(ProjectTasks.absolutePath(input.worktree, "tasks/active.md")),
    )
    const backlog = normalizeBacklog(
      yield* dependencies.fs.readFileStringSafe(ProjectTasks.absolutePath(input.worktree, "tasks/backlog.md")),
    )
    const projectContext = yield* dependencies.fs.readFileStringSafe(
      ProjectContext.absolutePath(input.worktree),
    )
    let memoryCorpus = ""
    for (const file of MEMORY_FILES) {
      const content = yield* dependencies.fs.readFileStringSafe(ProjectMemory.absolutePath(input.worktree, file))
      if (content?.trim()) memoryCorpus += `${content}\n`
    }
    const review = yield* dependencies.fs.readFileStringSafe(
      ProjectMemory.absolutePath(input.worktree, "memory/review.md"),
    )
    const reviewPending = MemoryPromotion.pendingReviewCount(review ?? "")
    const agentsPath = join(FSUtil.resolve(input.worktree), "AGENTS.md")
    const agentsMd = yield* dependencies.fs.readFileStringSafe(agentsPath)
    const conversation =
      input.conversation ?? messages!.map(serialize).filter(Boolean).join("\n\n")
    if (!conversation.trim()) {
      yield* Effect.logInfo("project tasks curation skipped", {
        sessionID: input.sessionID,
        reason: "empty-serialized-conversation",
      })
      return
    }

    yield* Effect.logInfo("project tasks curation starting", { sessionID: input.sessionID })
    yield* dependencies.events.publish(SessionEvent.Maintenance.Started, {
      sessionID: input.sessionID,
      timestamp: yield* DateTime.now,
      phase: "project-tasks",
      label: PHASE_LABEL,
    })

    yield* Effect.gen(function* () {
      const curator = yield* dependencies.agents.get(AGENT_ID)
      const model = yield* resolveModel(session)
      const prompt = buildPrompt({
        active,
        backlog,
        projectContext,
        memoryCorpus,
        reviewPending,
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
            system: [{ type: "text", text: curator?.system ?? PROJECT_TASKS_AGENT_PROMPT }],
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
      const parsed = parseOutput(chunks.join(""))
      if (!parsed.active && !parsed.backlog && !parsed.archive) {
        yield* Effect.logInfo("project tasks curation made no file change", { sessionID: input.sessionID })
        return
      }
      const wrote = yield* applyUpdate({
        sessionID: input.sessionID,
        active,
        backlog,
        parsed,
        worktree: input.worktree,
        fs: dependencies.fs,
      })
      if (wrote) {
        yield* Effect.logInfo("project tasks curation updated files", { sessionID: input.sessionID })
      }
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* dependencies.events.publish(SessionEvent.Maintenance.Completed, {
            sessionID: input.sessionID,
            timestamp: yield* DateTime.now,
            phase: "project-tasks",
          })
        }),
      ),
    )
  })

  return { maybeUpdate }
}

function parseBlock(output: string, label: "ACTIVE" | "BACKLOG" | "ARCHIVE") {
  const pattern = new RegExp(`(?:^|\\n)${label}:\\s*\\n([\\s\\S]*?)(?=\\n(?:ACTIVE|BACKLOG|ARCHIVE):|$)`, "i")
  const match = output.match(pattern)
  if (!match?.[1]) return undefined
  return match[1].trim()
}
