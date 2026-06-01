import { Schema } from "effect"

import { DocumentMetrics } from "./document-schema.js"
import { FactObservation } from "./fact-observation-schema.js"
import { ExtractedFact, FiscalPeriod, ManagementQuote, UsageMetrics } from "./fact-schema.js"

export const ConsolidatedSemanticIdentity = Schema.Struct({
  conceptOntologyName: Schema.NullOr(Schema.String),
  conceptId: Schema.String,
  conceptDisplayName: Schema.String,
  conceptCanonicalName: Schema.String,
  measureSemantics: Schema.String,
})

export type ConsolidatedSemanticIdentity = typeof ConsolidatedSemanticIdentity.Type

export const ConsolidatedFact = Schema.Struct({
  factKey: Schema.String,
  semanticIdentity: ConsolidatedSemanticIdentity,
  fact: ExtractedFact,
  observation: FactObservation,
  contributingFactIds: Schema.Array(Schema.String),
})

export type ConsolidatedFact = typeof ConsolidatedFact.Type

export const FactConflict = Schema.Struct({
  conflictId: Schema.String,
  factKey: Schema.String,
  semanticIdentity: ConsolidatedSemanticIdentity,
  candidates: Schema.Array(ExtractedFact),
  candidateObservations: Schema.Array(FactObservation),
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
  managementQuotes: Schema.Array(ManagementQuote),
  facts: Schema.Array(ConsolidatedFact),
  conflicts: Schema.Array(FactConflict),
  candidateFacts: Schema.Array(ExtractedFact),
  candidateObservations: Schema.Array(FactObservation),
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
