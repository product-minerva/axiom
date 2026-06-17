export * as SessionMaintenanceStatus from "./maintenance-status"

import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionEvent } from "@opencode-ai/core/session/event"
import { Effect, Layer } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionStatus } from "./status"

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const status = yield* SessionStatus.Service

    const unsubscribe = yield* events.listen((event) =>
      Effect.gen(function* () {
        if (event.type === SessionEvent.Maintenance.Started.type) {
          const data = event.data as typeof SessionEvent.Maintenance.Started.data.Type
          yield* status.set(data.sessionID, { type: "busy", label: data.label })
          return
        }
        if (event.type === SessionEvent.Maintenance.Completed.type) {
          const data = event.data as typeof SessionEvent.Maintenance.Completed.data.Type
          yield* status.set(data.sessionID, { type: "idle" })
        }
      }),
    )
    yield* Effect.addFinalizer(() => unsubscribe)
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(EventV2Bridge.defaultLayer), Layer.provide(SessionStatus.defaultLayer))

export const node = LayerNode.make(layer, [EventV2Bridge.node, SessionStatus.node])
