import { Schema } from "effect"

const NonNegativeNumber = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))

export const FactScale = Schema.Literals(["ones", "thousands", "millions", "billions"])

export type FactScale = typeof FactScale.Type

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

export const FactValue = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("money"),
    amount: Schema.String,
    currency: Schema.NullOr(Schema.String),
    scale: Schema.NullOr(FactScale),
  }),
  Schema.Struct({
    kind: Schema.Literal("number"),
    value: Schema.String,
    unit: Schema.NullOr(Schema.String),
    scale: Schema.NullOr(FactScale),
  }),
  Schema.Struct({
    kind: Schema.Literal("percent"),
    value: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("text"),
    value: Schema.String,
  }),
])

export type FactValue = typeof FactValue.Type

export const FiscalPeriod = Schema.Literals(["Q1", "Q2", "Q3", "Q4", "FY"])

export type FiscalPeriod = typeof FiscalPeriod.Type

export const FactPeriod = Schema.Struct({
  label: Schema.NullOr(Schema.String),
  fiscalPeriod: Schema.NullOr(FiscalPeriod),
  fiscalYear: Schema.NullOr(Schema.Number),
})

export type FactPeriod = typeof FactPeriod.Type

export const AccountingBasis = Schema.Literals(["gaap", "non-gaap", "unknown"])

export type AccountingBasis = typeof AccountingBasis.Type

export const TemporalKind = Schema.Literals(["actual", "guidance"])

export type TemporalKind = typeof TemporalKind.Type

export const ExtractedFactCandidate = Schema.Struct({
  factType: Schema.String,
  metricName: Schema.String,
  value: FactValue,
  period: Schema.NullOr(FactPeriod),
  segmentName: Schema.NullOr(Schema.String),
  financialStatementAccount: Schema.NullOr(Schema.String),
  counterparty: Schema.NullOr(Schema.String),
  rowLabel: Schema.NullOr(Schema.String),
  columnLabel: Schema.NullOr(Schema.String),
  noteTopic: Schema.NullOr(Schema.String),
  accountingBasis: AccountingBasis,
  temporalKind: TemporalKind,
  evidenceBlockIds: Schema.Array(Schema.String),
  confidence: Schema.Number,
})

export type ExtractedFactCandidate = typeof ExtractedFactCandidate.Type

export const NarrativeKind = Schema.Literals(["management-quote", "guidance", "risk"])

export type NarrativeKind = typeof NarrativeKind.Type

export const NarrativeTopic = Schema.Literals(["guidance", "risk", "results", "strategy"])

export type NarrativeTopic = typeof NarrativeTopic.Type

export const NarrativeItemCandidate = Schema.Struct({
  kind: NarrativeKind,
  text: Schema.String,
  speakerName: Schema.NullOr(Schema.String),
  speakerRole: Schema.NullOr(Schema.String),
  topic: Schema.NullOr(NarrativeTopic),
  confidence: NonNegativeNumber,
  evidenceBlockIds: Schema.Array(Schema.String),
})

export type NarrativeItemCandidate = typeof NarrativeItemCandidate.Type

export const PacketExtractionResponse = Schema.Struct({
  facts: Schema.Array(ExtractedFactCandidate),
  narrative: Schema.Array(NarrativeItemCandidate),
})

export type PacketExtractionResponse = typeof PacketExtractionResponse.Type

export const ExtractedFact = Schema.Struct({
  factId: Schema.String,
  packetId: Schema.String,
  primaryRecordId: Schema.String,
  factType: Schema.String,
  metricName: Schema.String,
  value: FactValue,
  period: Schema.NullOr(FactPeriod),
  segmentName: Schema.NullOr(Schema.String),
  financialStatementAccount: Schema.NullOr(Schema.String),
  counterparty: Schema.NullOr(Schema.String),
  rowLabel: Schema.NullOr(Schema.String),
  columnLabel: Schema.NullOr(Schema.String),
  noteTopic: Schema.NullOr(Schema.String),
  accountingBasis: AccountingBasis,
  temporalKind: TemporalKind,
  evidenceBlockIds: Schema.Array(Schema.String),
  confidence: Schema.Number,
  sources: Schema.Array(SourceReference),
})

export type ExtractedFact = typeof ExtractedFact.Type

export const NarrativeItem = Schema.Struct({
  narrativeId: Schema.String,
  packetId: Schema.String,
  primaryRecordId: Schema.String,
  kind: NarrativeKind,
  speakerName: Schema.NullOr(Schema.String),
  speakerRole: Schema.NullOr(Schema.String),
  text: Schema.String,
  topic: Schema.NullOr(Schema.String),
  confidence: NonNegativeNumber,
  evidenceBlockIds: Schema.Array(Schema.String),
  sources: Schema.Array(SourceReference),
})

export type NarrativeItem = typeof NarrativeItem.Type

export const UsageMetrics = Schema.Struct({
  inputTokens: NonNegativeNumber,
  outputTokens: NonNegativeNumber,
  totalCostUsd: NonNegativeNumber,
})

export type UsageMetrics = typeof UsageMetrics.Type

export const PacketExtractionRecord = Schema.Struct({
  packetId: Schema.String,
  facts: Schema.Array(ExtractedFact),
  narrative: Schema.Array(NarrativeItem),
  usage: UsageMetrics,
  usedFallback: Schema.Boolean,
  errorMessage: Schema.NullOr(Schema.String),
})

export type PacketExtractionRecord = typeof PacketExtractionRecord.Type
