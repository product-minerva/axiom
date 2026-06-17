export * as ProjectContext from "./project-context"

import path from "path"
import { Effect, Layer, Schema } from "effect"
import { FSUtil } from "./fs-util"
import { Location } from "./location"
import { SystemContext } from "./system-context/index"
import { SystemContextRegistry } from "./system-context/registry"

const AGENT_DIR = ".agent"
const FILE = "project-context.md"
const key = SystemContext.Key.make("core/project-context")

export const relativePath = path.join(AGENT_DIR, FILE)

export const absolutePath = (worktree: string) => path.join(FSUtil.resolve(worktree), relativePath)

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const location = yield* Location.Service
    const registry = yield* SystemContextRegistry.Service

    const source = (value: string | SystemContext.Unavailable) =>
      SystemContext.make({
        key,
        codec: Schema.toCodecJson(Schema.String),
        load: Effect.succeed(value),
        baseline: render,
        update: (_previous, current) => `Project context has been updated.\n\n${render(current)}`,
        removed: () => "Previously loaded project context no longer applies.",
      })

    const observe = Effect.fn("ProjectContext.observe")(function* () {
      const target = absolutePath(location.project.directory)
      const content = yield* fs.readFileStringSafe(target)
      if (content === undefined) {
        if (yield* fs.existsSafe(target)) return "unavailable" as const
        return "missing" as const
      }
      if (content.trim().length === 0) return "empty" as const
      return content
    })

    yield* registry.register({
      key,
      load: observe().pipe(
        Effect.map((result) =>
          result === "unavailable"
            ? source(SystemContext.unavailable)
            : result === "missing" || result === "empty"
              ? SystemContext.empty
              : source(result),
        ),
        Effect.catch(() => Effect.succeed(source(SystemContext.unavailable))),
        Effect.catchDefect(() => Effect.succeed(source(SystemContext.unavailable))),
      ),
    })
  }),
)

function render(content: string) {
  return `Project context from: ${relativePath}\n${content}`
}
