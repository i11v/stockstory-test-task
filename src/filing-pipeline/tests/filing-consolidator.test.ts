import { describe, expect, test } from "bun:test"

import {
  consolidatePipelineResult,
  deriveFactKey,
  parseFilingIdentityFromFileName,
} from "../filing-consolidator.js"
import type { SemanticDocument } from "../document-schema.js"
import type { EvidencePacket } from "../evidence-reconciler.js"
import type { ExtractedFact, PacketExtractionRecord, SourceReference } from "../fact-schema.js"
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
  readonly amount?: string
  readonly confidence?: number
  readonly evidenceBlockIds?: ReadonlyArray<string>
  readonly sources?: ReadonlyArray<SourceReference>
}): ExtractedFact => ({
  factId: input.factId,
  packetId: input.packetId,
  primaryRecordId: input.primaryRecordId,
  factType: "revenue",
  metricName: "Revenue",
  value: {
    kind: "money",
    amount: input.amount ?? "100",
    currency: "USD",
    scale: "millions",
  },
  period: {
    label: "Q4 2025",
    fiscalPeriod: "Q4",
    fiscalYear: 2025,
  },
  segmentName: null,
  accountingBasis: "gaap",
  temporalKind: "actual",
  evidenceBlockIds: [...(input.evidenceBlockIds ?? [input.primaryRecordId])],
  confidence: input.confidence ?? 0.95,
  sources: [...(input.sources ?? [])],
})

const makePipelineInput = (input: {
  readonly fileName?: string
  readonly facts: ReadonlyArray<ExtractedFact>
  readonly evidencePackets?: ReadonlyArray<EvidencePacket>
  readonly packetExtractions?: ReadonlyArray<PacketExtractionRecord>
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
    expect(consolidated.facts[0]).toEqual({
      factKey: deriveFactKey(leftFact),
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
      contributingFactIds: ["fact:section", "fact:table"],
    })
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
    expect(consolidated.conflicts[0]?.reason).toBe("conflicting-values")
    expect(consolidated.conflicts[0]?.candidates).toEqual([secondFact, firstFact])
    expect(consolidated.candidateFacts).toEqual([firstFact, secondFact])
  })
})
