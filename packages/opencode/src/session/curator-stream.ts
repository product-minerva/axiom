export * as SessionCuratorStream from "./curator-stream"

import { LLMEvent } from "@opencode-ai/llm"
import { Effect, Stream } from "effect"

export const collectText = (stream: Stream.Stream<LLMEvent, unknown>) =>
  Effect.gen(function* () {
    const chunks: string[] = []
    let failed = false
    yield* stream.pipe(
      Stream.runForEach((event) => {
        if (LLMEvent.is.providerError(event)) failed = true
        if (LLMEvent.is.textDelta(event)) chunks.push(event.text)
        return Effect.void
      }),
    )
    return { text: chunks.join(""), failed }
  })
