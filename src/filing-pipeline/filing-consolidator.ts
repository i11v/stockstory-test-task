import { createHash } from "node:crypto"
import { basename, extname } from "node:path"

import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import type { ConsolidatedFact, ConsolidatedFiling, FactConflict, FilingIdentity } from "./consolidated-schema.js"
import type { EvidencePacket } from "./evidence-reconciler.js"
import type { FiscalPeriod } from "./fact-schema.js"
import type { ExtractedFact, FactValue, SourceReference, PacketExtractionRecord } from "./fact-schema.js"
import type { PipelineSuccessBase } from "./pipeline-schema.js"

const parsedFileNamePattern = /^([A-Za-z0-9.-]+)_(\d{4})_(Q[1-4]|FY)\.html$/

type PacketContext = {
  readonly packet: EvidencePacket
  readonly extraction: PacketExtractionRecord | undefined
}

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
  const groupedFacts = groupFactsByKey(input.facts)
  const acceptedFacts: Array<ConsolidatedFact> = []
  const conflicts: Array<FactConflict> = []

  for (const factKey of [...groupedFacts.keys()].sort((left, right) => left.localeCompare(right))) {
    const facts = groupedFacts.get(factKey) ?? []
    const groupedValues = groupFactsByValue(facts)

    if (groupedValues.size === 1) {
      const duplicateFacts = [...groupedValues.values()][0] ?? []

      if (duplicateFacts.length === 0) {
        continue
      }

      acceptedFacts.push(mergeExactDuplicateFacts(factKey, duplicateFacts, packetContextById))
      continue
    }

    const candidates = [...facts].sort((left, right) => compareFacts(left, right, packetContextById))

    conflicts.push({
      conflictId: deriveConflictId({ factKey, candidates }),
      factKey,
      candidates,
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
    facts: acceptedFacts.sort(compareConsolidatedFacts),
    conflicts: conflicts.sort((left, right) => left.conflictId.localeCompare(right.conflictId)),
    candidateFacts: [...input.facts],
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
  JSON.stringify({
    factType: normalizeComparableText(fact.factType),
    metricName: normalizeComparableText(fact.metricName),
    periodLabel: normalizeNullableComparableText(fact.period?.label ?? null),
    fiscalPeriod: fact.period?.fiscalPeriod ?? null,
    fiscalYear: fact.period?.fiscalYear ?? null,
    segmentName: normalizeNullableComparableText(fact.segmentName),
    accountingBasis: fact.accountingBasis,
    temporalKind: fact.temporalKind,
  })

const groupFactsByKey = (facts: ReadonlyArray<ExtractedFact>): Map<string, Array<ExtractedFact>> => {
  const grouped = new Map<string, Array<ExtractedFact>>()

  for (const fact of facts) {
    const factKey = deriveFactKey(fact)
    const group = grouped.get(factKey)

    if (group === undefined) {
      grouped.set(factKey, [fact])
      continue
    }

    group.push(fact)
  }

  return grouped
}

const groupFactsByValue = (facts: ReadonlyArray<ExtractedFact>): Map<string, Array<ExtractedFact>> => {
  const grouped = new Map<string, Array<ExtractedFact>>()

  for (const fact of facts) {
    const valueKey = deriveValueKey(fact.value)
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
  facts: ReadonlyArray<ExtractedFact>,
  packetContextById: ReadonlyMap<string, PacketContext>,
): ConsolidatedFact => {
  const sortedFacts = [...facts].sort((left, right) => compareFacts(left, right, packetContextById))
  const selectedFact = sortedFacts[0]!

  return {
    factKey,
    fact: {
      ...selectedFact,
      confidence: Math.max(...sortedFacts.map((fact) => fact.confidence)),
      evidenceBlockIds: mergeEvidenceBlockIds(sortedFacts),
      sources: mergeSources(sortedFacts),
    },
    contributingFactIds: sortedFacts.map((fact) => fact.factId).sort((left, right) => left.localeCompare(right)),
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

const compareFacts = (
  left: ExtractedFact,
  right: ExtractedFact,
  packetContextById: ReadonlyMap<string, PacketContext>,
): number => {
  if (left.confidence !== right.confidence) {
    return right.confidence - left.confidence
  }

  const leftPrimaryKindScore = getPrimaryKindScore(packetContextById.get(left.packetId)?.packet)
  const rightPrimaryKindScore = getPrimaryKindScore(packetContextById.get(right.packetId)?.packet)

  if (leftPrimaryKindScore !== rightPrimaryKindScore) {
    return rightPrimaryKindScore - leftPrimaryKindScore
  }

  const leftFallbackScore = getFallbackScore(packetContextById.get(left.packetId))
  const rightFallbackScore = getFallbackScore(packetContextById.get(right.packetId))

  if (leftFallbackScore !== rightFallbackScore) {
    return rightFallbackScore - leftFallbackScore
  }

  if (left.sources.length !== right.sources.length) {
    return right.sources.length - left.sources.length
  }

  if (left.evidenceBlockIds.length !== right.evidenceBlockIds.length) {
    return right.evidenceBlockIds.length - left.evidenceBlockIds.length
  }

  return left.factId.localeCompare(right.factId)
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

const getEarliestSourceOffset = (sources: ReadonlyArray<SourceReference>): number => {
  let earliest = Number.POSITIVE_INFINITY

  for (const source of sources) {
    if (source.type === "offset-range") {
      earliest = Math.min(earliest, source.startOffset)
    }
  }

  return earliest
}

const deriveValueKey = (value: FactValue): string => JSON.stringify(normalizeFactValue(value))

const normalizeFactValue = (value: FactValue): Record<string, unknown> => {
  switch (value.kind) {
    case "money":
      return {
        kind: value.kind,
        amount: value.amount.trim(),
        currency: normalizeNullableComparableText(value.currency),
        scale: value.scale,
      }
    case "number":
      return {
        kind: value.kind,
        value: value.value.trim(),
        unit: normalizeNullableComparableText(value.unit),
        scale: value.scale,
      }
    case "percent":
      return {
        kind: value.kind,
        value: value.value.trim(),
      }
    case "text":
      return {
        kind: value.kind,
        value: normalizeComparableText(value.value),
      }
  }
}

const normalizeComparableText = (value: string): string => value.replace(/\s+/g, " ").trim().toLowerCase()

const normalizeNullableComparableText = (value: string | null): string | null =>
  value === null ? null : normalizeComparableText(value)

const deriveConflictId = (input: {
  readonly factKey: string
  readonly candidates: ReadonlyArray<ExtractedFact>
}): string =>
  `conflict:${createHash("sha256")
    .update(
      JSON.stringify({
        factKey: input.factKey,
        candidateFactIds: input.candidates.map((candidate) => candidate.factId),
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
