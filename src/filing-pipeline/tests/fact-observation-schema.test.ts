import { describe, expect, test } from "bun:test"

import { Schema } from "effect"

import { FactObservation, toFactObservation } from "../fact-observation-schema.js"
import type { ExtractedFact } from "../fact-schema.js"

const makeFact = (overrides?: Partial<ExtractedFact>): ExtractedFact => ({
  factId: "fact:test",
  packetId: "packet:test",
  primaryRecordId: "table-123",
  factType: "revenue",
  metricName: "Revenue",
  value: {
    kind: "money",
    amount: "100",
    currency: "USD",
    scale: "millions",
  },
  period: {
    label: "Q4 2025",
    fiscalPeriod: "Q4",
    fiscalYear: 2025,
  },
  segmentName: null,
  financialStatementAccount: null,
  counterparty: null,
  rowLabel: null,
  columnLabel: null,
  noteTopic: null,
  accountingBasis: "gaap",
  temporalKind: "actual",
  evidenceBlockIds: ["table-123"],
  confidence: 0.95,
  sources: [
    {
      type: "xpath",
      value: "/html/body/table[1]",
    },
  ],
  ...overrides,
})

describe("fact observation schema", () => {
  test("adapts marketable security facts with semantic concept and measure fields", async () => {
    const observation = toFactObservation(
      makeFact({
        factType: "marketable-securities-fair-value",
        metricName: "Fair Value",
        segmentName: "ANZ New Zealand (Int'l) Limited",
        financialStatementAccount: "Financial assets at amortized cost",
        counterparty: "ANZ New Zealand (Int'l) Limited",
        rowLabel: "ANZ New Zealand (Int'l) Limited",
        columnLabel: "Fair Value",
        noteTopic: "Financial assets",
        value: {
          kind: "money",
          amount: "3,252",
          currency: "USD",
          scale: "thousands",
        },
      }),
    )

    expect(observation.concept).toEqual({
      canonicalName: "marketable-security",
      taxonomyName: "stockstory-fact-ontology-v2",
      ontology: {
        ontologyName: "stockstory-fact-ontology-v2",
        conceptId: "marketable-security",
      },
      rawMetricName: "Fair Value",
    })
    expect(observation.measure).toEqual({
      kind: "monetary",
      amount: "3,252",
      currency: "USD",
      scale: "thousands",
      semantics: "fair-value",
    })
    expect(observation.context.counterparty).toBe("ANZ New Zealand (Int'l) Limited")
    expect(observation.context.tableId).toBe("table-123")

    const decoded = await Schema.decodeUnknownPromise(FactObservation)(observation)
    expect(decoded).toEqual(observation)
  })

  test("adapts guidance facts to text measures with guidance semantics", () => {
    const observation = toFactObservation(
      makeFact({
        factType: "revenue-guidance",
        metricName: "Revenue",
        temporalKind: "guidance",
        period: {
          label: "Full Year",
          fiscalPeriod: "FY",
          fiscalYear: 2026,
        },
        value: {
          kind: "text",
          value: "$273.0 - $276.0 million",
        },
      }),
    )

    expect(observation.concept.canonicalName).toBe("revenue")
    expect(observation.measure).toEqual({
      kind: "text",
      value: "$273.0 - $276.0 million",
      semantics: "guidance-range",
    })
    expect(observation.context.temporalKind).toBe("guidance")
  })

  test("uses factId as the stable migration observation id", () => {
    const fact = makeFact({
      factId: "fact:stable-id",
      packetId: "packet:stable-id",
      primaryRecordId: "section-123",
    })

    const observation = toFactObservation(fact)

    expect(observation.observationId).toBe(fact.factId)
    expect(observation.provenance.packetId).toBe(fact.packetId)
  })

  test("uses default semantic mapping for unmapped facts", () => {
    const observation = toFactObservation(
      makeFact({
        factType: "net-change-in-working-capital",
        metricName: "Net change in working capital",
        value: {
          kind: "number",
          value: "12",
          unit: null,
          scale: null,
        },
      }),
    )

    expect(observation.concept.canonicalName).toBe("unknown")
    expect(observation.concept.taxonomyName).toBeNull()
    expect(observation.concept.ontology).toBeNull()
    expect(observation.measure).toEqual({
      kind: "numeric",
      value: "12",
      unit: null,
      scale: null,
      semantics: "other",
    })
  })
})
