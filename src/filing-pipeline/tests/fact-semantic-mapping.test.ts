import { describe, expect, test } from "bun:test"

import { resolveFactSemanticMapping } from "../fact-semantic-mapping.js"
import type { ExtractedFact } from "../fact-schema.js"

const makeFact = (overrides?: Partial<ExtractedFact>): ExtractedFact => ({
  factId: "fact:test",
  packetId: "packet:test",
  primaryRecordId: "record:test",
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
  evidenceBlockIds: ["record:test"],
  confidence: 0.95,
  sources: [],
  ...overrides,
})

describe("fact semantic mapping", () => {
  test("resolves marketable security facts to the specific semantic mapping", () => {
    const mapping = resolveFactSemanticMapping(
      makeFact({
        factType: "marketable-securities-fair-value",
        metricName: "Fair Value",
      }),
    )

    expect(mapping.mappingId).toBe("marketable-securities-fair-value")
    expect(mapping.family).toBe("marketable-security")
    expect(mapping.ontologyName).toBe("stockstory-fact-ontology-v2")
    expect(mapping.conceptId).toBe("marketable-security")
    expect(mapping.conceptCanonicalName).toBe("marketable-security")
    expect(mapping.measureSemantics).toBe("fair-value")
    expect(mapping.identityFields).toContain("conceptOntologyName")
    expect(mapping.identityFields).toContain("conceptId")
    expect(mapping.identityFields).toContain("measureSemantics")
    expect(mapping.identityFields).toContain("counterparty")
  })

  test("resolves guidance facts before headline fact mappings", () => {
    const mapping = resolveFactSemanticMapping(
      makeFact({
        factType: "revenue-guidance",
        metricName: "Revenue",
        temporalKind: "guidance",
        period: {
          label: "Full Year",
          fiscalPeriod: "FY",
          fiscalYear: 2026,
        },
      }),
    )

    expect(mapping.mappingId).toBe("revenue-guidance")
    expect(mapping.family).toBe("guidance")
    expect(mapping.conceptId).toBe("revenue")
    expect(mapping.conceptCanonicalName).toBe("revenue")
    expect(mapping.measureSemantics).toBe("guidance-range")
  })

  test("resolves total equity to contextual headline grouping", () => {
    const mapping = resolveFactSemanticMapping(
      makeFact({
        factType: "total-equity",
        metricName: "Total equity",
      }),
    )

    expect(mapping.mappingId).toBe("total-equity")
    expect(mapping.family).toBe("contextual-headline-line-item")
    expect(mapping.measureSemantics).toBe("balance")
    expect(mapping.identityFields).toContain("noteTopic")
  })

  test("falls back to default mapping for unmapped fact types", () => {
    const mapping = resolveFactSemanticMapping(
      makeFact({
        factType: "net-change-in-working-capital",
        metricName: "Net change in working capital",
      }),
    )

    expect(mapping.mappingId).toBe("default")
    expect(mapping.family).toBe("default")
    expect(mapping.ontologyName).toBeNull()
    expect(mapping.conceptId).toBe("unknown")
    expect(mapping.conceptCanonicalName).toBe("unknown")
    expect(mapping.measureSemantics).toBe("other")
    expect(mapping.identityFields).toContain("factType")
    expect(mapping.identityFields).toContain("rawMetricName")
  })
})
