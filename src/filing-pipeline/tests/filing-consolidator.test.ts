import { createHash } from "node:crypto"

import { describe, expect, test } from "bun:test"

import {
  consolidatePipelineResult,
  deriveFactKey,
  parseFilingIdentityFromFileName,
} from "../filing-consolidator.js"
import { toFactObservation, toFactObservations } from "../fact-observation-schema.js"
import { resolveFactSemanticMapping } from "../fact-semantic-mapping.js"
import type { SemanticDocument } from "../document-schema.js"
import type { EvidencePacket } from "../evidence-reconciler.js"
import type { ExtractedFact, NarrativeItem, PacketExtractionRecord, SourceReference } from "../fact-schema.js"
import type { PipelineSuccessBase } from "../pipeline-schema.js"

const emptyLineage = {
  startIndex: 0,
  endIndex: 0,
  xpaths: [],
} as const

const baseDocument: SemanticDocument = {
  fileName: "sample.html",
  html: "<html><head><title>Sample Filing</title></head><body></body></html>",
  tree: {
    nodeId: "document-1",
    kind: "document",
    lineage: emptyLineage,
    metadata: {
      title: "Sample Filing",
      metaTags: [],
    },
    children: [],
  },
  flattened: [],
}

const makePacket = (input: {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly primaryKind: "section" | "table"
  readonly usedFallback?: boolean
}): EvidencePacket => ({
  packetId: input.packetId,
  primaryRecordId: input.primaryRecordId,
  primaryKind: input.primaryKind,
  blockIds: [input.primaryRecordId],
  blocks: [
    {
      recordId: input.primaryRecordId,
      kind: input.primaryKind,
      role: "primary",
      text: input.primaryRecordId,
      html: `<div>${input.primaryRecordId}</div>`,
      lineage: emptyLineage,
      classification: {
        context: {
          current: {
            blockId: input.primaryRecordId,
            kind: input.primaryKind,
            markupHtml: `<div>${input.primaryRecordId}</div>`,
          },
          previous: null,
          next: null,
        },
        result: {
          usefulness: 2,
          supportScore: 0,
          targetBlockId: null,
          rationale: "test",
        },
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          totalCostUsd: 0,
        },
        usageEvents: [],
        usedFallback: input.usedFallback ?? false,
        errorMessage: null,
      },
    },
  ],
  usedFallback: input.usedFallback ?? false,
})

const makeExtraction = (packetId: string, usedFallback = false): PacketExtractionRecord => ({
  packetId,
  facts: [],
  narrative: [],
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  },
  usedFallback,
  errorMessage: null,
})

const makeSourcePair = (offset: number, xpath: string): ReadonlyArray<SourceReference> => [
  {
    type: "offset-range",
    startOffset: offset,
    endOffset: offset + 5,
  },
  {
    type: "xpath",
    value: xpath,
  },
]

const makeFact = (input: {
  readonly factId: string
  readonly packetId: string
  readonly primaryRecordId: string
  readonly factType?: string
  readonly metricName?: string
  readonly amount?: string
  readonly confidence?: number
  readonly period?: ExtractedFact["period"]
  readonly segmentName?: ExtractedFact["segmentName"]
  readonly financialStatementAccount?: ExtractedFact["financialStatementAccount"]
  readonly counterparty?: ExtractedFact["counterparty"]
  readonly rowLabel?: ExtractedFact["rowLabel"]
  readonly columnLabel?: ExtractedFact["columnLabel"]
  readonly noteTopic?: ExtractedFact["noteTopic"]
  readonly accountingBasis?: ExtractedFact["accountingBasis"]
  readonly temporalKind?: ExtractedFact["temporalKind"]
  readonly evidenceBlockIds?: ReadonlyArray<string>
  readonly sources?: ReadonlyArray<SourceReference>
}): ExtractedFact => ({
  factId: input.factId,
  packetId: input.packetId,
  primaryRecordId: input.primaryRecordId,
  factType: input.factType ?? "revenue",
  metricName: input.metricName ?? "Revenue",
  value: {
    kind: "money",
    amount: input.amount ?? "100",
    currency: "USD",
    scale: "millions",
  },
  period: input.period ?? {
    label: "Q4 2025",
    fiscalPeriod: "Q4",
    fiscalYear: 2025,
  },
  segmentName: input.segmentName ?? null,
  financialStatementAccount: input.financialStatementAccount ?? null,
  counterparty: input.counterparty ?? null,
  rowLabel: input.rowLabel ?? null,
  columnLabel: input.columnLabel ?? null,
  noteTopic: input.noteTopic ?? null,
  accountingBasis: input.accountingBasis ?? "gaap",
  temporalKind: input.temporalKind ?? "actual",
  evidenceBlockIds: [...(input.evidenceBlockIds ?? [input.primaryRecordId])],
  confidence: input.confidence ?? 0.95,
  sources: [...(input.sources ?? [])],
})

const makePipelineInput = (input: {
  readonly fileName?: string
  readonly facts: ReadonlyArray<ExtractedFact>
  readonly evidencePackets?: ReadonlyArray<EvidencePacket>
  readonly packetExtractions?: ReadonlyArray<PacketExtractionRecord>
  readonly observations?: PipelineSuccessBase["observations"]
  readonly narrative?: ReadonlyArray<NarrativeItem>
}): PipelineSuccessBase => ({
  type: "success",
  fileName: input.fileName ?? "WEAV_2025_Q4.html",
  document: {
    ...baseDocument,
    fileName: input.fileName ?? "WEAV_2025_Q4.html",
  },
  documentMetrics: {
    semanticNodeCount: 1,
    sectionCount: 0,
    tableCount: 0,
    flattenedRecordCount: 0,
  },
  blockClassifications: [],
  evidencePackets: [...(input.evidencePackets ?? [])],
  packetExtractions: [...(input.packetExtractions ?? [])],
  facts: [...input.facts],
  observations: [...(input.observations ?? toFactObservations(input.facts))],
  narrative: [...(input.narrative ?? [])],
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  },
})

describe("FilingConsolidator", () => {
  test("parses standard filename identity deterministically", () => {
    expect(parseFilingIdentityFromFileName("WEAV_2025_Q4.html")).toEqual({
      filingId: "WEAV:2025:Q4",
      companyKey: "WEAV",
      ticker: "WEAV",
      fiscalYear: 2025,
      fiscalPeriod: "Q4",
    })
  })

  test("falls back safely for unexpected filenames", () => {
    expect(parseFilingIdentityFromFileName("custom filing.html")).toEqual({
      filingId: "custom filing",
      companyKey: "custom filing",
      ticker: null,
      fiscalYear: null,
      fiscalPeriod: null,
    })
  })

  test("merges exact duplicate facts and preserves combined provenance", () => {
    const sectionPacket = makePacket({
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      primaryKind: "section",
    })
    const tablePacket = makePacket({
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      primaryKind: "table",
    })
    const leftFact = makeFact({
      factId: "fact:section",
      packetId: sectionPacket.packetId,
      primaryRecordId: sectionPacket.primaryRecordId,
      confidence: 0.91,
      evidenceBlockIds: ["section-1"],
      sources: makeSourcePair(10, "/html/body/p[1]"),
    })
    const rightFact = makeFact({
      factId: "fact:table",
      packetId: tablePacket.packetId,
      primaryRecordId: tablePacket.primaryRecordId,
      confidence: 0.97,
      evidenceBlockIds: ["table-2"],
      sources: makeSourcePair(20, "/html/body/table[1]"),
    })

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [leftFact, rightFact],
        evidencePackets: [sectionPacket, tablePacket],
        packetExtractions: [makeExtraction(sectionPacket.packetId), makeExtraction(tablePacket.packetId)],
      }),
    )

    expect(consolidated.facts).toHaveLength(1)
    expect(consolidated.conflicts).toEqual([])
    expect(consolidated.narrative).toEqual([])
    expect(consolidated.facts[0]).toEqual({
      factKey: deriveFactKey(leftFact),
      semanticIdentity: {
        conceptOntologyName: "stockstory-fact-ontology-v2",
        conceptId: "revenue",
        conceptDisplayName: "revenue",
        conceptCanonicalName: "revenue",
        measureSemantics: "other",
      },
      fact: {
        ...rightFact,
        confidence: 0.97,
        evidenceBlockIds: ["section-1", "table-2"],
        sources: [
          {
            type: "offset-range",
            startOffset: 10,
            endOffset: 15,
          },
          {
            type: "offset-range",
            startOffset: 20,
            endOffset: 25,
          },
          {
            type: "xpath",
            value: "/html/body/p[1]",
          },
          {
            type: "xpath",
            value: "/html/body/table[1]",
          },
        ],
      },
      observation: toFactObservation({
        ...rightFact,
        confidence: 0.97,
        evidenceBlockIds: ["section-1", "table-2"],
        sources: [
          {
            type: "offset-range",
            startOffset: 10,
            endOffset: 15,
          },
          {
            type: "offset-range",
            startOffset: 20,
            endOffset: 25,
          },
          {
            type: "xpath",
            value: "/html/body/p[1]",
          },
          {
            type: "xpath",
            value: "/html/body/table[1]",
          },
        ],
      }),
      contributingFactIds: ["fact:section", "fact:table"],
    })
  })

  test("dedupes repeated narrative items and merges provenance", () => {
    const firstNarrative: NarrativeItem = {
      narrativeId: "narrative:a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      kind: "management-quote",
      speakerName: "Jane Doe",
      speakerRole: "Chief Executive Officer",
      text: "We are entering 2026 with strong demand and healthy momentum.",
      topic: null,
      confidence: 0.88,
      evidenceBlockIds: ["section-1"],
      sources: makeSourcePair(10, "/html/body/p[1]"),
    }
    const secondNarrative: NarrativeItem = {
      narrativeId: "narrative:b",
      packetId: "packet:section-2",
      primaryRecordId: "section-2",
      kind: "management-quote",
      speakerName: "Jane Doe",
      speakerRole: "Chief Executive Officer",
      text: "We are entering 2026 with strong demand and healthy momentum.",
      topic: "guidance",
      confidence: 0.93,
      evidenceBlockIds: ["section-2"],
      sources: makeSourcePair(20, "/html/body/p[2]"),
    }

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [],
        narrative: [firstNarrative, secondNarrative],
      }),
    )

    expect(consolidated.narrative).toEqual([
      {
        ...secondNarrative,
        evidenceBlockIds: ["section-1", "section-2"],
        sources: [
          {
            type: "offset-range",
            startOffset: 10,
            endOffset: 15,
          },
          {
            type: "offset-range",
            startOffset: 20,
            endOffset: 25,
          },
          {
            type: "xpath",
            value: "/html/body/p[1]",
          },
          {
            type: "xpath",
            value: "/html/body/p[2]",
          },
        ],
      },
    ])
  })

  test("surfaces conflicting values instead of dropping candidates", () => {
    const firstFact = makeFact({
      factId: "fact:a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      amount: "100",
      sources: makeSourcePair(5, "/html/body/p[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      amount: "110",
      confidence: 0.99,
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        evidencePackets: [
          makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" }),
          makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
        ],
        packetExtractions: [makeExtraction("packet:section-1"), makeExtraction("packet:table-2")],
      }),
    )

    expect(consolidated.facts).toEqual([])
    expect(consolidated.conflicts).toHaveLength(1)
    expect(consolidated.conflicts[0]?.factKey).toBe(deriveFactKey(firstFact))
    expect(consolidated.conflicts[0]?.semanticIdentity).toEqual({
      conceptOntologyName: "stockstory-fact-ontology-v2",
      conceptId: "revenue",
      conceptDisplayName: "revenue",
      conceptCanonicalName: "revenue",
      measureSemantics: "other",
    })
    expect(consolidated.conflicts[0]?.reason).toBe("conflicting-values")
    expect(consolidated.conflicts[0]?.candidates).toEqual([secondFact, firstFact])
    expect(consolidated.conflicts[0]?.candidateObservations).toEqual([
      toFactObservation(secondFact),
      toFactObservation(firstFact),
    ])
    expect(consolidated.candidateFacts).toEqual([firstFact, secondFact])
    expect(consolidated.candidateObservations).toEqual([
      toFactObservation(firstFact),
      toFactObservation(secondFact),
    ])
  })

  test("keeps migration ids and conflict ids stable across input order", () => {
    const firstFact = makeFact({
      factId: "fact:conflict-a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      amount: "100",
      confidence: 0.94,
      sources: makeSourcePair(5, "/html/body/p[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:conflict-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      amount: "110",
      confidence: 0.99,
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })

    const commonInput = {
      evidencePackets: [
        makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" }),
        makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
      ],
      packetExtractions: [makeExtraction("packet:section-1"), makeExtraction("packet:table-2")],
    } as const

    const firstRun = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        ...commonInput,
      }),
    )
    const secondRun = consolidatePipelineResult(
      makePipelineInput({
        facts: [secondFact, firstFact],
        ...commonInput,
      }),
    )

    const expectedFactKey = deriveFactKey(firstFact)
    const expectedCandidateFactIds = [secondFact.factId, firstFact.factId]
    const expectedConflictId = `conflict:${createHash("sha256")
      .update(
        JSON.stringify({
          factKey: expectedFactKey,
          candidateFactIds: expectedCandidateFactIds,
        }),
      )
      .digest("hex")}`

    expect(firstRun.conflicts).toHaveLength(1)
    expect(secondRun.conflicts).toHaveLength(1)

    expect(firstRun.conflicts[0]?.factKey).toBe(expectedFactKey)
    expect(secondRun.conflicts[0]?.factKey).toBe(expectedFactKey)
    expect(firstRun.conflicts[0]?.conflictId).toBe(expectedConflictId)
    expect(secondRun.conflicts[0]?.conflictId).toBe(expectedConflictId)

    expect(firstRun.conflicts[0]?.candidates.map((candidate) => candidate.factId)).toEqual(expectedCandidateFactIds)
    expect(secondRun.conflicts[0]?.candidates.map((candidate) => candidate.factId)).toEqual(expectedCandidateFactIds)

    expect(firstRun.conflicts[0]?.candidateObservations.map((observation) => observation.observationId)).toEqual(
      expectedCandidateFactIds,
    )
    expect(secondRun.conflicts[0]?.candidateObservations.map((observation) => observation.observationId)).toEqual(
      expectedCandidateFactIds,
    )

    expect(firstRun.candidateFacts.map((fact) => fact.factId)).toEqual([firstFact.factId, secondFact.factId])
    expect(firstRun.candidateObservations.map((observation) => observation.observationId)).toEqual([
      firstFact.factId,
      secondFact.factId,
    ])

    expect(secondRun.candidateFacts.map((fact) => fact.factId)).toEqual([secondFact.factId, firstFact.factId])
    expect(secondRun.candidateObservations.map((observation) => observation.observationId)).toEqual([
      secondFact.factId,
      firstFact.factId,
    ])
  })

  test("keeps headline line items on base identity without note-driven over-splitting", () => {
    const firstFact = makeFact({
      factId: "fact:revenue-a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      factType: "revenue",
      metricName: "Revenue",
      noteTopic: null,
      rowLabel: null,
      sources: makeSourcePair(5, "/html/body/p[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:revenue-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "revenue",
      metricName: "Revenue",
      noteTopic: "Revenue detail",
      rowLabel: "Revenue",
      columnLabel: "Amount",
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        evidencePackets: [
          makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" }),
          makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
        ],
        packetExtractions: [makeExtraction("packet:section-1"), makeExtraction("packet:table-2")],
      }),
    )

    expect(consolidated.facts).toHaveLength(1)
    expect(consolidated.conflicts).toEqual([])
    expect(deriveFactKey(firstFact)).toBe(deriveFactKey(secondFact))
  })

  test("keeps guidance facts on base identity without note-driven over-splitting", () => {
    const firstFact = makeFact({
      factId: "fact:guidance-a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      factType: "revenue-guidance",
      metricName: "Revenue",
      temporalKind: "guidance",
      period: {
        label: "Full Year",
        fiscalPeriod: "FY",
        fiscalYear: 2026,
      },
      sources: makeSourcePair(5, "/html/body/p[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:guidance-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "revenue-guidance",
      metricName: "Revenue",
      temporalKind: "guidance",
      period: {
        label: "Full Year",
        fiscalPeriod: "FY",
        fiscalYear: 2026,
      },
      noteTopic: "Outlook",
      rowLabel: "Total revenue",
      columnLabel: "Range",
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        evidencePackets: [
          makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" }),
          makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
        ],
        packetExtractions: [makeExtraction("packet:section-1"), makeExtraction("packet:table-2")],
      }),
    )

    expect(consolidated.facts).toHaveLength(1)
    expect(consolidated.conflicts).toEqual([])
    expect(deriveFactKey(firstFact)).toBe(deriveFactKey(secondFact))
  })

  test("keeps cash flow headline facts on base identity without note-driven over-splitting", () => {
    const firstFact = makeFact({
      factId: "fact:cash-a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      factType: "cash-and-cash-equivalents-end-of-period",
      metricName: "Cash and cash equivalents at the end of the period",
      period: {
        label: "Year Ended December 31, 2025",
        fiscalPeriod: "FY",
        fiscalYear: 2025,
      },
      sources: makeSourcePair(5, "/html/body/p[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:cash-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "cash-and-cash-equivalents-end-of-period",
      metricName: "Cash and cash equivalents at the end of the period",
      period: {
        label: "Year Ended December 31, 2025",
        fiscalPeriod: "FY",
        fiscalYear: 2025,
      },
      noteTopic: "Liquidity",
      rowLabel: "Cash and cash equivalents",
      columnLabel: "Ending balance",
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        evidencePackets: [
          makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" }),
          makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
        ],
        packetExtractions: [makeExtraction("packet:section-1"), makeExtraction("packet:table-2")],
      }),
    )

    expect(consolidated.facts).toHaveLength(1)
    expect(consolidated.conflicts).toEqual([])
    expect(deriveFactKey(firstFact)).toBe(deriveFactKey(secondFact))
  })

  test("derives grouping keys from semantic mapping identity fields", () => {
    const firstFact = makeFact({
      factId: "fact:marketable-a",
      packetId: "packet:table-1",
      primaryRecordId: "table-1",
      factType: "marketable-securities-ending-balance",
      metricName: "Ending Balance (Note)",
      rowLabel: "Issuer A",
      counterparty: "Issuer A",
      noteTopic: "Marketable securities",
    })
    const secondFact = makeFact({
      factId: "fact:marketable-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "marketable-securities-ending-balance",
      metricName: "Ending Balance (Note)",
      rowLabel: "Issuer B",
      counterparty: "Issuer B",
      noteTopic: "Marketable securities",
    })

    expect(resolveFactSemanticMapping(firstFact).mappingId).toBe("marketable-securities-ending-balance")
    expect(deriveFactKey(firstFact)).not.toBe(deriveFactKey(secondFact))
  })

  test("uses v2 concept and measure semantics for mapped family grouping", () => {
    const firstFact = makeFact({
      factId: "fact:revenue-label-a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      factType: "revenue",
      metricName: "Revenue",
      sources: makeSourcePair(5, "/html/body/p[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:revenue-label-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "revenue",
      metricName: "Total revenue",
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        evidencePackets: [
          makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" }),
          makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
        ],
        packetExtractions: [makeExtraction("packet:section-1"), makeExtraction("packet:table-2")],
      }),
    )

    expect(resolveFactSemanticMapping(firstFact).mappingId).toBe("revenue")
    expect(deriveFactKey(firstFact)).toBe(deriveFactKey(secondFact))
    expect(consolidated.facts).toHaveLength(1)
    expect(consolidated.conflicts).toEqual([])
  })

  test("uses ontology concept ids rather than canonical display names for duplicate selection", () => {
    const firstFact = makeFact({
      factId: "fact:revenue-display-a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      factType: "revenue",
      metricName: "Revenue",
      confidence: 0.6,
      sources: makeSourcePair(5, "/html/body/p[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:revenue-display-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "revenue",
      metricName: "Revenue",
      confidence: 0.95,
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })
    const firstObservation = {
      ...toFactObservation(firstFact),
      concept: {
        ...toFactObservation(firstFact).concept,
        canonicalName: "A display revenue",
      },
    }
    const secondObservation = {
      ...toFactObservation(secondFact),
      concept: {
        ...toFactObservation(secondFact).concept,
        canonicalName: "Z display revenue",
      },
    }

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        observations: [firstObservation, secondObservation],
        evidencePackets: [
          makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" }),
          makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
        ],
        packetExtractions: [makeExtraction("packet:section-1"), makeExtraction("packet:table-2")],
      }),
    )

    expect(consolidated.facts).toHaveLength(1)
    expect(consolidated.conflicts).toEqual([])
    expect(consolidated.facts[0]?.fact.packetId).toBe(secondFact.packetId)
    expect(consolidated.facts[0]?.fact.primaryRecordId).toBe(secondFact.primaryRecordId)
    expect(consolidated.facts[0]?.semanticIdentity.conceptId).toBe("revenue")
    expect(consolidated.facts[0]?.semanticIdentity.conceptDisplayName).toBe("revenue")
    expect(consolidated.facts[0]?.semanticIdentity.conceptCanonicalName).toBe("revenue")
  })

  test("keeps default unmapped grouping on raw labels", () => {
    const firstFact = makeFact({
      factId: "fact:unknown-a",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      factType: "net-change-in-working-capital",
      metricName: "Net change in working capital",
    })
    const secondFact = makeFact({
      factId: "fact:unknown-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "net-change-in-working-capital",
      metricName: "Working capital change",
    })

    expect(resolveFactSemanticMapping(firstFact).mappingId).toBe("default")
    expect(deriveFactKey(firstFact)).not.toBe(deriveFactKey(secondFact))
  })
})
