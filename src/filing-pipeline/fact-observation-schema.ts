import { Schema } from "effect"

import { AccountingBasis, ExtractedFact, FactPeriod, FactScale, SourceReference, TemporalKind } from "./fact-schema.js"
import { resolveFactSemanticMapping } from "./fact-semantic-mapping.js"

export const FactConcept = Schema.Struct({
  canonicalName: Schema.String,
  taxonomyName: Schema.NullOr(Schema.String),
  ontology: Schema.NullOr(
    Schema.Struct({
      ontologyName: Schema.String,
      conceptId: Schema.String,
    }),
  ),
  rawMetricName: Schema.String,
})

export type FactConcept = typeof FactConcept.Type

export const MonetaryFactMeasure = Schema.Struct({
  kind: Schema.Literal("monetary"),
  amount: Schema.String,
  currency: Schema.NullOr(Schema.String),
  scale: Schema.NullOr(FactScale),
  semantics: Schema.String,
})

export const NumericFactMeasure = Schema.Struct({
  kind: Schema.Literal("numeric"),
  value: Schema.String,
  unit: Schema.NullOr(Schema.String),
  scale: Schema.NullOr(FactScale),
  semantics: Schema.String,
})

export const PercentageFactMeasure = Schema.Struct({
  kind: Schema.Literal("percentage"),
  value: Schema.String,
  semantics: Schema.String,
})

export const TextFactMeasure = Schema.Struct({
  kind: Schema.Literal("text"),
  value: Schema.String,
  semantics: Schema.String,
})

export const FactMeasure = Schema.Union([
  MonetaryFactMeasure,
  NumericFactMeasure,
  PercentageFactMeasure,
  TextFactMeasure,
])

export type FactMeasure = typeof FactMeasure.Type

export const FactContext = Schema.Struct({
  period: Schema.NullOr(FactPeriod),
  reportingEntity: Schema.NullOr(Schema.String),
  financialStatementAccount: Schema.NullOr(Schema.String),
  counterparty: Schema.NullOr(Schema.String),
  instrumentName: Schema.Null,
  holderName: Schema.Null,
  noteTopic: Schema.NullOr(Schema.String),
  statementSection: Schema.Null,
  rowLabel: Schema.NullOr(Schema.String),
  columnLabel: Schema.NullOr(Schema.String),
  tableId: Schema.NullOr(Schema.String),
  accountingBasis: AccountingBasis,
  temporalKind: TemporalKind,
})

export type FactContext = typeof FactContext.Type

export const FactProvenance = Schema.Struct({
  packetId: Schema.String,
  primaryRecordId: Schema.String,
  evidenceBlockIds: Schema.Array(Schema.String),
  sources: Schema.Array(SourceReference),
})

export type FactProvenance = typeof FactProvenance.Type

export const FactObservation = Schema.Struct({
  observationId: Schema.String,
  concept: FactConcept,
  measure: FactMeasure,
  context: FactContext,
  provenance: FactProvenance,
  confidence: Schema.Number,
})

export type FactObservation = typeof FactObservation.Type

const deriveTableId = (fact: ExtractedFact): string | null =>
  fact.primaryRecordId.startsWith("table-") ? fact.primaryRecordId : null

export const toFactObservation = (fact: ExtractedFact): FactObservation => {
  const mapping = resolveFactSemanticMapping(fact)

  return {
    observationId: fact.factId,
    concept: {
      canonicalName: mapping.conceptCanonicalName,
      taxonomyName: mapping.ontologyName,
      ontology:
        mapping.ontologyName === null
          ? null
          : {
              ontologyName: mapping.ontologyName,
              conceptId: mapping.conceptId,
            },
      rawMetricName: fact.metricName,
    },
    measure: (() => {
      switch (fact.value.kind) {
        case "money":
          return {
            kind: "monetary" as const,
            amount: fact.value.amount,
            currency: fact.value.currency,
            scale: fact.value.scale,
            semantics: mapping.measureSemantics,
          }
        case "number":
          return {
            kind: "numeric" as const,
            value: fact.value.value,
            unit: fact.value.unit,
            scale: fact.value.scale,
            semantics: mapping.measureSemantics,
          }
        case "percent":
          return {
            kind: "percentage" as const,
            value: fact.value.value,
            semantics: mapping.measureSemantics,
          }
        case "text":
          return {
            kind: "text" as const,
            value: fact.value.value,
            semantics: mapping.measureSemantics,
          }
      }
    })(),
    context: {
      period: fact.period,
      reportingEntity: fact.segmentName,
      financialStatementAccount: fact.financialStatementAccount,
      counterparty: fact.counterparty,
      instrumentName: null,
      holderName: null,
      noteTopic: fact.noteTopic,
      statementSection: null,
      rowLabel: fact.rowLabel,
      columnLabel: fact.columnLabel,
      tableId: deriveTableId(fact),
      accountingBasis: fact.accountingBasis,
      temporalKind: fact.temporalKind,
    },
    provenance: {
      packetId: fact.packetId,
      primaryRecordId: fact.primaryRecordId,
      evidenceBlockIds: [...fact.evidenceBlockIds],
      sources: [...fact.sources],
    },
    confidence: fact.confidence,
  }
}

export const toFactObservations = (facts: ReadonlyArray<ExtractedFact>): ReadonlyArray<FactObservation> => facts.map(toFactObservation)
