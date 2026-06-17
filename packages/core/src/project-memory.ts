export * as ProjectMemory from "./project-memory"

import path from "path"
import { Effect, Layer, Schema } from "effect"
import { FSUtil } from "./fs-util"
import { Location } from "./location"
import { MEMORY_FILES, REVIEW_TEMPLATE, isScaffoldOnly } from "./agent-project/memory-template"
import { MEMORY_WORKFLOW_POLICY } from "./agent-project/memory-policy"
import { MemoryPromotion } from "./agent-project/memory-promotion"
import { SystemContext } from "./system-context/index"
import { SystemContextRegistry } from "./system-context/registry"

const AGENT_DIR = ".agent"

class File extends Schema.Class<File>("ProjectMemory.File")({
  path: Schema.String,
  content: Schema.String,
}) {}

const Files = Schema.Array(File)
const key = SystemContext.Key.make("core/project-memory")

export const relativePath = (file: string) => path.join(AGENT_DIR, file)

export const absolutePath = (worktree: string, file: string) =>
  path.join(FSUtil.resolve(worktree), relativePath(file))

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const location = yield* Location.Service
    const registry = yield* SystemContextRegistry.Service

    const source = (value: ReadonlyArray<File> | SystemContext.Unavailable) =>
      SystemContext.make({
        key,
        codec: Schema.toCodecJson(Files),
        load: Effect.succeed(value),
        baseline: render,
        update: (_previous, current) =>
          `Project memory has been updated.\n\n${render(current)}`,
        removed: () => "Previously loaded project memory no longer applies.",
      })

    const observe = Effect.fn("ProjectMemory.observe")(function* () {
      const worktree = location.project.directory
      const paths = MEMORY_FILES.map((file) => absolutePath(worktree, file))
      const files = yield* Effect.forEach(
        paths,
        (target, index) =>
          Effect.gen(function* () {
            const file = MEMORY_FILES[index]!
            const content = yield* fs.readFileStringSafe(target)
            if (content === undefined) {
              if (yield* fs.existsSafe(target)) return "unavailable" as const
              return undefined
            }
            if (content.trim().length === 0) return undefined
            if (file === "memory/review.md") {
              const review = content.trim() ? content : REVIEW_TEMPLATE
              const pending = MemoryPromotion.pendingReviewCount(review)
              if (pending === 0) return undefined
              return new File({
                path: relativePath(file),
                content: `${pending} update${pending === 1 ? "" : "s"} pending review — use the memory review dock or wait for post-session reconcile.`,
              })
            }
            if (isScaffoldOnly(file, content)) return undefined
            return new File({ path: relativePath(file), content })
          }),
        { concurrency: "unbounded" },
      )
      if (files.some((file) => file === "unavailable")) return SystemContext.unavailable
      return files.filter((file): file is File => file !== undefined)
    })

    yield* registry.register({
      key,
      load: observe().pipe(
        Effect.map((files) =>
          files === SystemContext.unavailable
            ? source(files)
            : files.length === 0
              ? SystemContext.empty
              : source(files),
        ),
        Effect.catch(() => Effect.succeed(source(SystemContext.unavailable))),
        Effect.catchDefect(() => Effect.succeed(source(SystemContext.unavailable))),
      ),
    })
  }),
)

function render(files: ReadonlyArray<File>) {
  return [
    MEMORY_WORKFLOW_POLICY,
    ...files.map((file) => `Project memory from: ${file.path}\n${file.content}`),
  ].join("\n\n")
}
