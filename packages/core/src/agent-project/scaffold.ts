export * as AgentProject from "./scaffold"

import path from "path"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { Effect } from "effect"
import { FSUtil } from "../fs-util"
import { AbsolutePath } from "../schema"
import { SessionV1 } from "../v1/session"
import { MEMORY_TEMPLATES, MEMORY_FILES, isMemoryFile, isScaffoldOnly } from "./memory-template"
import { PROJECT_CONTEXT_TEMPLATE } from "./template"
import { TASK_TEMPLATES, TASK_FILES, isTaskFile, isTaskScaffoldOnly } from "./task-template"

const AGENT_DIR = ".agent"
const PROJECT_CONTEXT_FILE = "project-context.md"

const DIRS = [
  "memory",
  "tasks/completed",
  "sessions/checkpoints",
  "evidence/reports",
  "evidence/commands",
  "evidence/tests",
  "state",
] as const

const FILE_CONTENT: Record<string, string> = {
  [PROJECT_CONTEXT_FILE]: PROJECT_CONTEXT_TEMPLATE,
  ...MEMORY_TEMPLATES,
  ...TASK_TEMPLATES,
}

const FILES = [
  PROJECT_CONTEXT_FILE,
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

function templateFor(file: string) {
  if (file === PROJECT_CONTEXT_FILE) return PROJECT_CONTEXT_TEMPLATE
  if (isMemoryFile(file)) return MEMORY_TEMPLATES[file]
  if (isTaskFile(file)) return TASK_TEMPLATES[file]
  return ""
}

function needsBackfill(file: string, content: string) {
  if (file === PROJECT_CONTEXT_FILE) return content.trim().length === 0
  if (isMemoryFile(file)) return isScaffoldOnly(file, content) || content.trim().length === 0
  if (isTaskFile(file)) return isTaskScaffoldOnly(file, content) || content.trim().length === 0
  return false
}

function ensureLayout(fs: FSUtil.Interface, worktree: AbsolutePath) {
  return Effect.gen(function* () {
    const root = path.join(FSUtil.resolve(worktree), AGENT_DIR)
    yield* Effect.forEach(DIRS, (dir) => fs.ensureDir(path.join(root, dir)), { discard: true })
    yield* Effect.forEach(
      FILES,
      (file) =>
        Effect.gen(function* () {
          const target = path.join(root, file)
          const template = templateFor(file)
          if (yield* fs.existsSafe(target)) {
            if (!template) return
            const content = yield* fs.readFileStringSafe(target)
            if (!needsBackfill(file, content ?? "")) return
            yield* fs.writeWithDirs(target, template)
            return
          }
          yield* fs.writeWithDirs(target, FILE_CONTENT[file] ?? "")
        }),
      { discard: true },
    )
  })
}

const ensureLayoutDirect = (worktree: AbsolutePath) =>
  Effect.gen(function* () {
    const root = path.join(FSUtil.resolve(worktree), AGENT_DIR)
    for (const dir of DIRS) {
      yield* Effect.promise(() => mkdir(path.join(root, dir), { recursive: true }))
    }
    for (const file of FILES) {
      const target = path.join(root, file)
      const template = templateFor(file)
      const existing = yield* Effect.promise(() =>
        readFile(target, "utf8").then(
          (content) => content,
          (cause: NodeJS.ErrnoException) => (cause.code === "ENOENT" ? undefined : Promise.reject(cause)),
        ),
      )
      if (existing !== undefined) {
        if (!template || !needsBackfill(file, existing)) continue
        yield* Effect.promise(() => writeFile(target, template))
        continue
      }
      yield* Effect.promise(() => writeFile(target, FILE_CONTENT[file] ?? ""))
    }
  })

export const scaffold = Effect.fn("AgentProject.scaffold")(function* (worktree: AbsolutePath) {
  const fs = yield* FSUtil.Service
  yield* ensureLayout(fs, worktree)
})

export const ensureForCreated = Effect.fn("AgentProject.ensureForCreated")(function* (input: {
  info: SessionV1.SessionInfo
  worktree: AbsolutePath
}) {
  if (input.info.parentID) return
  yield* ensureLayoutDirect(input.worktree).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("failed to scaffold .agent directory", { worktree: input.worktree, cause }),
    ),
  )
})
