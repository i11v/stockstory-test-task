import { Schema } from "effect"

const NonNegativeNumber = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))

export const XPathSourceReference = Schema.Struct({
  type: Schema.Literal("xpath"),
  value: Schema.String,
})

export type XPathSourceReference = typeof XPathSourceReference.Type

export const OffsetRangeSourceReference = Schema.Struct({
  type: Schema.Literal("offset-range"),
  startOffset: NonNegativeNumber,
  endOffset: NonNegativeNumber,
})

export type OffsetRangeSourceReference = typeof OffsetRangeSourceReference.Type

export const SourceReference = Schema.Union([
  XPathSourceReference,
  OffsetRangeSourceReference,
])

export type SourceReference = typeof SourceReference.Type

export const ExtractedFact = Schema.Struct({
  factType: Schema.String,
  value: Schema.String,
  confidence: Schema.Number,
  sources: Schema.Array(SourceReference),
})

export type ExtractedFact = typeof ExtractedFact.Type

export const UsageMetrics = Schema.Struct({
  inputTokens: NonNegativeNumber,
  outputTokens: NonNegativeNumber,
  totalCostUsd: NonNegativeNumber,
})

export type UsageMetrics = typeof UsageMetrics.Type
