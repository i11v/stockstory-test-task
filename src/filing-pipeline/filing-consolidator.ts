import { createHash } from "node:crypto"
import { basename, extname } from "node:path"

import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import type {
  ConsolidatedFact,
  ConsolidatedFiling,
  ConsolidatedSemanticIdentity,
  FactConflict,
  FilingIdentity,
} from "./consolidated-schema.js"
import type { EvidencePacket } from "./evidence-reconciler.js"
import { toFactObservation, type FactMeasure, type FactObservation } from "./fact-observation-schema.js"
import { resolveFactSemanticMapping, type FactIdentityField, type FactSemanticMapping } from "./fact-semantic-mapping.js"
import type { FiscalPeriod } from "./fact-schema.js"
import type { ExtractedFact, ManagementQuote, PacketExtractionRecord, SourceReference } from "./fact-schema.js"
import type { PipelineSuccessBase } from "./pipeline-schema.js"

const parsedFileNamePattern = /^([A-Za-z0-9.-]+)_(\d{4})_(Q[1-4]|FY)\.html$/

type PacketContext = {
  readonly packet: EvidencePacket
  readonly extraction: PacketExtractionRecord | undefined
}

type ObservedFactCandidate = {
  readonly fact: ExtractedFact
  readonly observation: FactObservation
  readonly mapping: FactSemanticMapping
  readonly factKey: string
  readonly valueKey: string
}

type ObservedFactIdentitySource = Pick<ObservedFactCandidate, "fact" | "observation" | "mapping">

export class FilingConsolidator extends Context.Service<
  FilingConsolidator,
  {
    readonly consolidate: (
      input: PipelineSuccessBase,
    ) => Effect.Effect<ConsolidatedFiling>
  }
>()("@stockstory/FilingConsolidator") {}

export const filingConsolidatorLiveLayer = Layer.sync(FilingConsolidator, () => {
  const consolidate = Effect.fn("FilingConsolidator.consolidate")((input: PipelineSuccessBase) =>
    Effect.sync(() => consolidatePipelineResult(input)),
  )

  return { consolidate }
})

export const consolidatePipelineResult = (input: PipelineSuccessBase): ConsolidatedFiling => {
  const identity = parseFilingIdentityFromFileName(input.fileName)
  const packetContextById = new Map(
    input.evidencePackets.map((packet) => {
      const extraction = input.packetExtractions.find(
        (candidate) => candidate.packetId === packet.packetId,
      )

      return [packet.packetId, { packet, extraction }] as const
    }),
  )
  const observationById = new Map(input.observations.map((observation) => [observation.observationId, observation] as const))
  const observedFacts = input.facts.map((fact) =>
    toObservedFactCandidate(fact, observationById.get(fact.factId) ?? toFactObservation(fact)),
  )
  const groupedFacts = groupObservedFactsByKey(observedFacts)
  const acceptedFacts: Array<ConsolidatedFact> = []
  const conflicts: Array<FactConflict> = []

  for (const factKey of [...groupedFacts.keys()].sort((left, right) => left.localeCompare(right))) {
    const facts = groupedFacts.get(factKey) ?? []
    const groupedValues = groupObservedFactsByValue(facts)

    if (groupedValues.size === 1) {
      const duplicateFacts = [...groupedValues.values()][0] ?? []

      if (duplicateFacts.length === 0) {
        continue
      }

      acceptedFacts.push(mergeExactDuplicateFacts(factKey, duplicateFacts, packetContextById))
      continue
    }

    const candidates = [...facts].sort((left, right) => compareObservedFactCandidates(left, right, packetContextById))

    conflicts.push({
      conflictId: deriveConflictId({ factKey, candidates }),
      factKey,
      semanticIdentity: deriveConsolidatedSemanticIdentity(candidates[0]!.observation),
      candidates: candidates.map((candidate) => candidate.fact),
      candidateObservations: candidates.map((candidate) => candidate.observation),
      reason: "conflicting-values",
    })
  }

  return {
    filingId: identity.filingId,
    company: {
      companyKey: identity.companyKey,
      ticker: identity.ticker,
      displayName: null,
    },
    filing: {
      sourceFileName: input.fileName,
      fiscalYear: identity.fiscalYear,
      fiscalPeriod: identity.fiscalPeriod,
      documentTitle: input.document.tree.metadata.title,
    },
    processing: {
      usage: input.usage,
      documentMetrics: input.documentMetrics,
    },
    managementQuotes: dedupeAndSortManagementQuotes(input.managementQuotes),
    facts: acceptedFacts.sort(compareConsolidatedFacts),
    conflicts: conflicts.sort((left, right) => left.conflictId.localeCompare(right.conflictId)),
    candidateFacts: [...input.facts],
    candidateObservations: observedFacts.map((candidate) => candidate.observation),
  }
}

export const parseFilingIdentityFromFileName = (fileName: string): FilingIdentity => {
  const normalizedFileName = basename(fileName)
  const parsed = normalizedFileName.match(parsedFileNamePattern)

  if (parsed !== null) {
    const rawTicker = parsed[1]
    const rawFiscalYear = parsed[2]
    const fiscalPeriod = parsed[3] as FiscalPeriod | undefined

    if (rawTicker !== undefined && rawFiscalYear !== undefined && fiscalPeriod !== undefined) {
      const ticker = rawTicker.toUpperCase()
      const fiscalYear = Number(rawFiscalYear)

      return {
        filingId: `${ticker}:${fiscalYear}:${fiscalPeriod}`,
        companyKey: ticker,
        ticker,
        fiscalYear,
        fiscalPeriod,
      }
    }
  }

  const stem = basename(normalizedFileName, extname(normalizedFileName)).trim()
  const fallbackId = stem.length > 0 ? stem : normalizedFileName

  return {
    filingId: fallbackId,
    companyKey: fallbackId,
    ticker: null,
    fiscalYear: null,
    fiscalPeriod: null,
  }
}

export const deriveFactKey = (fact: ExtractedFact): string =>
  toObservedFactCandidate(fact, toFactObservation(fact)).factKey

const getFactGroupingIdentityFieldValue = (candidate: ObservedFactIdentitySource, field: FactIdentityField): unknown => {
  switch (field) {
    case "conceptOntologyName":
      return normalizeNullableComparableText(candidate.observation.concept.ontology?.ontologyName ?? null)
    case "conceptId":
      return normalizeComparableText(getObservationConceptId(candidate.observation))
    case "conceptCanonicalName":
      return normalizeComparableText(candidate.observation.concept.canonicalName)
    case "measureSemantics":
      return normalizeComparableText(candidate.observation.measure.semantics)
    case "rawMetricName":
      return normalizeComparableText(candidate.observation.concept.rawMetricName)
    case "factType":
      return normalizeComparableText(candidate.fact.factType)
    case "metricName":
      return normalizeComparableText(candidate.observation.concept.rawMetricName)
    case "periodLabel":
      return normalizeNullableComparableText(candidate.observation.context.period?.label ?? null)
    case "fiscalPeriod":
      return candidate.observation.context.period?.fiscalPeriod ?? null
    case "fiscalYear":
      return candidate.observation.context.period?.fiscalYear ?? null
    case "segmentName":
      return normalizeNullableComparableText(candidate.observation.context.reportingEntity)
    case "financialStatementAccount":
      return normalizeNullableComparableText(candidate.observation.context.financialStatementAccount)
    case "counterparty":
      return normalizeNullableComparableText(candidate.observation.context.counterparty)
    case "rowLabel":
      return normalizeNullableComparableText(candidate.observation.context.rowLabel)
    case "columnLabel":
      return normalizeNullableComparableText(candidate.observation.context.columnLabel)
    case "noteTopic":
      return normalizeNullableComparableText(candidate.observation.context.noteTopic)
    case "accountingBasis":
      return candidate.observation.context.accountingBasis
    case "temporalKind":
      return candidate.observation.context.temporalKind
  }
}

const buildFactGroupingIdentity = (candidate: ObservedFactIdentitySource): Record<string, unknown> => {
  const mapping = candidate.mapping

  return Object.fromEntries(
    mapping.identityFields.map((field) => [field, getFactGroupingIdentityFieldValue(candidate, field)] as const),
  )
}

const toObservedFactCandidate = (fact: ExtractedFact, observation: FactObservation): ObservedFactCandidate => {
  const mapping = resolveFactSemanticMapping(fact)
  const candidateWithoutKeys = {
    fact,
    observation,
    mapping,
  }

  return {
    ...candidateWithoutKeys,
    factKey: JSON.stringify(buildFactGroupingIdentity(candidateWithoutKeys)),
    valueKey: deriveObservationValueKey(observation.measure),
  }
}

const groupObservedFactsByKey = (
  facts: ReadonlyArray<ObservedFactCandidate>,
): Map<string, Array<ObservedFactCandidate>> => {
  const grouped = new Map<string, Array<ObservedFactCandidate>>()

  for (const fact of facts) {
    const factKey = fact.factKey
    const group = grouped.get(factKey)

    if (group === undefined) {
      grouped.set(factKey, [fact])
      continue
    }

    group.push(fact)
  }

  return grouped
}

const groupObservedFactsByValue = (
  facts: ReadonlyArray<ObservedFactCandidate>,
): Map<string, Array<ObservedFactCandidate>> => {
  const grouped = new Map<string, Array<ObservedFactCandidate>>()

  for (const fact of facts) {
    const valueKey = fact.valueKey
    const group = grouped.get(valueKey)

    if (group === undefined) {
      grouped.set(valueKey, [fact])
      continue
    }

    group.push(fact)
  }

  return grouped
}

const mergeExactDuplicateFacts = (
  factKey: string,
  facts: ReadonlyArray<ObservedFactCandidate>,
  packetContextById: ReadonlyMap<string, PacketContext>,
): ConsolidatedFact => {
  const sortedFacts = [...facts].sort((left, right) => compareObservedFactCandidates(left, right, packetContextById))
  const selectedFact = sortedFacts[0]!.fact
  const mergedFact: ExtractedFact = {
    ...selectedFact,
    confidence: Math.max(...sortedFacts.map((fact) => fact.fact.confidence)),
    evidenceBlockIds: mergeEvidenceBlockIds(sortedFacts.map((fact) => fact.fact)),
    sources: mergeSources(sortedFacts.map((fact) => fact.fact)),
  }

  return {
    factKey,
    semanticIdentity: deriveConsolidatedSemanticIdentity(toFactObservation(mergedFact)),
    fact: mergedFact,
    observation: toFactObservation(mergedFact),
    contributingFactIds: sortedFacts.map((fact) => fact.fact.factId).sort((left, right) => left.localeCompare(right)),
  }
}

const mergeEvidenceBlockIds = (facts: ReadonlyArray<ExtractedFact>): Array<string> => {
  const merged = new Set<string>()

  for (const fact of facts) {
    for (const evidenceBlockId of fact.evidenceBlockIds) {
      merged.add(evidenceBlockId)
    }
  }

  return [...merged].sort((left, right) => left.localeCompare(right))
}

const mergeSources = (facts: ReadonlyArray<ExtractedFact>): Array<SourceReference> => {
  const dedupedByKey = new Map<string, SourceReference>()

  for (const fact of facts) {
    for (const source of fact.sources) {
      const sourceKey = buildSourceReferenceKey(source)

      if (!dedupedByKey.has(sourceKey)) {
        dedupedByKey.set(sourceKey, source)
      }
    }
  }

  return [...dedupedByKey.values()].sort(compareSourceReferences)
}

const compareObservedFactCandidates = (
  left: ObservedFactCandidate,
  right: ObservedFactCandidate,
  packetContextById: ReadonlyMap<string, PacketContext>,
): number => {
  const leftConceptOntologyName = left.observation.concept.ontology?.ontologyName ?? null
  const rightConceptOntologyName = right.observation.concept.ontology?.ontologyName ?? null

  if (leftConceptOntologyName !== rightConceptOntologyName) {
    return compareNullableText(leftConceptOntologyName, rightConceptOntologyName)
  }

  const leftConceptId = getObservationConceptId(left.observation)
  const rightConceptId = getObservationConceptId(right.observation)

  if (leftConceptId !== rightConceptId) {
    return leftConceptId.localeCompare(rightConceptId)
  }

  if (left.observation.measure.semantics !== right.observation.measure.semantics) {
    return left.observation.measure.semantics.localeCompare(right.observation.measure.semantics)
  }

  const leftFact = left.fact
  const rightFact = right.fact

  if (leftFact.confidence !== rightFact.confidence) {
    return rightFact.confidence - leftFact.confidence
  }

  const leftPrimaryKindScore = getPrimaryKindScore(packetContextById.get(leftFact.packetId)?.packet)
  const rightPrimaryKindScore = getPrimaryKindScore(packetContextById.get(rightFact.packetId)?.packet)

  if (leftPrimaryKindScore !== rightPrimaryKindScore) {
    return rightPrimaryKindScore - leftPrimaryKindScore
  }

  const leftFallbackScore = getFallbackScore(packetContextById.get(leftFact.packetId))
  const rightFallbackScore = getFallbackScore(packetContextById.get(rightFact.packetId))

  if (leftFallbackScore !== rightFallbackScore) {
    return rightFallbackScore - leftFallbackScore
  }

  if (leftFact.sources.length !== rightFact.sources.length) {
    return rightFact.sources.length - leftFact.sources.length
  }

  if (leftFact.evidenceBlockIds.length !== rightFact.evidenceBlockIds.length) {
    return rightFact.evidenceBlockIds.length - leftFact.evidenceBlockIds.length
  }

  return leftFact.factId.localeCompare(rightFact.factId)
}

const getPrimaryKindScore = (packet: EvidencePacket | undefined): number => {
  if (packet?.primaryKind === "table") {
    return 1
  }

  return 0
}

const getFallbackScore = (context: PacketContext | undefined): number => {
  const usedFallback = context?.extraction?.usedFallback ?? context?.packet.usedFallback ?? false

  return usedFallback ? 0 : 1
}

const compareConsolidatedFacts = (left: ConsolidatedFact, right: ConsolidatedFact): number => {
  const leftOffset = getEarliestSourceOffset(left.fact.sources)
  const rightOffset = getEarliestSourceOffset(right.fact.sources)

  if (leftOffset !== rightOffset) {
    return leftOffset - rightOffset
  }

  if (left.factKey !== right.factKey) {
    return left.factKey.localeCompare(right.factKey)
  }

  return left.fact.factId.localeCompare(right.fact.factId)
}

const dedupeAndSortManagementQuotes = (quotes: ReadonlyArray<ManagementQuote>): ReadonlyArray<ManagementQuote> => {
  const grouped = new Map<string, Array<ManagementQuote>>()

  for (const quote of quotes) {
    const key = JSON.stringify({
      quoteText: normalizeComparableText(quote.quoteText),
      speakerName: normalizeNullableComparableText(quote.speakerName),
      speakerRole: normalizeNullableComparableText(quote.speakerRole),
    })
    const group = grouped.get(key)

    if (group === undefined) {
      grouped.set(key, [quote])
      continue
    }

    group.push(quote)
  }

  return [...grouped.values()]
    .map(mergeManagementQuoteGroup)
    .sort((left, right) => {
      const leftOffset = getEarliestSourceOffset(left.sources)
      const rightOffset = getEarliestSourceOffset(right.sources)

      if (leftOffset !== rightOffset) {
        return leftOffset - rightOffset
      }

      return left.quoteId.localeCompare(right.quoteId)
    })
}

const mergeManagementQuoteGroup = (quotes: ReadonlyArray<ManagementQuote>): ManagementQuote => {
  const sortedQuotes = [...quotes].sort((left, right) => {
    if (left.confidence !== right.confidence) {
      return right.confidence - left.confidence
    }

    return left.quoteId.localeCompare(right.quoteId)
  })
  const selectedQuote = sortedQuotes[0]!
  const evidenceBlockIds = new Set<string>()
  const sourcesByKey = new Map<string, SourceReference>()

  for (const quote of sortedQuotes) {
    for (const blockId of quote.evidenceBlockIds) {
      evidenceBlockIds.add(blockId)
    }

    for (const source of quote.sources) {
      sourcesByKey.set(buildSourceReferenceKey(source), source)
    }
  }

  return {
    ...selectedQuote,
    topic: selectedQuote.topic ?? sortedQuotes.find((quote) => quote.topic !== null)?.topic ?? null,
    confidence: Math.max(...sortedQuotes.map((quote) => quote.confidence)),
    evidenceBlockIds: [...evidenceBlockIds].sort((left, right) => left.localeCompare(right)),
    sources: [...sourcesByKey.values()].sort(compareSourceReferences),
  }
}

const getEarliestSourceOffset = (sources: ReadonlyArray<SourceReference>): number => {
  let earliest = Number.POSITIVE_INFINITY

  for (const source of sources) {
    if (source.type === "offset-range") {
      earliest = Math.min(earliest, source.startOffset)
    }
  }

  return earliest
}

const deriveObservationValueKey = (measure: FactMeasure): string => JSON.stringify(normalizeObservationMeasure(measure))

const normalizeObservationMeasure = (measure: FactMeasure): Record<string, unknown> => {
  switch (measure.kind) {
    case "monetary":
      return {
        kind: measure.kind,
        amount: measure.amount.trim(),
        currency: normalizeNullableComparableText(measure.currency),
        scale: measure.scale,
      }
    case "numeric":
      return {
        kind: measure.kind,
        value: measure.value.trim(),
        unit: normalizeNullableComparableText(measure.unit),
        scale: measure.scale,
      }
    case "percentage":
      return {
        kind: measure.kind,
        value: measure.value.trim(),
      }
    case "text":
      return {
        kind: measure.kind,
        value: normalizeComparableText(measure.value),
      }
  }
}

const normalizeComparableText = (value: string): string => value.replace(/\s+/g, " ").trim().toLowerCase()

const normalizeNullableComparableText = (value: string | null): string | null =>
  value === null ? null : normalizeComparableText(value)

const getObservationConceptId = (observation: FactObservation): string =>
  observation.concept.ontology?.conceptId ?? observation.concept.canonicalName

const compareNullableText = (left: string | null, right: string | null): number => {
  if (left === right) {
    return 0
  }

  if (left === null) {
    return -1
  }

  if (right === null) {
    return 1
  }

  return left.localeCompare(right)
}

const deriveConsolidatedSemanticIdentity = (observation: FactObservation): ConsolidatedSemanticIdentity => ({
  conceptOntologyName: observation.concept.ontology?.ontologyName ?? null,
  conceptId: getObservationConceptId(observation),
  conceptDisplayName: observation.concept.canonicalName,
  conceptCanonicalName: observation.concept.canonicalName,
  measureSemantics: observation.measure.semantics,
})

const deriveConflictId = (input: {
  readonly factKey: string
  readonly candidates: ReadonlyArray<ObservedFactCandidate>
}): string =>
  `conflict:${createHash("sha256")
    .update(
      JSON.stringify({
        factKey: input.factKey,
        candidateFactIds: input.candidates.map((candidate) => candidate.observation.observationId),
      }),
    )
    .digest("hex")}`

const buildSourceReferenceKey = (source: SourceReference): string => {
  if (source.type === "xpath") {
    return `xpath:${source.value}`
  }

  return `offset:${source.startOffset}:${source.endOffset}`
}

const compareSourceReferences = (left: SourceReference, right: SourceReference): number => {
  if (left.type === right.type) {
    if (left.type === "xpath" && right.type === "xpath") {
      return left.value.localeCompare(right.value)
    }

    if (left.type === "offset-range" && right.type === "offset-range") {
      if (left.startOffset !== right.startOffset) {
        return left.startOffset - right.startOffset
      }

      return left.endOffset - right.endOffset
    }
  }

  if (left.type === "offset-range") {
    return -1
  }

  return 1
}
