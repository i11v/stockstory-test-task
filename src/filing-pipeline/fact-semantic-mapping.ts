import type { ExtractedFact } from "./fact-schema.js"

export type FactGroupingFamily =
  | "default"
  | "guidance"
  | "cash-flow-headline"
  | "headline-line-item"
  | "contextual-headline-line-item"
  | "marketable-security"

export type FactMeasureSemantics =
  | "balance"
  | "fair-value"
  | "carrying-value"
  | "ending-balance"
  | "growth-rate"
  | "guidance-range"
  | "profitability"
  | "cash-flow"
  | "other"

export type FactIdentityField =
  | "conceptOntologyName"
  | "conceptId"
  | "conceptCanonicalName"
  | "measureSemantics"
  | "rawMetricName"
  | "factType"
  | "metricName"
  | "periodLabel"
  | "fiscalPeriod"
  | "fiscalYear"
  | "segmentName"
  | "financialStatementAccount"
  | "counterparty"
  | "rowLabel"
  | "columnLabel"
  | "noteTopic"
  | "accountingBasis"
  | "temporalKind"

type FactSemanticMatch = {
  readonly factType?: string
  readonly factTypePrefix?: string
  readonly metricNames?: ReadonlyArray<string>
  readonly temporalKind?: ExtractedFact["temporalKind"]
}

const factOntologyName = "stockstory-fact-ontology-v2"

export type FactSemanticMapping = {
  readonly mappingId: string
  readonly match: FactSemanticMatch
  readonly family: FactGroupingFamily
  readonly ontologyName: string | null
  readonly conceptId: string
  readonly conceptCanonicalName: string
  readonly measureSemantics: FactMeasureSemantics
  readonly identityFields: ReadonlyArray<FactIdentityField>
}

const baseSemanticIdentityFields = [
  "conceptOntologyName",
  "conceptId",
  "measureSemantics",
  "periodLabel",
  "fiscalPeriod",
  "fiscalYear",
  "segmentName",
  "accountingBasis",
  "temporalKind",
] as const satisfies ReadonlyArray<FactIdentityField>

const baseLegacyIdentityFields = [
  "factType",
  "rawMetricName",
  "periodLabel",
  "fiscalPeriod",
  "fiscalYear",
  "segmentName",
  "accountingBasis",
  "temporalKind",
] as const satisfies ReadonlyArray<FactIdentityField>

const contextualHeadlineIdentityFields = [
  ...baseSemanticIdentityFields,
  "financialStatementAccount",
  "rowLabel",
  "columnLabel",
  "noteTopic",
] as const satisfies ReadonlyArray<FactIdentityField>

const marketableSecurityIdentityFields = [
  ...contextualHeadlineIdentityFields,
  "counterparty",
] as const satisfies ReadonlyArray<FactIdentityField>

export const factSemanticMappings: ReadonlyArray<FactSemanticMapping> = [
  {
    mappingId: "marketable-securities-fair-value",
    match: { factType: "marketable-securities-fair-value" },
    family: "marketable-security",
    ontologyName: factOntologyName,
    conceptId: "marketable-security",
    conceptCanonicalName: "marketable-security",
    measureSemantics: "fair-value",
    identityFields: marketableSecurityIdentityFields,
  },
  {
    mappingId: "marketable-securities-carrying-value",
    match: { factType: "marketable-securities-carrying-value" },
    family: "marketable-security",
    ontologyName: factOntologyName,
    conceptId: "marketable-security",
    conceptCanonicalName: "marketable-security",
    measureSemantics: "carrying-value",
    identityFields: marketableSecurityIdentityFields,
  },
  {
    mappingId: "marketable-securities-ending-balance",
    match: { factType: "marketable-securities-ending-balance" },
    family: "marketable-security",
    ontologyName: factOntologyName,
    conceptId: "marketable-security",
    conceptCanonicalName: "marketable-security",
    measureSemantics: "ending-balance",
    identityFields: marketableSecurityIdentityFields,
  },
  {
    mappingId: "marketable-securities-prefix",
    match: { factTypePrefix: "marketable-securities-" },
    family: "marketable-security",
    ontologyName: factOntologyName,
    conceptId: "marketable-security",
    conceptCanonicalName: "marketable-security",
    measureSemantics: "other",
    identityFields: marketableSecurityIdentityFields,
  },
  {
    mappingId: "total-equity",
    match: { factType: "total-equity" },
    family: "contextual-headline-line-item",
    ontologyName: factOntologyName,
    conceptId: "total-equity",
    conceptCanonicalName: "total-equity",
    measureSemantics: "balance",
    identityFields: contextualHeadlineIdentityFields,
  },
  {
    mappingId: "cash-and-cash-equivalents-end-of-period",
    match: { factType: "cash-and-cash-equivalents-end-of-period" },
    family: "cash-flow-headline",
    ontologyName: factOntologyName,
    conceptId: "cash-and-cash-equivalents",
    conceptCanonicalName: "cash-and-cash-equivalents",
    measureSemantics: "balance",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "net-cash-provided-by-operating-activities",
    match: { factType: "net-cash-provided-by-operating-activities" },
    family: "cash-flow-headline",
    ontologyName: factOntologyName,
    conceptId: "net-cash-provided-by-operating-activities",
    conceptCanonicalName: "net-cash-provided-by-operating-activities",
    measureSemantics: "cash-flow",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "net-cash-used-in-investing-activities",
    match: { factType: "net-cash-used-in-investing-activities" },
    family: "cash-flow-headline",
    ontologyName: factOntologyName,
    conceptId: "net-cash-used-in-investing-activities",
    conceptCanonicalName: "net-cash-used-in-investing-activities",
    measureSemantics: "cash-flow",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "net-cash-used-in-financing-activities",
    match: { factType: "net-cash-used-in-financing-activities" },
    family: "cash-flow-headline",
    ontologyName: factOntologyName,
    conceptId: "net-cash-used-in-financing-activities",
    conceptCanonicalName: "net-cash-used-in-financing-activities",
    measureSemantics: "cash-flow",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "revenue-guidance",
    match: { factType: "revenue-guidance", temporalKind: "guidance" },
    family: "guidance",
    ontologyName: factOntologyName,
    conceptId: "revenue",
    conceptCanonicalName: "revenue",
    measureSemantics: "guidance-range",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "income-from-operations-guidance",
    match: { factType: "income-from-operations-guidance", temporalKind: "guidance" },
    family: "guidance",
    ontologyName: factOntologyName,
    conceptId: "income-from-operations",
    conceptCanonicalName: "income-from-operations",
    measureSemantics: "guidance-range",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "revenue",
    match: { factType: "revenue" },
    family: "headline-line-item",
    ontologyName: factOntologyName,
    conceptId: "revenue",
    conceptCanonicalName: "revenue",
    measureSemantics: "other",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "revenue-growth",
    match: { factType: "revenue-growth" },
    family: "headline-line-item",
    ontologyName: factOntologyName,
    conceptId: "revenue",
    conceptCanonicalName: "revenue",
    measureSemantics: "growth-rate",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "adjusted-ebitda",
    match: { factType: "adjusted-ebitda" },
    family: "headline-line-item",
    ontologyName: factOntologyName,
    conceptId: "adjusted-ebitda",
    conceptCanonicalName: "adjusted-ebitda",
    measureSemantics: "other",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "adjusted-ebitda-margin",
    match: { factType: "adjusted-ebitda-margin" },
    family: "headline-line-item",
    ontologyName: factOntologyName,
    conceptId: "adjusted-ebitda",
    conceptCanonicalName: "adjusted-ebitda",
    measureSemantics: "profitability",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "free-cash-flow",
    match: { factType: "free-cash-flow" },
    family: "headline-line-item",
    ontologyName: factOntologyName,
    conceptId: "free-cash-flow",
    conceptCanonicalName: "free-cash-flow",
    measureSemantics: "cash-flow",
    identityFields: baseSemanticIdentityFields,
  },
  {
    mappingId: "default",
    match: {},
    family: "default",
    ontologyName: null,
    conceptId: "unknown",
    conceptCanonicalName: "unknown",
    measureSemantics: "other",
    identityFields: baseLegacyIdentityFields,
  },
]

const normalizeComparableText = (value: string): string => value.replace(/\s+/g, " ").trim().toLowerCase()

const matchesFactSemanticMapping = (fact: ExtractedFact, mapping: FactSemanticMapping): boolean => {
  const normalizedFactType = normalizeComparableText(fact.factType)
  const normalizedMetricName = normalizeComparableText(fact.metricName)

  if (
    mapping.match.factType !== undefined &&
    normalizedFactType !== normalizeComparableText(mapping.match.factType)
  ) {
    return false
  }

  if (
    mapping.match.factTypePrefix !== undefined &&
    !normalizedFactType.startsWith(normalizeComparableText(mapping.match.factTypePrefix))
  ) {
    return false
  }

  if (
    mapping.match.metricNames !== undefined &&
    !mapping.match.metricNames.some((metricName) => normalizeComparableText(metricName) === normalizedMetricName)
  ) {
    return false
  }

  if (mapping.match.temporalKind !== undefined && mapping.match.temporalKind !== fact.temporalKind) {
    return false
  }

  return true
}

export const resolveFactSemanticMapping = (fact: ExtractedFact): FactSemanticMapping => {
  for (const mapping of factSemanticMappings) {
    if (matchesFactSemanticMapping(fact, mapping)) {
      return mapping
    }
  }

  throw new Error(`Missing fact semantic mapping for ${fact.factType}`)
}
