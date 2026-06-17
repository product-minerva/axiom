import { describe, expect, it as bunIt } from "bun:test"
import { Catalog } from "@opencode-ai/core/catalog"
import { AgentV2 } from "@opencode-ai/core/agent"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { EventTable } from "@opencode-ai/core/event/sql"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectContextCurator } from "@opencode-ai/core/agent-project/curator"
import { ProjectContext } from "@opencode-ai/core/project-context"
import { PROJECT_CONTEXT_TEMPLATE } from "@opencode-ai/core/agent-project/template"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { ProjectV2 } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { SessionV2 } from "@opencode-ai/core/session"
import { SessionEvent } from "@opencode-ai/core/session/event"
import { SessionExecution } from "@opencode-ai/core/session/execution"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { SessionRunnerModel } from "@opencode-ai/core/session/runner/model"
import { SessionStore } from "@opencode-ai/core/session/store"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { asc, eq } from "drizzle-orm"
import { Effect, Layer, Option, Stream } from "effect"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const test = testEffect(Layer.empty)

function stack(worktree: AbsolutePath, projectID: ProjectV2.ID) {
  const database = Database.layerFromPath(":memory:")
  const events = EventV2.layer.pipe(Layer.provide(database))
  const projects = Layer.succeed(
    ProjectV2.Service,
    ProjectV2.Service.of({
      resolve: () => Effect.succeed({ id: projectID, directory: worktree }),
      directories: () => Effect.succeed([]),
      commit: () => Effect.void,
    }),
  )
  const projector = SessionProjector.layer.pipe(Layer.provide(events), Layer.provide(database))
  const store = SessionStore.layer.pipe(Layer.provide(database))
  const sessions = SessionV2.layer.pipe(
    Layer.provide(events),
    Layer.provide(database),
    Layer.provide(store),
    Layer.provide(projects),
    Layer.provide(SessionExecution.noopLayer),
  )
  return Layer.mergeAll(database, events, FSUtil.defaultLayer, projects, projector, store, SessionExecution.noopLayer, sessions)
}

describe("ProjectContextCurator", () => {
  bunIt("serializes V1 session history for curation", () => {
    const history: SessionV1.WithParts[] = [
      {
        info: SessionV1.User.make({
          id: SessionV1.MessageID.make("msg_user"),
          sessionID: SessionV2.ID.make("ses_test"),
          role: "user",
          agent: "build",
          model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-4") },
          time: { created: Date.now() },
        }),
        parts: [
          {
            id: SessionV1.PartID.make("prt_user"),
            messageID: SessionV1.MessageID.make("msg_user"),
            sessionID: SessionV2.ID.make("ses_test"),
            type: "text",
            text: "Add auth middleware",
          },
        ],
      },
      {
        info: SessionV1.Assistant.make({
          id: SessionV1.MessageID.make("msg_asst"),
          sessionID: SessionV2.ID.make("ses_test"),
          role: "assistant",
          parentID: SessionV1.MessageID.make("msg_user"),
          agent: "build",
          mode: "build",
          modelID: ModelV2.ID.make("gpt-4"),
          providerID: ProviderV2.ID.make("openai"),
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
        }),
        parts: [
          {
            id: SessionV1.PartID.make("prt_asst"),
            messageID: SessionV1.MessageID.make("msg_asst"),
            sessionID: SessionV2.ID.make("ses_test"),
            type: "text",
            text: "I'll add the middleware.",
          },
        ],
      },
    ]
    expect(ProjectContextCurator.serializeV1(history)).toContain("[User]: Add auth middleware")
    expect(ProjectContextCurator.serializeV1(history)).toContain("[Assistant]: I'll add the middleware.")
  })

  bunIt("normalizes empty current content to the template", () => {
    expect(ProjectContextCurator.normalizeCurrent("")).toBe(PROJECT_CONTEXT_TEMPLATE)
    expect(ProjectContextCurator.normalizeCurrent("   ")).toBe(PROJECT_CONTEXT_TEMPLATE)
    expect(ProjectContextCurator.normalizeCurrent(undefined)).toBe(PROJECT_CONTEXT_TEMPLATE)
    expect(ProjectContextCurator.normalizeCurrent("existing")).toBe("existing")
  })

  const validOutput = `# Project Context

## What this project is
- A Next.js scaffold

## Architecture overview
- App router

## How to work in this repo
- Use bun

## Current important context
- Exploring project purpose

## Where deeper memory lives
- \`.agent/memory/\`
`

  test.live("applyUpdate writes valid output from empty starting state", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const target = ProjectContext.absolutePath(worktree)
          yield* fs.writeWithDirs(target, "")
          const current = ProjectContextCurator.normalizeCurrent("")
          const wrote = yield* ProjectContextCurator.applyUpdate({
            sessionID: SessionSchema.ID.make("ses_apply"),
            current,
            output: validOutput,
            target,
            fs,
          }).pipe(Effect.provide(layer))
          expect(wrote).toBe(true)
          expect(yield* fs.readFileString(target)).toBe(`${validOutput.trim()}\n`)
        }),
      ),
    ),
  )

  test.live("applyUpdate rejects too many current-context bullets", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const target = ProjectContext.absolutePath(worktree)
          const current = PROJECT_CONTEXT_TEMPLATE
          const bullets = Array.from({ length: 9 }, (_, i) => `- item ${i + 1}`).join("\n")
          const output = `# Project Context

## What this project is
- app

## Architecture overview
- stack

## How to work in this repo
- bun

## Current important context
${bullets}

## Where deeper memory lives
- \`.agent/memory/\`
`
          expect(
            yield* ProjectContextCurator.applyUpdate({
              sessionID: SessionSchema.ID.make("ses_many"),
              current,
              output,
              target,
              fs,
            }).pipe(Effect.provide(layer)),
          ).toBe(false)
        }),
      ),
    ),
  )

  bunIt("currentContextBullets parses the section", () => {
    const content = `## Current important context
- one
- two

## Where deeper memory lives
- pointers`
    expect(ProjectContextCurator.currentContextBullets(content)).toEqual(["- one", "- two"])
  })

  test.live("applyUpdate skips NO_UPDATE and invalid output", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const target = ProjectContext.absolutePath(worktree)
          yield* fs.writeWithDirs(target, PROJECT_CONTEXT_TEMPLATE)
          const current = PROJECT_CONTEXT_TEMPLATE
          expect(
            yield* ProjectContextCurator.applyUpdate({
              sessionID: SessionSchema.ID.make("ses_skip"),
              current,
              output: "NO_UPDATE",
              target,
              fs,
            }).pipe(Effect.provide(layer)),
          ).toBe(false)
          expect(
            yield* ProjectContextCurator.applyUpdate({
              sessionID: SessionSchema.ID.make("ses_skip"),
              current,
              output: "## Missing sections",
              target,
              fs,
            }).pipe(Effect.provide(layer)),
          ).toBe(false)
          expect(yield* fs.readFileString(target)).toBe(PROJECT_CONTEXT_TEMPLATE)
        }),
      ),
    ),
  )

  test.live("skips child sessions", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const worktree = AbsolutePath.make(tmp.path)
        const projectID = ProjectV2.ID.make("prj_curator_child")
        const llm = {
          prepare: () => Effect.die("unused"),
          stream: () => Stream.die("should not stream"),
          generate: () => Effect.die("unused"),
        }
        return Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db
            .insert(ProjectTable)
            .values({ id: projectID, worktree, vcs: "git", sandboxes: [] })
            .run()
            .pipe(Effect.orDie)
          const events = yield* EventV2.Service
          const store = yield* SessionStore.Service
          const fs = yield* FSUtil.Service
          const parentID = SessionV2.ID.create()
          const childID = SessionV2.ID.create()
          const now = Date.now()
          yield* events.publish(SessionV1.Event.Created, {
            sessionID: childID,
            info: SessionV1.SessionInfo.make({
              id: childID,
              slug: "child",
              projectID,
              directory: tmp.path,
              parentID,
              title: "child session",
              version: InstallationVersion,
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now, updated: now },
            }),
          })
          yield* fs.writeWithDirs(ProjectContext.absolutePath(worktree), PROJECT_CONTEXT_TEMPLATE)
          const curator = ProjectContextCurator.make({
            events,
            llm,
            store,
            agents: { get: () => Effect.succeed(undefined) } as unknown as AgentV2.Interface,
            models: { resolve: () => Effect.die("unused") } as unknown as SessionRunnerModel.Interface,
            catalog: {
              model: {
                get: () => Effect.die("unused"),
                small: () => Effect.succeed(Option.none()),
                all: () => Effect.succeed([]),
                available: () => Effect.succeed([]),
                default: () => Effect.succeed(Option.none()),
              },
            } as unknown as Catalog.Interface,
            fs,
          })
          yield* curator.maybeUpdate({ sessionID: childID, worktree })
          const rows = yield* db
            .select()
            .from(EventTable)
            .where(eq(EventTable.type, SessionEvent.Maintenance.Started.type))
            .orderBy(asc(EventTable.id))
            .all()
            .pipe(Effect.orDie)
          expect(rows).toHaveLength(0)
        }).pipe(Effect.provide(stack(worktree, projectID)))
      }),
    ),
  )
})
