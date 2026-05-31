import { Schema } from "effect"

import { DocumentMetrics } from "./document-schema.js"
import { ExtractedFact, FiscalPeriod, UsageMetrics } from "./fact-schema.js"

export const ConsolidatedFact = Schema.Struct({
  factKey: Schema.String,
  fact: ExtractedFact,
  contributingFactIds: Schema.Array(Schema.String),
})

export type ConsolidatedFact = typeof ConsolidatedFact.Type

export const FactConflict = Schema.Struct({
  conflictId: Schema.String,
  factKey: Schema.String,
  candidates: Schema.Array(ExtractedFact),
  reason: Schema.String,
})

export type FactConflict = typeof FactConflict.Type

export const ConsolidatedFilingCompany = Schema.Struct({
  companyKey: Schema.String,
  ticker: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
})

export type ConsolidatedFilingCompany = typeof ConsolidatedFilingCompany.Type

export const ConsolidatedFilingDescriptor = Schema.Struct({
  sourceFileName: Schema.String,
  fiscalYear: Schema.NullOr(Schema.Number),
  fiscalPeriod: Schema.NullOr(FiscalPeriod),
  documentTitle: Schema.NullOr(Schema.String),
})

export type ConsolidatedFilingDescriptor = typeof ConsolidatedFilingDescriptor.Type

export const ConsolidatedFilingProcessing = Schema.Struct({
  usage: UsageMetrics,
  documentMetrics: DocumentMetrics,
})

export type ConsolidatedFilingProcessing = typeof ConsolidatedFilingProcessing.Type

export const ConsolidatedFiling = Schema.Struct({
  filingId: Schema.String,
  company: ConsolidatedFilingCompany,
  filing: ConsolidatedFilingDescriptor,
  processing: ConsolidatedFilingProcessing,
  facts: Schema.Array(ConsolidatedFact),
  conflicts: Schema.Array(FactConflict),
  candidateFacts: Schema.Array(ExtractedFact),
})

export type ConsolidatedFiling = typeof ConsolidatedFiling.Type

export const FilingIdentity = Schema.Struct({
  filingId: Schema.String,
  companyKey: Schema.String,
  ticker: Schema.NullOr(Schema.String),
  fiscalYear: Schema.NullOr(Schema.Number),
  fiscalPeriod: Schema.NullOr(FiscalPeriod),
})

export type FilingIdentity = typeof FilingIdentity.Type
