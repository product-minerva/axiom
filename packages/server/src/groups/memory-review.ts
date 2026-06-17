import { MemoryPromotion } from "@opencode-ai/core/agent-project/memory-promotion"
import { SessionV2 } from "@opencode-ai/core/session"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { SessionNotFoundError } from "../errors"
import { SessionLocationMiddleware } from "../middleware/session-location"

export const MemoryReviewGroup = HttpApiGroup.make("server.memoryReview")
  .add(
    HttpApiEndpoint.get("session.memory.review.list", "/api/session/:sessionID/memory/review", {
      params: { sessionID: SessionV2.ID },
      success: Schema.Struct({ data: Schema.Array(MemoryPromotion.Info) }),
      error: SessionNotFoundError,
    })
      .middleware(SessionLocationMiddleware)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.session.memory.review.list",
          summary: "List pending memory review proposals",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("session.memory.review.accept", "/api/session/:sessionID/memory/review/:proposalID/accept", {
      params: { sessionID: SessionV2.ID, proposalID: MemoryPromotion.ID },
      success: HttpApiSchema.NoContent,
      error: SessionNotFoundError,
    })
      .middleware(SessionLocationMiddleware)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.session.memory.review.accept",
          summary: "Accept a memory review proposal",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("session.memory.review.reject", "/api/session/:sessionID/memory/review/:proposalID/reject", {
      params: { sessionID: SessionV2.ID, proposalID: MemoryPromotion.ID },
      success: HttpApiSchema.NoContent,
      error: SessionNotFoundError,
    })
      .middleware(SessionLocationMiddleware)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.session.memory.review.reject",
          summary: "Reject a memory review proposal",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("session.memory.review.acceptAll", "/api/session/:sessionID/memory/review/accept-all", {
      params: { sessionID: SessionV2.ID },
      success: HttpApiSchema.NoContent,
      error: SessionNotFoundError,
    })
      .middleware(SessionLocationMiddleware)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.session.memory.review.acceptAll",
          summary: "Accept all pending memory review proposals",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({ title: "session memory review", description: "Project memory review acceptance routes." }),
  )
