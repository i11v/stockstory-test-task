import { Schema } from "effect"

import type { ConsolidatedFiling } from "./consolidated-schema.js"
import { FactObservation, type FactMeasure } from "./fact-observation-schema.js"
import type { ManagementQuote } from "./fact-schema.js"

export const ReviewObservation = Schema.Struct({
  observationId: Schema.String,
  conceptDisplayName: Schema.String,
  conceptCanonicalName: Schema.String,
  conceptOntologyName: Schema.NullOr(Schema.String),
  conceptId: Schema.NullOr(Schema.String),
  rawMetricName: Schema.String,
  measureKind: Schema.String,
  measureSemantics: Schema.String,
  measureValue: Schema.String,
  periodLabel: Schema.NullOr(Schema.String),
  reportingEntity: Schema.NullOr(Schema.String),
  financialStatementAccount: Schema.NullOr(Schema.String),
  counterparty: Schema.NullOr(Schema.String),
  rowLabel: Schema.NullOr(Schema.String),
  columnLabel: Schema.NullOr(Schema.String),
  noteTopic: Schema.NullOr(Schema.String),
  tableId: Schema.NullOr(Schema.String),
  packetId: Schema.String,
  primaryRecordId: Schema.String,
  confidence: Schema.Number,
})

export type ReviewObservation = typeof ReviewObservation.Type

export const ReviewAcceptedFact = Schema.Struct({
  factKey: Schema.String,
  observation: ReviewObservation,
  contributingFactIds: Schema.Array(Schema.String),
})

export type ReviewAcceptedFact = typeof ReviewAcceptedFact.Type

export const ReviewConflict = Schema.Struct({
  conflictId: Schema.String,
  factKey: Schema.String,
  reason: Schema.String,
  candidates: Schema.Array(ReviewObservation),
})

export type ReviewConflict = typeof ReviewConflict.Type

export const ReviewManagementQuote = Schema.Struct({
  quoteId: Schema.String,
  quoteText: Schema.String,
  speakerName: Schema.NullOr(Schema.String),
  speakerRole: Schema.NullOr(Schema.String),
  topic: Schema.NullOr(Schema.String),
  packetId: Schema.String,
  primaryRecordId: Schema.String,
  confidence: Schema.Number,
})

export type ReviewManagementQuote = typeof ReviewManagementQuote.Type

export const FilingReview = Schema.Struct({
  filingId: Schema.String,
  managementQuotes: Schema.Array(ReviewManagementQuote),
  acceptedFacts: Schema.Array(ReviewAcceptedFact),
  conflicts: Schema.Array(ReviewConflict),
})

export type FilingReview = typeof FilingReview.Type

export const buildFilingReview = (consolidated: ConsolidatedFiling): FilingReview => ({
  filingId: consolidated.filingId,
  managementQuotes: consolidated.managementQuotes.map(toReviewManagementQuote),
  acceptedFacts: consolidated.facts.map((fact) => ({
    factKey: fact.factKey,
    observation: toReviewObservation(fact.observation),
    contributingFactIds: [...fact.contributingFactIds],
  })),
  conflicts: consolidated.conflicts.map((conflict) => ({
    conflictId: conflict.conflictId,
    factKey: conflict.factKey,
    reason: conflict.reason,
    candidates: conflict.candidateObservations.map(toReviewObservation),
  })),
})

const toReviewManagementQuote = (quote: ManagementQuote): ReviewManagementQuote => ({
  quoteId: quote.quoteId,
  quoteText: quote.quoteText,
  speakerName: quote.speakerName,
  speakerRole: quote.speakerRole,
  topic: quote.topic,
  packetId: quote.packetId,
  primaryRecordId: quote.primaryRecordId,
  confidence: quote.confidence,
})

const toReviewObservation = (observation: FactObservation): ReviewObservation => ({
  observationId: observation.observationId,
  conceptDisplayName: observation.concept.canonicalName,
  conceptCanonicalName: observation.concept.canonicalName,
  conceptOntologyName: observation.concept.ontology?.ontologyName ?? null,
  conceptId: observation.concept.ontology?.conceptId ?? null,
  rawMetricName: observation.concept.rawMetricName,
  measureKind: observation.measure.kind,
  measureSemantics: observation.measure.semantics,
  measureValue: formatMeasureValue(observation.measure),
  periodLabel: observation.context.period?.label ?? null,
  reportingEntity: observation.context.reportingEntity,
  financialStatementAccount: observation.context.financialStatementAccount,
  counterparty: observation.context.counterparty,
  rowLabel: observation.context.rowLabel,
  columnLabel: observation.context.columnLabel,
  noteTopic: observation.context.noteTopic,
  tableId: observation.context.tableId,
  packetId: observation.provenance.packetId,
  primaryRecordId: observation.provenance.primaryRecordId,
  confidence: observation.confidence,
})

const formatMeasureValue = (measure: FactMeasure): string => {
  switch (measure.kind) {
    case "monetary":
      return measure.amount
    case "numeric":
      return measure.value
    case "percentage":
      return measure.value
    case "text":
      return measure.value
  }
}
