import { describe, expect } from "bun:test"
import path from "path"
import { Effect, Layer } from "effect"
import { AgentProject } from "@opencode-ai/core/agent-project/scaffold"
import { MEMORY_TEMPLATES, LEGACY_MEMORY_TEMPLATES } from "@opencode-ai/core/agent-project/memory-template"
import { TASK_TEMPLATES } from "@opencode-ai/core/agent-project/task-template"
import { PROJECT_CONTEXT_TEMPLATE } from "@opencode-ai/core/agent-project/template"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Location } from "@opencode-ai/core/location"
import { ProjectV2 } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV2 } from "@opencode-ai/core/session"
import { SessionExecution } from "@opencode-ai/core/session/execution"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionStore } from "@opencode-ai/core/session/store"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const it = testEffect(Layer.empty)

const LAYOUT_DIRS = [
  "memory",
  "tasks",
  "tasks/completed",
  "sessions",
  "sessions/checkpoints",
  "evidence",
  "evidence/reports",
  "evidence/commands",
  "evidence/tests",
  "state",
] as const

const LAYOUT_FILES = [
  "project-context.md",
  "memory/decisions.md",
  "memory/conventions.md",
  "memory/commands.md",
  "memory/pitfalls.md",
  "memory/glossary.md",
  "memory/review.md",
  "tasks/active.md",
  "tasks/backlog.md",
  "sessions/current.md",
  "config.yaml",
] as const

function sessionInfo(input: {
  id?: SessionV2.ID
  projectID: ProjectV2.ID
  directory: string
  parentID?: SessionV2.ID
}) {
  const now = Date.now()
  return SessionV1.SessionInfo.make({
    id: input.id ?? SessionV2.ID.create(),
    slug: "test-slug",
    projectID: input.projectID,
    directory: input.directory,
    parentID: input.parentID,
    title: "test session",
    version: InstallationVersion,
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: now, updated: now },
  })
}

function agentRoot(worktree: string) {
  return path.join(worktree, ".agent")
}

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

function expectLayout(fs: FSUtil.Interface, root: string) {
  return Effect.gen(function* () {
    for (const dir of LAYOUT_DIRS) {
      expect(yield* fs.isDir(path.join(root, dir))).toBe(true)
    }
    for (const file of LAYOUT_FILES) {
      const target = path.join(root, file)
      expect(yield* fs.isFile(target)).toBe(true)
      if (file === "project-context.md") {
        expect(yield* fs.readFileString(target)).toBe(PROJECT_CONTEXT_TEMPLATE)
        continue
      }
      const memoryTemplate = MEMORY_TEMPLATES[file as keyof typeof MEMORY_TEMPLATES]
      if (memoryTemplate) {
        expect(yield* fs.readFileString(target)).toBe(memoryTemplate)
        continue
      }
      const taskTemplate = TASK_TEMPLATES[file as keyof typeof TASK_TEMPLATES]
      if (taskTemplate) {
        expect(yield* fs.readFileString(target)).toBe(taskTemplate)
        continue
      }
      expect(yield* fs.readFileString(target)).toBe("")
    }
  })
}

describe("AgentProject.scaffold", () => {
  it.live("creates .agent structure", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          const layer = FSUtil.defaultLayer
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* expectLayout(fs, root)
        }),
      ),
    ),
  )

  it.live("backfills empty project-context.md", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.ensureDir(root)
          yield* fs.writeFileString(path.join(root, "project-context.md"), "")
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          expect(yield* fs.readFileString(path.join(root, "project-context.md"))).toBe(PROJECT_CONTEXT_TEMPLATE)
        }),
      ),
    ),
  )

  it.live("backfills empty memory files", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.ensureDir(path.join(root, "memory"))
          yield* fs.writeFileString(path.join(root, "memory/conventions.md"), "   ")
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          expect(yield* fs.readFileString(path.join(root, "memory/conventions.md"))).toBe(
            MEMORY_TEMPLATES["memory/conventions.md"],
          )
        }),
      ),
    ),
  )

  it.live("migrates legacy example templates to skeletons", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.ensureDir(path.join(root, "memory"))
          yield* fs.writeFileString(
            path.join(root, "memory/review.md"),
            LEGACY_MEMORY_TEMPLATES["memory/review.md"],
          )
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          expect(yield* fs.readFileString(path.join(root, "memory/review.md"))).toBe(
            MEMORY_TEMPLATES["memory/review.md"],
          )
        }),
      ),
    ),
  )

  it.live("ensureForCreated scaffolds without FSUtil service", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          yield* AgentProject.ensureForCreated({
            info: sessionInfo({ projectID: ProjectV2.ID.make("prj_direct"), directory: tmp.path }),
            worktree,
          })
          expect(yield* Effect.promise(() => Bun.file(path.join(root, "project-context.md")).exists())).toBe(true)
          expect(yield* Effect.promise(() => Bun.file(path.join(root, "project-context.md")).text())).toBe(
            PROJECT_CONTEXT_TEMPLATE,
          )
          expect(yield* Effect.promise(() => Bun.file(path.join(root, "sessions/current.md")).exists())).toBe(true)
        }),
      ),
    ),
  )

  it.live("is idempotent and does not overwrite existing files", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          const layer = FSUtil.defaultLayer
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.writeFileString(path.join(root, "project-context.md"), "existing context")
          yield* fs.writeFileString(path.join(root, "memory/decisions.md"), "existing decision")
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          expect(yield* fs.readFileString(path.join(root, "project-context.md"))).toBe("existing context")
          expect(yield* fs.readFileString(path.join(root, "memory/decisions.md"))).toBe("existing decision")
          expect(yield* fs.readFileString(path.join(root, "tasks/active.md"))).toBe(TASK_TEMPLATES["tasks/active.md"])
        }),
      ),
    ),
  )

  it.live("upgrades partial old layout", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.ensureDir(path.join(root, "tasks"))
          yield* fs.ensureDir(path.join(root, "memory"))
          yield* fs.writeFileString(path.join(root, "project-context.md"), "legacy context")
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          expect(yield* fs.readFileString(path.join(root, "project-context.md"))).toBe("legacy context")
          expect(yield* fs.isFile(path.join(root, "sessions/current.md"))).toBe(true)
          expect(yield* fs.isFile(path.join(root, "config.yaml"))).toBe(true)
          expect(yield* fs.isDir(path.join(root, "evidence/reports"))).toBe(true)
        }),
      ),
    ),
  )

  it.live("upgrades empty .agent dir", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const root = agentRoot(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          yield* fs.ensureDir(root)
          yield* AgentProject.scaffold(worktree).pipe(Effect.provide(layer))
          yield* expectLayout(fs, root)
        }),
      ),
    ),
  )
})

describe("AgentProject listener", () => {
  it.live("scaffolds .agent on root session create", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const worktree = AbsolutePath.make(tmp.path)
        const projectID = ProjectV2.ID.make("prj_scaffold")
        return Effect.gen(function* () {
          const { db } = yield* Database.Service
          yield* db
            .insert(ProjectTable)
            .values({ id: projectID, worktree, vcs: "git", sandboxes: [] })
            .run()
            .pipe(Effect.orDie)
          const session = yield* SessionV2.Service
          yield* session.create({
            location: Location.Ref.make({ directory: worktree }),
          })
          const fs = yield* FSUtil.Service
          const root = agentRoot(tmp.path)
          expect(yield* fs.isDir(root)).toBe(true)
          expect(yield* fs.isFile(path.join(root, "sessions/current.md"))).toBe(true)
        }).pipe(Effect.provide(stack(worktree, projectID)))
      }),
    ),
  )

  it.live("skips child sessions", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const worktree = AbsolutePath.make(tmp.path)
        const projectID = ProjectV2.ID.make("prj_child")
        return Effect.gen(function* () {
          const events = yield* EventV2.Service
          const parentID = SessionV2.ID.create()
          const childID = SessionV2.ID.create()
          const now = Date.now()
          const { db } = yield* Database.Service
          yield* db
            .insert(ProjectTable)
            .values({ id: projectID, worktree, vcs: "git", sandboxes: [] })
            .run()
            .pipe(Effect.orDie)
          yield* db
            .insert(SessionTable)
            .values({
              id: parentID,
              project_id: projectID,
              slug: "parent",
              directory: worktree,
              title: "parent session",
              version: InstallationVersion,
              cost: 0,
              tokens_input: 0,
              tokens_output: 0,
              tokens_reasoning: 0,
              tokens_cache_read: 0,
              tokens_cache_write: 0,
              time_created: now,
              time_updated: now,
            })
            .run()
            .pipe(Effect.orDie)
          yield* events.publish(SessionV1.Event.Created, {
            sessionID: childID,
            info: sessionInfo({ id: childID, projectID, directory: tmp.path, parentID }),
          })
          const fs = yield* FSUtil.Service
          expect(yield* fs.existsSafe(agentRoot(tmp.path))).toBe(false)
        }).pipe(Effect.provide(stack(worktree, projectID)))
      }),
    ),
  )

  it.live("lazy backfills when .agent is missing", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) => {
        const worktree = AbsolutePath.make(tmp.path)
        const projectID = ProjectV2.ID.make("prj_backfill")
        const existingID = SessionV2.ID.create()
        return Effect.gen(function* () {
          const { db } = yield* Database.Service
          const now = Date.now()
          yield* db
            .insert(ProjectTable)
            .values({ id: projectID, worktree, vcs: "git", sandboxes: [] })
            .run()
            .pipe(Effect.orDie)
          yield* db
            .insert(SessionTable)
            .values({
              id: existingID,
              project_id: projectID,
              slug: "existing",
              directory: worktree,
              title: "existing session",
              version: InstallationVersion,
              cost: 0,
              tokens_input: 0,
              tokens_output: 0,
              tokens_reasoning: 0,
              tokens_cache_read: 0,
              tokens_cache_write: 0,
              time_created: now,
              time_updated: now,
            })
            .run()
            .pipe(Effect.orDie)
          const session = yield* SessionV2.Service
          yield* session.create({
            location: Location.Ref.make({ directory: worktree }),
          })
          const fs = yield* FSUtil.Service
          expect(yield* fs.isFile(path.join(agentRoot(tmp.path), "config.yaml"))).toBe(true)
        }).pipe(Effect.provide(stack(worktree, projectID)))
      }),
    ),
  )
})
