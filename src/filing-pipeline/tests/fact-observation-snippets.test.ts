import { describe, expect, test } from "bun:test"

import { consolidatePipelineResult } from "../filing-consolidator.js"
import type { SemanticDocument } from "../document-schema.js"
import { toFactObservations } from "../fact-observation-schema.js"
import type { PipelineSuccessBase } from "../pipeline-schema.js"
import { loadSnippetFixture, makeSnippetExtraction, makeSnippetPacket, makeSnippetSources, type SnippetFixture } from "./fact-observation-snippet-fixtures.js"

const emptyLineage = {
  startIndex: 0,
  endIndex: 0,
  xpaths: [],
} as const

const baseDocument: SemanticDocument = {
  fileName: "sample.html",
  html: "<html><body></body></html>",
  tree: {
    nodeId: "document-1",
    kind: "document",
    lineage: emptyLineage,
    metadata: {
      title: null,
      metaTags: [],
    },
    children: [],
  },
  flattened: [],
}

const makePipelineInput = (fixture: SnippetFixture): PipelineSuccessBase => {
  const packetById = new Map(fixture.packets.map((packet) => [packet.packetId, packet] as const))

  const facts = fixture.facts.map((fact) => {
    const packet = packetById.get(fact.packetId)

    if (packet === undefined) {
      throw new Error(`Fixture ${fixture.fixtureId} is missing packet ${fact.packetId}`)
    }

    return {
      ...fact,
      sources: [...makeSnippetSources(packet)],
    }
  })

  return {
    type: "success",
    fileName: fixture.fileName,
    document: {
      ...baseDocument,
      fileName: fixture.fileName,
    },
    documentMetrics: {
      semanticNodeCount: 1,
      sectionCount: 0,
      tableCount: fixture.packets.length,
      flattenedRecordCount: fixture.packets.length,
    },
    blockClassifications: [],
    evidencePackets: fixture.packets.map(makeSnippetPacket),
    packetExtractions: fixture.packets.map((packet) => makeSnippetExtraction(packet.packetId)),
    facts,
    observations: toFactObservations(facts),
    managementQuotes: [],
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
    },
  }
}

describe("Fact observation snippet regressions", () => {
  test("still merges matching-context marketable security duplicates", async () => {
    const fixture = await loadSnippetFixture("anz-duplicate-with-matching-context")
    const consolidated = consolidatePipelineResult(makePipelineInput(fixture))

    expect(consolidated.candidateFacts).toHaveLength(2)
    expect(consolidated.candidateObservations).toHaveLength(2)
    expect(consolidated.facts).toHaveLength(1)
    expect(consolidated.conflicts).toEqual([])
    expect(consolidated.facts[0]?.fact.financialStatementAccount).toBe("Financial assets at amortized cost")
    expect(consolidated.facts[0]?.observation.concept.canonicalName).toBe("marketable-security")
    expect(consolidated.facts[0]?.observation.measure.semantics).toBe("fair-value")
    expect(consolidated.facts[0]?.fact.counterparty).toBe("ANZ New Zealand (Int'l) Limited")
    expect(consolidated.facts[0]?.contributingFactIds).toEqual([
      "fact:anz-amortized-cost-fair-value-duplicate",
      "fact:anz-amortized-cost-fair-value-primary",
    ])
  })

  test("keeps ANZ fair value rows distinct by financial statement account", async () => {
    const fixture = await loadSnippetFixture("anz-cross-table-account-context")
    const consolidated = consolidatePipelineResult(makePipelineInput(fixture))

    expect(fixture.packets.map((packet) => packet.htmlSnippet)).toHaveLength(2)
    expect(consolidated.candidateFacts).toHaveLength(2)
    expect(consolidated.candidateObservations).toHaveLength(2)
    expect(consolidated.facts).toHaveLength(2)
    expect(consolidated.conflicts).toEqual([])
    expect(consolidated.facts.map((fact) => fact.fact.financialStatementAccount).sort()).toEqual([
      "Financial assets at amortized cost",
      "Financial assets at fair value through other comprehensive income",
    ])
  })

  test("keeps TSMC Global ending balance rows distinct by counterparty", async () => {
    const fixture = await loadSnippetFixture("tsmc-note-schedule-row-identity")
    const consolidated = consolidatePipelineResult(makePipelineInput(fixture))

    expect(fixture.packets[0]?.htmlSnippet).toContain("Sumitomo Mitsui Trust Bank, Limited")
    expect(consolidated.candidateFacts).toHaveLength(3)
    expect(consolidated.candidateObservations).toHaveLength(3)
    expect(consolidated.facts).toHaveLength(3)
    expect(consolidated.conflicts).toEqual([])
    expect(consolidated.facts.map((fact) => fact.fact.counterparty).sort()).toEqual([
      "Daimler Trucks Finance North America LLC",
      "General Motors Financial Company, Inc.",
      "Sumitomo Mitsui Trust Bank, Limited",
    ])
  })

  test("keeps Total equity line items distinct from note schedule context", async () => {
    const fixture = await loadSnippetFixture("tsm-total-equity-note-context")
    const consolidated = consolidatePipelineResult(makePipelineInput(fixture))

    expect(consolidated.candidateFacts).toHaveLength(2)
    expect(consolidated.candidateObservations).toHaveLength(2)
    expect(consolidated.facts).toHaveLength(2)
    expect(consolidated.conflicts).toEqual([])
    expect(consolidated.facts.map((fact) => fact.fact.noteTopic)).toEqual([
      null,
      "Employee restricted shares",
    ])
  })

  test("keeps selected TSM filing-level conflict buckets out of consolidated conflicts", async () => {
    const fixture = await loadSnippetFixture("tsm-selected-conflict-buckets")
    const consolidated = consolidatePipelineResult(makePipelineInput(fixture))

    expect(consolidated.candidateFacts).toHaveLength(6)
    expect(consolidated.candidateObservations).toHaveLength(6)
    expect(consolidated.facts).toHaveLength(6)
    expect(consolidated.conflicts).toEqual([])
    expect(consolidated.candidateFacts.some((fact) => fact.metricName.includes("Investment Amounts Authorized by Investment Commission, MOEA"))).toBe(
      false,
    )
    expect(consolidated.facts.filter((fact) => fact.fact.factType === "marketable-securities-fair-value")).toHaveLength(2)
    expect(consolidated.facts.filter((fact) => fact.fact.factType === "marketable-securities-ending-balance")).toHaveLength(3)
    expect(consolidated.facts.filter((fact) => fact.fact.factType === "total-equity")).toHaveLength(1)
  })
})
