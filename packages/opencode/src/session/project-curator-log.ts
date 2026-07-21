export * as SessionProjectCuratorLog from "./project-curator-log"

import { Effect } from "effect"

const write = (message: string, extra?: Record<string, unknown>) => {
  const suffix = extra && Object.keys(extra).length > 0 ? ` ${JSON.stringify(extra)}` : ""
  process.stderr.write(`[project-curator] ${message}${suffix}\n`)
}

export const info = (message: string, extra?: Record<string, unknown>) =>
  Effect.gen(function* () {
    write(message, extra)
    yield* Effect.logInfo(message, extra ?? {})
  })

export const warn = (message: string, extra?: Record<string, unknown>) =>
  Effect.gen(function* () {
    write(message, extra)
    yield* Effect.logWarning(message, extra ?? {})
  })
