import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { REVIEW_TEMPLATE } from "@opencode-ai/core/agent-project/memory-template"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { testEffect } from "./lib/effect"
import { tmpdir } from "./fixture/tmpdir"

const it = testEffect(Layer.empty)

describe("MemoryPromotion", () => {
  test("serializeProposal includes id", () => {
    const block = MemoryPromotion.serializeProposal({
      id: "mem_test123",
      fact: "Use bun typecheck from package dirs.",
      source: "AGENTS.md",
      destination: "memory/conventions.md",
      status: "pending",
    })
    expect(block).toContain("Id:\nmem_test123")
    expect(block).toContain("Status:\npending")
  })

  test("compactReview resets to skeleton when empty", () => {
    const review = `${REVIEW_TEMPLATE}\n\n${MemoryPromotion.serializeProposal({
      id: "mem_a",
      fact: "fact",
      source: "source",
      destination: "memory/conventions.md",
      status: "pending",
    })}`
    const compacted = MemoryPromotion.compactReview(review, new Set([MemoryPromotion.ID.make("mem_a")]))
    expect(compacted.trim()).toBe(REVIEW_TEMPLATE.trim())
  })

  it.live("promote appends convention entry", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        Effect.gen(function* () {
          const worktree = AbsolutePath.make(tmp.path)
          const layer = FSUtil.defaultLayer
          const fs = yield* FSUtil.Service.pipe(Effect.provide(layer))
          const proposal = MemoryPromotion.Proposal.make({
            id: MemoryPromotion.createId(),
            fact: "Run tests from packages/opencode.",
            source: "CI failure at repo root.",
            destination: "memory/conventions.md",
            status: "pending",
            block: "",
          })
          yield* MemoryPromotion.promote({ proposal, worktree, fs }).pipe(Effect.provide(layer))
          const content = yield* fs.readFileString(ProjectMemory.absolutePath(worktree, "memory/conventions.md"))
          expect(content).toContain("Run tests from packages/opencode.")
        }),
      ),
    ),
  )
})
