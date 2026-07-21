export * as ProjectTasks from "./project-tasks"

import path from "path"
import { Effect, Layer, Schema } from "effect"
import { FSUtil } from "./fs-util"
import { Location } from "./location"
import { TASK_FILES, isTaskScaffoldOnly } from "./agent-project/task-template"
import { TASK_WORKFLOW_POLICY } from "./agent-project/task-policy"
import { SystemContext } from "./system-context/index"
import { SystemContextRegistry } from "./system-context/registry"

const AGENT_DIR = ".agent"

class File extends Schema.Class<File>("ProjectTasks.File")({
  path: Schema.String,
  content: Schema.String,
}) {}

const Files = Schema.Array(File)
const key = SystemContext.Key.make("core/project-tasks")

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
        update: (_previous, current) => `Project tasks have been updated.\n\n${render(current)}`,
        removed: () => "Previously loaded project tasks no longer apply.",
      })

    const observe = Effect.fn("ProjectTasks.observe")(function* () {
      const worktree = location.project.directory
      const paths = TASK_FILES.map((file) => absolutePath(worktree, file))
      const files = yield* Effect.forEach(
        paths,
        (target, index) =>
          Effect.gen(function* () {
            const file = TASK_FILES[index]!
            const content = yield* fs.readFileStringSafe(target)
            if (content === undefined) {
              if (yield* fs.existsSafe(target)) return "unavailable" as const
              return undefined
            }
            if (content.trim().length === 0) return undefined
            if (isTaskScaffoldOnly(file, content)) return undefined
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
  return [TASK_WORKFLOW_POLICY, ...files.map((file) => `Project tasks from: ${file.path}\n${file.content}`)].join(
    "\n\n",
  )
}
