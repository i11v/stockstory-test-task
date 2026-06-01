import type { EvidencePacket } from "../evidence-reconciler.js"
import type { ExtractedFact, ExtractedFactCandidate, PacketExtractionRecord, SourceReference } from "../fact-schema.js"

export type SnippetPacketFixture = {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly primaryKind: "section" | "table"
  readonly startOffset: number
  readonly endOffset: number
  readonly xpath: string
  readonly textSnippet: string
  readonly htmlSnippet: string
}

export type SnippetFixture = {
  readonly fixtureId: string
  readonly description: string
  readonly fileName: string
  readonly packets: ReadonlyArray<SnippetPacketFixture>
  readonly facts: ReadonlyArray<Omit<ExtractedFact, "sources">>
}

type SnippetFactCandidate = Omit<ExtractedFactCandidate, "evidenceBlockIds"> & {
  readonly evidenceBlockIds?: ReadonlyArray<string>
}

export const loadSnippetFixture = async (name: string): Promise<SnippetFixture> =>
  (await Bun.file(new URL(`./fixtures/fact-observation-v2/${name}.json`, import.meta.url)).json()) as SnippetFixture

export const makeSnippetPacket = (packet: SnippetPacketFixture): EvidencePacket => ({
  packetId: packet.packetId,
  primaryRecordId: packet.primaryRecordId,
  primaryKind: packet.primaryKind,
  blockIds: [packet.primaryRecordId],
  blocks: [
    {
      recordId: packet.primaryRecordId,
      kind: packet.primaryKind,
      role: "primary",
      text: packet.textSnippet,
      html: packet.htmlSnippet,
      lineage: {
        startIndex: packet.startOffset,
        endIndex: packet.endOffset,
        xpaths: [packet.xpath],
      },
      classification: {
        context: {
          current: {
            blockId: packet.primaryRecordId,
            kind: packet.primaryKind,
            markupHtml: packet.htmlSnippet,
          },
          previous: null,
          next: null,
        },
        result: {
          usefulness: 2,
          supportScore: 0,
          targetBlockId: null,
          rationale: "snippet fixture",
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

export const makeSnippetExtraction = (packetId: string): PacketExtractionRecord => ({
  packetId,
  facts: [],
  managementQuotes: [],
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  },
  usedFallback: false,
  errorMessage: null,
})

export const makeSnippetSources = (packet: SnippetPacketFixture): ReadonlyArray<SourceReference> => [
  {
    type: "offset-range",
    startOffset: packet.startOffset,
    endOffset: packet.endOffset,
  },
  {
    type: "xpath",
    value: packet.xpath,
  },
]

export const makeSnippetCandidate = (fact: Omit<ExtractedFact, "sources">): SnippetFactCandidate => ({
  factType: fact.factType,
  metricName: fact.metricName,
  value: fact.value,
  period: fact.period,
  segmentName: fact.segmentName,
  financialStatementAccount: fact.financialStatementAccount,
  counterparty: fact.counterparty,
  rowLabel: fact.rowLabel,
  columnLabel: fact.columnLabel,
  noteTopic: fact.noteTopic,
  accountingBasis: fact.accountingBasis,
  temporalKind: fact.temporalKind,
  evidenceBlockIds: fact.evidenceBlockIds,
  confidence: fact.confidence,
})
