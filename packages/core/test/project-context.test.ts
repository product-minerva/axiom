import { describe, expect } from "bun:test"
import { Effect, Exit, Layer } from "effect"
import { Location } from "@opencode-ai/core/location"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { ProjectContext } from "@opencode-ai/core/project-context"
import { SystemContext } from "@opencode-ai/core/system-context"
import { SystemContextBuiltIns } from "@opencode-ai/core/system-context/builtins"
import { SystemContextRegistry } from "@opencode-ai/core/system-context/registry"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"

const directory = AbsolutePath.make(FSUtil.resolve("/repo/packages/core"))
const projectDirectory = AbsolutePath.make(FSUtil.resolve("/repo"))
const projectContextPath = ProjectContext.absolutePath(projectDirectory)
const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(
    location(
      { directory },
      { projectDirectory, vcs: { type: "git", store: AbsolutePath.make(FSUtil.resolve("/repo/.git")) } },
    ),
  ),
)

const projectContextFS = (content: string | undefined, exists = true) =>
  Layer.effect(
    FSUtil.Service,
    FSUtil.Service.pipe(
      Effect.map((fs) =>
        FSUtil.Service.of({
          ...fs,
          existsSafe: (path) => Effect.succeed(path === projectContextPath ? exists : false),
          readFileStringSafe: (path) => Effect.succeed(path === projectContextPath ? content : undefined),
        }),
      ),
    ),
  ).pipe(Layer.provide(FSUtil.defaultLayer))

const itMissing = testEffect(
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(projectContextFS(undefined, false)),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  ),
)
const itEmpty = testEffect(
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(projectContextFS("")),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  ),
)
const itPopulated = testEffect(
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(projectContextFS("## Current important context\n- auth refactor in progress")),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  ),
)
const itUnavailable = testEffect(
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(projectContextFS(undefined, true)),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  ),
)

describe("ProjectContext", () => {
  itMissing.effect("omits missing project context from baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).not.toContain("Project context from:")
    }),
  )

  itEmpty.effect("omits empty project context from baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).not.toContain("Project context from:")
    }),
  )

  itPopulated.effect("loads populated project context into baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).toContain("Project context from: .agent/project-context.md")
      expect(initialized.baseline).toContain("auth refactor in progress")
    }),
  )

  itUnavailable.effect("blocks baseline when project context is unavailable", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const exit = yield* SystemContext.initialize(yield* context.load()).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        expect(exit.cause.reasons[0]?.error).toBeInstanceOf(SystemContext.InitializationBlocked)
      }
    }),
  )
})
