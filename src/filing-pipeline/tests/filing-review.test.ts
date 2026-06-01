import { describe, expect, test } from "bun:test"

import { Schema } from "effect"

import { consolidatePipelineResult } from "../filing-consolidator.js"
import { toFactObservations } from "../fact-observation-schema.js"
import { FilingReview, buildFilingReview } from "../filing-review.js"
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
        usedFallback: false,
        errorMessage: null,
      },
    },
  ],
  usedFallback: false,
})

const makeExtraction = (packetId: string): PacketExtractionRecord => ({
  packetId,
  facts: [],
  narrative: [],
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  },
  usedFallback: false,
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
  readonly financialStatementAccount?: ExtractedFact["financialStatementAccount"]
  readonly counterparty?: ExtractedFact["counterparty"]
  readonly rowLabel?: ExtractedFact["rowLabel"]
  readonly columnLabel?: ExtractedFact["columnLabel"]
  readonly noteTopic?: ExtractedFact["noteTopic"]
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
  period: {
    label: "Q4 2025",
    fiscalPeriod: "Q4",
    fiscalYear: 2025,
  },
  segmentName: null,
  financialStatementAccount: input.financialStatementAccount ?? null,
  counterparty: input.counterparty ?? null,
  rowLabel: input.rowLabel ?? null,
  columnLabel: input.columnLabel ?? null,
  noteTopic: input.noteTopic ?? null,
  accountingBasis: "gaap",
  temporalKind: "actual",
  evidenceBlockIds: [input.primaryRecordId],
  confidence: input.confidence ?? 0.95,
  sources: [...(input.sources ?? [])],
})

const makePipelineInput = (input: {
  readonly facts: ReadonlyArray<ExtractedFact>
  readonly evidencePackets: ReadonlyArray<EvidencePacket>
  readonly narrative?: ReadonlyArray<NarrativeItem>
}): PipelineSuccessBase => ({
  type: "success",
  fileName: "WEAV_2025_Q4.html",
  document: {
    ...baseDocument,
    fileName: "WEAV_2025_Q4.html",
  },
  documentMetrics: {
    semanticNodeCount: 1,
    sectionCount: 0,
    tableCount: 0,
    flattenedRecordCount: 0,
  },
  blockClassifications: [],
  evidencePackets: [...input.evidencePackets],
  packetExtractions: input.evidencePackets.map((packet) => makeExtraction(packet.packetId)),
  facts: [...input.facts],
  observations: toFactObservations(input.facts),
  narrative: [...(input.narrative ?? [])],
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  },
})

describe("filing review", () => {
  test("builds accepted fact review entries from observations", async () => {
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
      sources: makeSourcePair(10, "/html/body/p[1]"),
    })
    const rightFact = makeFact({
      factId: "fact:table",
      packetId: tablePacket.packetId,
      primaryRecordId: tablePacket.primaryRecordId,
      confidence: 0.97,
      sources: makeSourcePair(20, "/html/body/table[1]"),
    })

    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [leftFact, rightFact],
        evidencePackets: [sectionPacket, tablePacket],
      }),
    )
    const review = buildFilingReview(consolidated)

    expect(review.narrative).toEqual([])
    expect(review.acceptedFacts).toHaveLength(1)
    expect(review.acceptedFacts[0]?.observation).toMatchObject({
      observationId: "fact:table",
      conceptDisplayName: "revenue",
      conceptCanonicalName: "revenue",
      conceptOntologyName: "stockstory-fact-ontology-v2",
      conceptId: "revenue",
      measureSemantics: "other",
      measureValue: "100",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
    })
    expect(review.acceptedFacts[0]?.contributingFactIds).toEqual(["fact:section", "fact:table"])

    const decoded = await Schema.decodeUnknownPromise(FilingReview)(review)
    expect(decoded).toEqual(review)
  })

  test("builds conflict review entries from candidate observations instead of raw facts", () => {
    const firstFact = makeFact({
      factId: "fact:marketable-a",
      packetId: "packet:table-1",
      primaryRecordId: "table-1",
      factType: "marketable-securities-fair-value",
      metricName: "Fair Value",
      amount: "3,252",
      confidence: 0.94,
      financialStatementAccount: "Financial assets at amortized cost",
      counterparty: "ANZ New Zealand (Int'l) Limited",
      rowLabel: "ANZ New Zealand (Int'l) Limited",
      columnLabel: "Fair value",
      noteTopic: "Financial assets",
      sources: makeSourcePair(10, "/html/body/table[1]"),
    })
    const secondFact = makeFact({
      factId: "fact:marketable-b",
      packetId: "packet:table-2",
      primaryRecordId: "table-2",
      factType: "marketable-securities-fair-value",
      metricName: "Fair Value",
      amount: "4,724",
      confidence: 0.99,
      financialStatementAccount: "Financial assets at amortized cost",
      counterparty: "ANZ New Zealand (Int'l) Limited",
      rowLabel: "ANZ New Zealand (Int'l) Limited",
      columnLabel: "Fair value",
      noteTopic: "Financial assets",
      sources: makeSourcePair(20, "/html/body/table[2]"),
    })
    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [firstFact, secondFact],
        evidencePackets: [
          makePacket({ packetId: "packet:table-1", primaryRecordId: "table-1", primaryKind: "table" }),
          makePacket({ packetId: "packet:table-2", primaryRecordId: "table-2", primaryKind: "table" }),
        ],
      }),
    )

    const review = buildFilingReview(consolidated)

    expect(review.narrative).toEqual([])
    expect(review.conflicts).toHaveLength(1)
    expect(review.conflicts[0]?.candidates).toEqual([
      {
        observationId: "fact:marketable-b",
        conceptDisplayName: "marketable-security",
        conceptCanonicalName: "marketable-security",
        conceptOntologyName: "stockstory-fact-ontology-v2",
        conceptId: "marketable-security",
        rawMetricName: "Fair Value",
        measureKind: "monetary",
        measureSemantics: "fair-value",
        measureValue: "4,724",
        periodLabel: "Q4 2025",
        reportingEntity: null,
        financialStatementAccount: "Financial assets at amortized cost",
        counterparty: "ANZ New Zealand (Int'l) Limited",
        rowLabel: "ANZ New Zealand (Int'l) Limited",
        columnLabel: "Fair value",
        noteTopic: "Financial assets",
        tableId: "table-2",
        packetId: "packet:table-2",
        primaryRecordId: "table-2",
        confidence: 0.99,
      },
      {
        observationId: "fact:marketable-a",
        conceptDisplayName: "marketable-security",
        conceptCanonicalName: "marketable-security",
        conceptOntologyName: "stockstory-fact-ontology-v2",
        conceptId: "marketable-security",
        rawMetricName: "Fair Value",
        measureKind: "monetary",
        measureSemantics: "fair-value",
        measureValue: "3,252",
        periodLabel: "Q4 2025",
        reportingEntity: null,
        financialStatementAccount: "Financial assets at amortized cost",
        counterparty: "ANZ New Zealand (Int'l) Limited",
        rowLabel: "ANZ New Zealand (Int'l) Limited",
        columnLabel: "Fair value",
        noteTopic: "Financial assets",
        tableId: "table-1",
        packetId: "packet:table-1",
        primaryRecordId: "table-1",
        confidence: 0.94,
      },
    ])
  })

  test("includes narrative items in review output", async () => {
    const narrativeItem: NarrativeItem = {
      narrativeId: "narrative:ceo-1",
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      kind: "management-quote",
      speakerName: "Jane Doe",
      speakerRole: "Chief Executive Officer",
      text: "We are entering 2026 with strong demand and healthy momentum.",
      topic: "guidance",
      confidence: 0.93,
      evidenceBlockIds: ["section-1"],
      sources: makeSourcePair(10, "/html/body/p[1]"),
    }
    const consolidated = consolidatePipelineResult(
      makePipelineInput({
        facts: [],
        evidencePackets: [makePacket({ packetId: "packet:section-1", primaryRecordId: "section-1", primaryKind: "section" })],
        narrative: [narrativeItem],
      }),
    )
    const review = buildFilingReview(consolidated)

    expect(review.narrative).toEqual([
      {
        narrativeId: "narrative:ceo-1",
        kind: "management-quote",
        text: "We are entering 2026 with strong demand and healthy momentum.",
        speakerName: "Jane Doe",
        speakerRole: "Chief Executive Officer",
        topic: "guidance",
        packetId: "packet:section-1",
        primaryRecordId: "section-1",
        confidence: 0.93,
      },
    ])

    const decoded = await Schema.decodeUnknownPromise(FilingReview)(review)
    expect(decoded).toEqual(review)
  })
})
