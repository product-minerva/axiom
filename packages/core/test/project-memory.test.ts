import { describe, expect } from "bun:test"
import { Effect, Exit, Layer } from "effect"
import { Location } from "@opencode-ai/core/location"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { MEMORY_TEMPLATES, LEGACY_MEMORY_TEMPLATES } from "@opencode-ai/core/agent-project/memory-template"
import { MEMORY_WORKFLOW_POLICY } from "@opencode-ai/core/agent-project/memory-policy"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { SystemContext } from "@opencode-ai/core/system-context"
import { SystemContextBuiltIns } from "@opencode-ai/core/system-context/builtins"
import { SystemContextRegistry } from "@opencode-ai/core/system-context/registry"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"

const directory = AbsolutePath.make(FSUtil.resolve("/repo/packages/core"))
const projectDirectory = AbsolutePath.make(FSUtil.resolve("/repo"))
const conventionsPath = ProjectMemory.absolutePath(projectDirectory, "memory/conventions.md")
const decisionsPath = ProjectMemory.absolutePath(projectDirectory, "memory/decisions.md")

const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(
    location(
      { directory },
      { projectDirectory, vcs: { type: "git", store: AbsolutePath.make(FSUtil.resolve("/repo/.git")) } },
    ),
  ),
)

const memoryFS = (files: Record<string, string | undefined>, exists: Record<string, boolean> = {}) =>
  Layer.effect(
    FSUtil.Service,
    FSUtil.Service.pipe(
      Effect.map((fs) =>
        FSUtil.Service.of({
          ...fs,
          existsSafe: (target) =>
            Effect.succeed(exists[target] ?? (Object.hasOwn(files, target) ? files[target] !== undefined : false)),
          readFileStringSafe: (target) => Effect.succeed(files[target]),
        }),
      ),
    ),
  ).pipe(Layer.provide(FSUtil.defaultLayer))

const stack = (files: Record<string, string | undefined>, exists?: Record<string, boolean>) =>
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(memoryFS(files, exists)),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  )

const itMissing = testEffect(stack({}))
const itTemplateOnly = testEffect(
  stack({
    [conventionsPath]: MEMORY_TEMPLATES["memory/conventions.md"],
    [decisionsPath]: MEMORY_TEMPLATES["memory/decisions.md"],
  }),
)
const itPopulated = testEffect(
  stack({
    [conventionsPath]: "## API tests run from packages/api\nRun tests from the package directory.",
  }),
)
const memoryOnly = (files: Record<string, string | undefined>, exists: Record<string, boolean> = {}) =>
  ProjectMemory.layer.pipe(
    Layer.provideMerge(SystemContextRegistry.layer),
    Layer.provide(memoryFS(files, exists)),
    Layer.provide(locationLayer),
  )

const itLegacyTemplate = testEffect(
  memoryOnly({ [conventionsPath]: LEGACY_MEMORY_TEMPLATES["memory/conventions.md"] }),
)
const itUnavailable = testEffect(memoryOnly({ [conventionsPath]: undefined }, { [conventionsPath]: true }))

describe("ProjectMemory", () => {
  itMissing.effect("omits missing memory files from baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).not.toContain("Project memory from:")
    }),
  )

  itTemplateOnly.effect("omits template-only memory files from baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).not.toContain("Project memory from:")
    }),
  )

  itPopulated.effect("loads populated memory into baseline with workflow policy", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).toContain(MEMORY_WORKFLOW_POLICY)
      expect(initialized.baseline).toContain("Project memory from: .agent/memory/conventions.md")
      expect(initialized.baseline).toContain("Run tests from the package directory.")
    }),
  )

  itLegacyTemplate.effect("omits legacy example templates from baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).not.toContain("Project memory from:")
    }),
  )

  itUnavailable.effect("blocks baseline when a memory file is unavailable", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const loaded = yield* context.load()
      const exit = yield* SystemContext.initialize(loaded).pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
    }),
  )
})
