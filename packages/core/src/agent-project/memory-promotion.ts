export * as MemoryPromotion from "./memory-promotion"

import { randomBytes } from "node:crypto"
import { Effect, Schema } from "effect"
import { FSUtil } from "../fs-util"
import { ProjectMemory } from "../project-memory"
import { AbsolutePath } from "../schema"
import {
  CAPTURED_UPDATES_SECTION,
  MEMORY_FILES,
  PROPOSED_MEMORY_SECTION,
  REVIEW_TEMPLATE,
  isScaffoldOnly,
} from "./memory-template"

export const ID = Schema.String.check(Schema.isStartsWith("mem_")).pipe(Schema.brand("MemoryProposal.ID"))
export type ID = typeof ID.Type

const FINAL_MEMORY_FILES = MEMORY_FILES.filter((file) => file !== "memory/review.md")

export class Proposal extends Schema.Class<Proposal>("MemoryPromotion.Proposal")({
  id: ID,
  fact: Schema.String,
  source: Schema.String,
  destination: Schema.String,
  status: Schema.Literals(["pending", "accepted", "rejected"]),
  block: Schema.String,
}) {}

export class CapturedUpdate extends Schema.Class<CapturedUpdate>("MemoryPromotion.CapturedUpdate")({
  id: ID,
  summary: Schema.String,
  evidence: Schema.String,
  hints: Schema.optional(Schema.String),
  block: Schema.String,
}) {}

export class SectionOperation extends Schema.Class<SectionOperation>("MemoryPromotion.SectionOperation")({
  file: Schema.String,
  operation: Schema.Literals(["append", "replace"]),
  heading: Schema.String,
  content: Schema.String,
  updateRef: Schema.optional(ID),
}) {}

export class PromotionPlan extends Schema.Class<PromotionPlan>("MemoryPromotion.PromotionPlan")({
  updateRefs: Schema.Array(ID),
  ops: Schema.Array(SectionOperation),
}) {}

export const Info = Schema.Struct({
  id: ID,
  fact: Schema.String,
  source: Schema.String,
  destination: Schema.String,
  status: Schema.Literals(["pending", "accepted", "rejected"]),
}).annotate({ identifier: "MemoryPromotion.Info" })
export type Info = typeof Info.Type

export const toInfo = (proposal: Proposal) =>
  Info.make({
    id: proposal.id,
    fact: proposal.fact,
    source: proposal.source,
    destination: proposal.destination,
    status: proposal.status,
  })

export const createId = () => ID.make(`mem_${randomBytes(8).toString("hex")}`)

const reviewSection = (review: string, marker: string) => {
  if (!review.includes(marker)) return ""
  const start = review.indexOf(marker) + marker.length
  const rest = review.slice(start)
  const next = rest.search(/\n## /)
  return (next === -1 ? rest : rest.slice(0, next)).trim()
}

const proposalSection = (review: string) => reviewSection(review, PROPOSED_MEMORY_SECTION)

const capturedSection = (review: string) => reviewSection(review, CAPTURED_UPDATES_SECTION)

const field = (block: string, name: string) => {
  const match = block.match(new RegExp(`(?:^|\\n)${name}:\\s*([\\s\\S]*?)(?=\\n[A-Z][a-zA-Z]*:|$)`))
  return match?.[1]?.trim()
}

const splitBlocks = (section: string, marker: string) =>
  section.includes(`${marker}:\n`)
    ? section.split(new RegExp(`\\n\\n(?=${marker}:\\n)`)).filter((block) => block.trim().startsWith(`${marker}:`))
    : section.split(new RegExp(`\\n\\n(?=${marker}:)`)).filter((block) => block.trim().startsWith(`${marker}:`))

export const parseCapturedUpdates = (review: string) => {
  const section = capturedSection(review)
  if (!section) return [] as CapturedUpdate[]
  return splitBlocks(section, "Update")
    .map((block) => {
      const raw = block.trim()
      const id = field(raw, "Id") ?? createId()
      const summary = field(raw, "Summary")
      const evidence = field(raw, "Evidence")
      const hints = field(raw, "Hints")
      if (!summary || !evidence) return undefined
      return CapturedUpdate.make({
        id: ID.make(id),
        summary,
        evidence,
        hints,
        block: serializeCapturedUpdate({ id, summary, evidence, hints }),
      })
    })
    .filter((update): update is CapturedUpdate => update !== undefined)
}

export const parseCaptureOutput = (output: string) => {
  const trimmed = output.trim()
  if (!trimmed || trimmed === "Updates: []") return [] as CapturedUpdate[]
  return splitBlocks(trimmed, "Update")
    .map((block) => {
      const raw = block.trim()
      const summary = field(raw, "Summary")
      const evidence = field(raw, "Evidence")
      const hints = field(raw, "Hints")
      if (!summary || !evidence) return undefined
      return CapturedUpdate.make({
        id: createId(),
        summary,
        evidence,
        hints,
        block: serializeCapturedUpdate({ summary, evidence, hints }),
      })
    })
    .filter((update): update is CapturedUpdate => update !== undefined)
}

export const serializeCapturedUpdate = (input: {
  id?: string
  summary: string
  evidence: string
  hints?: string
}) =>
  [
    "Update:",
    input.id ? `Id: ${input.id}` : "",
    `Summary: ${input.summary}`,
    `Evidence: ${input.evidence}`,
    input.hints?.trim() ? `Hints: ${input.hints.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n")

export const pendingCapturedUpdates = (review: string) => {
  const captured = parseCapturedUpdates(review)
  if (captured.length > 0) return captured
  if (!review.includes(PROPOSED_MEMORY_SECTION)) return captured
  const tail = review.slice(review.indexOf(PROPOSED_MEMORY_SECTION) + PROPOSED_MEMORY_SECTION.length).trim()
  if (!tail.includes("Update:")) return captured
  return parseCaptureOutput(tail)
}

export const parseProposals = (review: string) => {
  const section = proposalSection(review)
  if (!section) return [] as Proposal[]
  const blocks = section.includes("Id:\n")
    ? section.split(/\n\n(?=Id:\n)/).filter((block) => block.trim().startsWith("Id:"))
    : section.split(/\n\n(?=Fact:\n)/).filter((block) => block.trim().startsWith("Fact:"))
  return blocks
    .map((block) => {
      const raw = block.trim().startsWith("Id:") ? block.trim() : `Id:\n${createId()}\n${block.trim()}`
      const id = raw.match(/^Id:\n([\s\S]*?)(?=\nFact:\n)/)?.[1]?.trim()
      const fact = raw.match(/\nFact:\n([\s\S]*?)(?=\nSource:\n)/)?.[1]?.trim()
      const source = raw.match(/\nSource:\n([\s\S]*?)(?=\nSuggested destination:\n)/)?.[1]?.trim()
      const destination = raw
        .match(/\nSuggested destination:\n([\s\S]*?)(?=\nStatus:\n)/)?.[1]
        ?.trim()
        .replace(/^\.agent\//, "")
      const status = raw.match(/\nStatus:\n([\s\S]*?)$/)?.[1]?.trim()
      if (!id || !fact || !source || !destination || !status) return undefined
      if (!FINAL_MEMORY_FILES.includes(destination as (typeof FINAL_MEMORY_FILES)[number])) return undefined
      if (status !== "pending" && status !== "accepted" && status !== "rejected") return undefined
      return Proposal.make({
        id: ID.make(id),
        fact,
        source,
        destination,
        status,
        block: raw.trim(),
      })
    })
    .filter((proposal): proposal is Proposal => proposal !== undefined)
}

export const pendingProposals = (review: string) =>
  parseProposals(review).filter((proposal) => proposal.status === "pending")

export const pendingReviewCount = (review: string) =>
  pendingCapturedUpdates(review).length + pendingProposals(review).length

export const serializeProposal = (proposal: {
  id: string
  fact: string
  source: string
  destination: string
  status: string
}) =>
  [
    `Id:\n${proposal.id}`,
    `Fact:\n${proposal.fact}`,
    `Source:\n${proposal.source}`,
    `Suggested destination:\n${proposal.destination}`,
    `Status:\n${proposal.status}`,
  ].join("\n\n")

export const isDuplicateSummary = (summary: string, corpus: string) =>
  corpus.toLowerCase().includes(summary.trim().toLowerCase())

export const isDuplicateFact = (fact: string, corpus: string) =>
  corpus.toLowerCase().includes(fact.trim().toLowerCase())

const normalizeFile = (file: string) => file.trim().replace(/^\.agent\//, "")

const parseFileBlocks = (output: string) => {
  const plan = output.includes("Plan:") ? output.slice(output.indexOf("Plan:") + "Plan:".length) : output
  const chunks = plan.split(/\n(?=UpdateRef:|\nFile: )/).filter(Boolean)
  const ops: SectionOperation[] = []
  const updateRefs: ID[] = []
  let currentRef: ID | undefined

  for (const chunk of chunks) {
    const trimmed = chunk.trim()
    if (!trimmed) continue
    if (trimmed.startsWith("UpdateRef:")) {
      const id = trimmed.match(/^UpdateRef:\s*(\S+)/)?.[1]?.trim()
      if (id) {
        currentRef = ID.make(id)
        updateRefs.push(currentRef)
      }
      continue
    }
    if (!trimmed.startsWith("File:")) continue
    const file = normalizeFile(trimmed.match(/^File:\s*(\S+)/)?.[1] ?? "")
    if (!FINAL_MEMORY_FILES.includes(file as (typeof FINAL_MEMORY_FILES)[number])) continue
    const operation = trimmed.match(/\nOperation:\s*(append|replace)/i)?.[1]?.toLowerCase() as
      | "append"
      | "replace"
      | undefined
    const heading = trimmed.match(/\nHeading:\s*(.+)/)?.[1]?.trim()
    const content = trimmed.match(/\nContent:\n([\s\S]*)$/)?.[1]?.trim()
    if (!operation || !heading || !content?.startsWith("## ")) continue
    ops.push(
      SectionOperation.make({
        file,
        operation,
        heading,
        content,
        updateRef: currentRef,
      }),
    )
  }

  return PromotionPlan.make({
    updateRefs: [...new Set(updateRefs)],
    ops,
  })
}

export const parsePromotionPlan = (output: string) => parseFileBlocks(output.trim())

const headingFromFact = (fact: string) => {
  const line = fact.split("\n").find((part) => part.trim())?.trim() ?? fact.trim()
  return line.length > 80 ? `${line.slice(0, 77)}...` : line
}

const evidenceLines = (source: string) =>
  source
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (line.startsWith("- ") ? line : `- ${line}`))
    .join("\n")

const today = () => new Date().toISOString().slice(0, 10)

export const formatEntry = (proposal: Proposal) => {
  const heading = headingFromFact(proposal.fact)
  if (proposal.destination === "memory/decisions.md") {
    return `## ${heading}\nReason:\n${proposal.fact}\n\nEvidence:\n${evidenceLines(proposal.source)}\n\nLast verified:\n${today()}`
  }
  if (proposal.destination === "memory/conventions.md") return `## ${heading}\n${proposal.fact}`
  if (proposal.destination === "memory/commands.md") {
    const fenced = proposal.fact.includes("```") ? proposal.fact : `\`\`\`bash\n${proposal.fact}\n\`\`\``
    return `## ${heading}\n${fenced}`
  }
  if (proposal.destination === "memory/pitfalls.md") {
    const title = heading.toLowerCase().startsWith("do not") ? heading : `Do not ${heading.charAt(0).toLowerCase()}${heading.slice(1)}`
    return `## ${title}\n${proposal.source}`
  }
  return `## ${heading}\n${proposal.fact}`
}

const replaceSection = (content: string, heading: string, entry: string) => {
  const pattern = new RegExp(`## ${heading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n[\\s\\S]*?(?=\\n## |$)`)
  if (pattern.test(content)) return content.replace(pattern, `${entry}\n`)
  return `${content.trimEnd()}\n\n${entry}\n`
}

export const mergeSection = (destination: string, current: string, entry: string, replace: boolean) => {
  const heading = entry.match(/^## (.+)\n/)?.[1]
  if (!heading) return `${current.trimEnd()}\n\n${entry}\n`
  if (replace) return replaceSection(current, heading, entry)
  if (destination === "memory/pitfalls.md" && current.includes(`## ${heading}`)) return current
  if (current.includes(`## ${heading}\n`)) return replaceSection(current, heading, entry)
  return `${current.trimEnd()}\n\n${entry}\n`
}

export const detectConflict = (proposal: Proposal, destinationContent: string) => {
  const heading = headingFromFact(proposal.fact)
  const headings = [...destinationContent.matchAll(/^## (.+)$/gm)].map((match) => match[1]?.trim()).filter(Boolean)
  const existing = headings.find(
    (item) => item.toLowerCase() === heading.toLowerCase() || destinationContent.toLowerCase().includes(proposal.fact.slice(0, 40).toLowerCase()),
  )
  return existing ? { existingHeading: existing } : undefined
}

export const promote = Effect.fn("MemoryPromotion.promote")(function* (input: {
  proposal: Proposal
  worktree: AbsolutePath
  fs: FSUtil.Interface
  replace?: boolean
}) {
  const target = ProjectMemory.absolutePath(input.worktree, input.proposal.destination)
  const current = yield* input.fs.readFileStringSafe(target)
  const base = current?.trim() && !isScaffoldOnly(input.proposal.destination as (typeof FINAL_MEMORY_FILES)[number], current)
    ? current
    : `# ${input.proposal.destination.split("/")[1]?.replace(".md", "") ?? "Memory"}\n`
  const entry = formatEntry(input.proposal)
  const merged = mergeSection(input.proposal.destination, base, entry, input.replace === true)
  yield* input.fs.writeWithDirs(target, merged.endsWith("\n") ? merged : `${merged}\n`)
})

const capturedDestination = (hints: string | undefined) => {
  const hinted = hints?.split(",")[0]?.trim().replace(/^\.agent\//, "") ?? "memory/conventions.md"
  return FINAL_MEMORY_FILES.includes(hinted as (typeof FINAL_MEMORY_FILES)[number])
    ? hinted
    : "memory/conventions.md"
}

export const promoteCaptured = Effect.fn("MemoryPromotion.promoteCaptured")(function* (input: {
  update: CapturedUpdate
  worktree: AbsolutePath
  fs: FSUtil.Interface
}) {
  const destination = capturedDestination(input.update.hints)
  yield* promote({
    proposal: Proposal.make({
      id: input.update.id,
      fact: input.update.summary,
      source: input.update.evidence,
      destination,
      status: "accepted",
      block: input.update.block,
    }),
    worktree: input.worktree,
    fs: input.fs,
  })
})

export const applyPromotionPlan = Effect.fn("MemoryPromotion.applyPromotionPlan")(function* (input: {
  worktree: AbsolutePath
  plan: PromotionPlan
  fs: FSUtil.Interface
}) {
  if (input.plan.ops.length === 0) return { filesWritten: [] as string[], updateRefs: input.plan.updateRefs }

  const byFile = new Map<string, SectionOperation[]>()
  for (const op of input.plan.ops) {
    const list = byFile.get(op.file) ?? []
    list.push(op)
    byFile.set(op.file, list)
  }

  const filesWritten: string[] = []
  for (const [file, ops] of byFile) {
    const target = ProjectMemory.absolutePath(input.worktree, file)
    const current = yield* input.fs.readFileStringSafe(target)
    const base = current?.trim() && !isScaffoldOnly(file as (typeof FINAL_MEMORY_FILES)[number], current)
      ? current
      : `# ${file.split("/")[1]?.replace(".md", "") ?? "Memory"}\n`
    const merged = ops.reduce(
      (content, op) => mergeSection(file, content, op.content, op.operation === "replace"),
      base,
    )
    yield* input.fs.writeWithDirs(target, merged.endsWith("\n") ? merged : `${merged}\n`)
    filesWritten.push(file)
  }

  return { filesWritten, updateRefs: input.plan.updateRefs }
})

const compactSection = (review: string, marker: string, remainingBlocks: string[]) => {
  const header = review.includes(marker)
    ? review.slice(0, review.indexOf(marker) + marker.length)
    : `${REVIEW_TEMPLATE.trimEnd().includes(marker) ? REVIEW_TEMPLATE.trimEnd() : `${REVIEW_TEMPLATE.trimEnd()}\n\n${marker}`}`
  if (remainingBlocks.length === 0) return header
  return `${header}\n\n${remainingBlocks.join("\n\n")}\n`
}

export const compactReview = (review: string, resolved: ReadonlySet<ID>) => {
  const captured = parseCapturedUpdates(review).filter((update) => !resolved.has(update.id))
  const proposals = parseProposals(review).filter((proposal) => !resolved.has(proposal.id) && proposal.status === "pending")
  if (captured.length === 0 && proposals.length === 0) return `${REVIEW_TEMPLATE}`

  let next = review.includes(CAPTURED_UPDATES_SECTION)
    ? `${review.slice(0, review.indexOf(CAPTURED_UPDATES_SECTION) + CAPTURED_UPDATES_SECTION.length)}`
    : `${REVIEW_TEMPLATE.trimEnd()}\n\n${CAPTURED_UPDATES_SECTION}`

  if (captured.length > 0) next = `${next}\n\n${captured.map((update) => update.block).join("\n\n")}\n`
  else next = `${next}\n`

  if (proposals.length > 0) {
    const proposalHeader = next.includes(PROPOSED_MEMORY_SECTION)
      ? next.slice(0, next.indexOf(PROPOSED_MEMORY_SECTION) + PROPOSED_MEMORY_SECTION.length)
      : `${next.trimEnd()}\n\n${PROPOSED_MEMORY_SECTION}`
    return `${proposalHeader}\n\n${proposals.map((proposal) => proposal.block).join("\n\n")}\n`
  }

  if (!next.includes(PROPOSED_MEMORY_SECTION)) next = `${next.trimEnd()}\n\n${PROPOSED_MEMORY_SECTION}\n`
  return next
}

export const writeReview = Effect.fn("MemoryPromotion.writeReview")(function* (input: {
  worktree: AbsolutePath
  review: string
  resolved: ReadonlySet<ID>
  fs: FSUtil.Interface
}) {
  const target = ProjectMemory.absolutePath(input.worktree, "memory/review.md")
  yield* input.fs.writeWithDirs(target, compactReview(input.review, input.resolved))
})
