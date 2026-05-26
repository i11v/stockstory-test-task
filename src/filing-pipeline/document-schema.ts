import { Schema } from "effect"

import { SourceReference } from "./fact-schema.js"

const NonNegativeNumber = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))

export const DocumentBlockKind = Schema.Literals([
  "heading",
  "paragraph",
  "list-item",
  "table",
])

export type DocumentBlockKind = typeof DocumentBlockKind.Type

export const DocumentBlock = Schema.Struct({
  blockId: Schema.String,
  kind: DocumentBlockKind,
  text: Schema.String,
  sources: Schema.Array(SourceReference),
})

export type DocumentBlock = typeof DocumentBlock.Type

export const FilingDocument = Schema.Struct({
  fileName: Schema.String,
  html: Schema.String,
  blocks: Schema.Array(DocumentBlock),
})

export type FilingDocument = typeof FilingDocument.Type

export const DocumentSegmentKind = Schema.Literals(["heading", "narrative", "table"])

export type DocumentSegmentKind = typeof DocumentSegmentKind.Type

export const DocumentSegment = Schema.Struct({
  segmentId: Schema.String,
  kind: DocumentSegmentKind,
  heading: Schema.NullOr(Schema.String),
  text: Schema.String,
  blockIds: Schema.Array(Schema.String),
  sources: Schema.Array(SourceReference),
})

export type DocumentSegment = typeof DocumentSegment.Type

export const DocumentMetrics = Schema.Struct({
  blockCount: NonNegativeNumber,
  segmentCount: NonNegativeNumber,
  tableSegmentCount: NonNegativeNumber,
  narrativeSegmentCount: NonNegativeNumber,
})

export type DocumentMetrics = typeof DocumentMetrics.Type
