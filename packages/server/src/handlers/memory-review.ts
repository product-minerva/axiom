import { MemoryCurator } from "@opencode-ai/core/agent-project/memory-curator"
import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Location } from "@opencode-ai/core/location"
import { ProjectMemory } from "@opencode-ai/core/project-memory"
import { Effect } from "effect"
import { HttpApiBuilder, HttpApiSchema } from "effect/unstable/httpapi"
import { Api } from "../api"

const readReview = Effect.fn("MemoryReviewHandler.readReview")(function* () {
  const location = yield* Location.Service
  const fs = yield* FSUtil.Service
  const target = ProjectMemory.absolutePath(location.project.directory, "memory/review.md")
  const review = MemoryCurator.normalizeReview(yield* fs.readFileStringSafe(target))
  return { review, worktree: location.project.directory, fs }
})

export const MemoryReviewHandler = HttpApiBuilder.group(Api, "server.memoryReview", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle(
        "session.memory.review.list",
        Effect.fn(function* () {
          const { review } = yield* readReview()
          return { data: MemoryPromotion.pendingProposals(review).map(MemoryPromotion.toInfo) }
        }),
      )
      .handle(
        "session.memory.review.accept",
        Effect.fn(function* (ctx) {
          const { review, worktree, fs } = yield* readReview()
          const proposal = MemoryPromotion.pendingProposals(review).find((item) => item.id === ctx.params.proposalID)
          if (!proposal) return HttpApiSchema.NoContent.make()
          yield* MemoryPromotion.promote({ proposal, worktree, fs })
          yield* MemoryPromotion.writeReview({
            worktree,
            review,
            resolved: new Set([proposal.id]),
            fs,
          })
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "session.memory.review.reject",
        Effect.fn(function* (ctx) {
          const { review, worktree, fs } = yield* readReview()
          const proposal = MemoryPromotion.pendingProposals(review).find((item) => item.id === ctx.params.proposalID)
          if (!proposal) return HttpApiSchema.NoContent.make()
          yield* MemoryPromotion.writeReview({
            worktree,
            review,
            resolved: new Set([proposal.id]),
            fs,
          })
          return HttpApiSchema.NoContent.make()
        }),
      )
      .handle(
        "session.memory.review.acceptAll",
        Effect.fn(function* () {
          const { review, worktree, fs } = yield* readReview()
          const pending = MemoryPromotion.pendingProposals(review)
          const resolved = new Set<MemoryPromotion.ID>()
          for (const proposal of pending) {
            yield* MemoryPromotion.promote({ proposal, worktree, fs })
            resolved.add(proposal.id)
          }
          yield* MemoryPromotion.writeReview({ worktree, review, resolved, fs })
          return HttpApiSchema.NoContent.make()
        }),
      )
  }),
)
