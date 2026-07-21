import { describe, expect } from "bun:test"
import { Effect, Exit, Layer } from "effect"
import { Location } from "@opencode-ai/core/location"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { ProjectTasks } from "@opencode-ai/core/project-tasks"
import { ACTIVE_TEMPLATE } from "@opencode-ai/core/agent-project/task-template"
import { SystemContext } from "@opencode-ai/core/system-context"
import { SystemContextBuiltIns } from "@opencode-ai/core/system-context/builtins"
import { SystemContextRegistry } from "@opencode-ai/core/system-context/registry"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"

const directory = AbsolutePath.make(FSUtil.resolve("/repo/packages/core"))
const projectDirectory = AbsolutePath.make(FSUtil.resolve("/repo"))
const activePath = ProjectTasks.absolutePath(projectDirectory, "tasks/active.md")
const backlogPath = ProjectTasks.absolutePath(projectDirectory, "tasks/backlog.md")
const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(
    location(
      { directory },
      { projectDirectory, vcs: { type: "git", store: AbsolutePath.make(FSUtil.resolve("/repo/.git")) } },
    ),
  ),
)

const projectTasksFS = (input: { active?: string; backlog?: string; activeExists?: boolean; backlogExists?: boolean }) =>
  Layer.effect(
    FSUtil.Service,
    FSUtil.Service.pipe(
      Effect.map((fs) =>
        FSUtil.Service.of({
          ...fs,
          existsSafe: (path) =>
            Effect.succeed(
              path === activePath
                ? (input.activeExists ?? true)
                : path === backlogPath
                  ? (input.backlogExists ?? true)
                  : false,
            ),
          readFileStringSafe: (path) =>
            Effect.succeed(
              path === activePath ? input.active : path === backlogPath ? input.backlog : undefined,
            ),
        }),
      ),
    ),
  ).pipe(Layer.provide(FSUtil.defaultLayer))

const itScaffold = testEffect(
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(projectTasksFS({ active: ACTIVE_TEMPLATE, backlog: "# Backlog\n" })),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  ),
)
const itPopulated = testEffect(
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(
      projectTasksFS({
        active: `# Active Work\n\n## Goal\nFix checkout timeout.\n\n## Status\nIn progress.\n\n## Completed\n\n## Current blocker\n\n## Next step\n`,
        backlog: "# Backlog\n\n- Add integration test.",
      }),
    ),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  ),
)
const itUnavailable = testEffect(
  SystemContextBuiltIns.locationLayer.pipe(
    Layer.provide(projectTasksFS({ active: undefined, activeExists: true })),
    Layer.provide(Global.layerWith({ config: "/global" })),
    Layer.provide(locationLayer),
  ),
)

describe("ProjectTasks", () => {
  itScaffold.effect("omits scaffold-only task files from baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).not.toContain("Project tasks from:")
    }),
  )

  itPopulated.effect("loads populated task files into baseline", () =>
    Effect.gen(function* () {
      const context = yield* SystemContextRegistry.Service
      const initialized = yield* SystemContext.initialize(yield* context.load())
      expect(initialized.baseline).toContain("Project tasks from: .agent/tasks/active.md")
      expect(initialized.baseline).toContain("Fix checkout timeout.")
      expect(initialized.baseline).toContain("Project tasks from: .agent/tasks/backlog.md")
      expect(initialized.baseline).toContain("Add integration test.")
    }),
  )

  itUnavailable.effect("blocks baseline when task files are unavailable", () =>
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
