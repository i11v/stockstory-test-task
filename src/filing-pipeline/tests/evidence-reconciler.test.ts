import { describe, expect, test } from "bun:test"
import { Effect } from "effect"

import type { FlattenedRecord, SemanticDocument } from "../document-schema.js"
import type { BlockClassificationRecord, BlockClassificationResult } from "../evidence-classifier.js"
import { reconcileEvidencePackets } from "../evidence-reconciler.js"

const makeRecord = (input: {
  readonly recordId: string
  readonly kind: FlattenedRecord["kind"]
  readonly html: string
  readonly text: string
}): FlattenedRecord => {
  const baseRecord = {
    recordId: input.recordId,
    kind: input.kind,
    semanticNodeId: input.recordId,
    lineage: {
      startIndex: 0,
      endIndex: input.html.length,
      xpaths: [],
    },
    html: input.html,
    text: input.text,
  } as const

  if (input.kind === "section") {
    return {
      ...baseRecord,
      kind: "section",
      headingNodeIds: [],
      childNodeIds: [],
    }
  }

  return {
    ...baseRecord,
    kind: "table",
  }
}

const makeDocument = (records: ReadonlyArray<FlattenedRecord>): SemanticDocument => ({
  fileName: "sample.html",
  html: records.map((record) => record.html).join(""),
  tree: {
    nodeId: "document-1",
    kind: "document",
    lineage: {
      startIndex: 0,
      endIndex: records.reduce((total, record) => total + record.html.length, 0),
      xpaths: [],
    },
    metadata: {
      title: null,
      metaTags: [],
    },
    children: [],
  },
  flattened: records,
})

const makeClassificationResult = (overrides?: Partial<BlockClassificationResult>): BlockClassificationResult => ({
  usefulness: 2,
  supportScore: 0,
  targetBlockId: null,
  rationale: 'Current block is useful because "revenue increased 20%" states the fact directly.',
  ...overrides,
})

const makeClassificationRecord = (
  records: ReadonlyArray<FlattenedRecord>,
  index: number,
  overrides?: Partial<BlockClassificationResult> & {
    readonly usedFallback?: boolean
    readonly errorMessage?: string | null
  },
): BlockClassificationRecord => {
  const current = records[index]

  if (current === undefined) {
    throw new RangeError(`No record exists at index ${index}`)
  }

  const previous = index > 0 ? records[index - 1]! : null
  const next = index < records.length - 1 ? records[index + 1]! : null
  const { usedFallback = false, errorMessage = null, ...resultOverrides } = overrides ?? {}

  return {
    context: {
      current: {
        blockId: current.recordId,
        kind: current.kind,
        markupHtml: current.html,
      },
      previous:
        previous === null
          ? null
          : {
              blockId: previous.recordId,
              kind: previous.kind,
              markupHtml: previous.html,
            },
      next:
        next === null
          ? null
          : {
              blockId: next.recordId,
              kind: next.kind,
              markupHtml: next.html,
            },
    },
    result: makeClassificationResult(resultOverrides),
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
    },
    usageEvents: [],
    usedFallback,
    errorMessage,
  }
}

const reconcile = (
  document: SemanticDocument,
  blockClassifications: ReadonlyArray<BlockClassificationRecord>,
) => Effect.runPromise(reconcileEvidencePackets(document, blockClassifications))

describe("EvidenceReconciler", () => {
  test("keeps a useful standalone section as a one-block packet", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<p>Revenue increased 20% year over year.</p>",
        text: "Revenue increased 20% year over year.",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [makeClassificationRecord(records, 0)])

    expect(packets).toHaveLength(1)
    expect(packets[0]).toMatchObject({
      primaryRecordId: "section-1",
      primaryKind: "section",
      blockIds: ["section-1"],
      usedFallback: false,
    })
    expect(packets[0]?.blocks).toHaveLength(1)
    expect(packets[0]?.blocks[0]?.role).toBe("primary")
  })

  test("keeps a useful standalone table as a one-block packet", async () => {
    const records = [
      makeRecord({
        recordId: "table-1",
        kind: "table",
        html: "<table><tr><td>Revenue</td><td>$100M</td></tr></table>",
        text: "Revenue\n$100M",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [makeClassificationRecord(records, 0)])

    expect(packets).toHaveLength(1)
    expect(packets[0]).toMatchObject({
      primaryRecordId: "table-1",
      primaryKind: "table",
      blockIds: ["table-1"],
    })
  })

  test("attaches a support-only heading to the target table packet", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<h2>Financial Measures (Non-IFRS)</h2>",
        text: "Financial Measures (Non-IFRS)",
      }),
      makeRecord({
        recordId: "table-2",
        kind: "table",
        html: "<table><tr><td>Adjusted EBITDA</td><td>$92.3M</td></tr></table>",
        text: "Adjusted EBITDA\n$92.3M",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [
      makeClassificationRecord(records, 0, {
        usefulness: 0,
        supportScore: 2,
        targetBlockId: "table-2",
      }),
      makeClassificationRecord(records, 1),
    ])

    expect(packets).toHaveLength(1)
    expect(packets[0]?.primaryRecordId).toBe("table-2")
    expect(packets[0]?.blockIds).toEqual(["section-1", "table-2"])
    expect(packets[0]?.blocks.map((block) => block.role)).toEqual(["support", "primary"])
  })

  test("keeps weak-support blocks standalone and also attaches them as context", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<p>See the reconciliation table below for more detail.</p>",
        text: "See the reconciliation table below for more detail.",
      }),
      makeRecord({
        recordId: "table-2",
        kind: "table",
        html: "<table><tr><td>Adjusted operating income</td><td>$50M</td></tr></table>",
        text: "Adjusted operating income\n$50M",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [
      makeClassificationRecord(records, 0, {
        usefulness: 1,
        supportScore: 1,
        targetBlockId: "table-2",
      }),
      makeClassificationRecord(records, 1),
    ])

    expect(packets).toHaveLength(2)
    expect(packets[0]).toMatchObject({
      primaryRecordId: "section-1",
      blockIds: ["section-1"],
    })
    expect(packets[1]).toMatchObject({
      primaryRecordId: "table-2",
      blockIds: ["section-1", "table-2"],
    })
    expect(packets[1]?.blocks[0]?.role).toBe("context")
    expect(packets[1]?.blocks[1]?.role).toBe("primary")
  })

  test("promotes an orphan strong-support block to a standalone packet", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<p>Adjusted figures are described below.</p>",
        text: "Adjusted figures are described below.",
      }),
      makeRecord({
        recordId: "section-2",
        kind: "section",
        html: "<p>More context for the adjusted figures.</p>",
        text: "More context for the adjusted figures.",
      }),
      makeRecord({
        recordId: "table-3",
        kind: "table",
        html: "<table><tr><td>Adjusted EBITDA</td><td>$92.3M</td></tr></table>",
        text: "Adjusted EBITDA\n$92.3M",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [
      makeClassificationRecord(records, 0, {
        usefulness: 0,
        supportScore: 2,
        targetBlockId: "section-2",
      }),
      makeClassificationRecord(records, 1, {
        usefulness: 0,
        supportScore: 2,
        targetBlockId: "table-3",
      }),
      makeClassificationRecord(records, 2),
    ])

    expect(packets).toHaveLength(2)
    expect(packets[0]).toMatchObject({
      primaryRecordId: "section-1",
      blockIds: ["section-1"],
    })
    expect(packets[0]?.blocks[0]?.role).toBe("primary")
    expect(packets[1]).toMatchObject({
      primaryRecordId: "table-3",
      blockIds: ["section-2", "table-3"],
    })
  })

  test("normalizes self-links to standalone packets", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<p>Guidance details are listed below.</p>",
        text: "Guidance details are listed below.",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [
      makeClassificationRecord(records, 0, {
        usefulness: 0,
        supportScore: 1,
        targetBlockId: "section-1",
      }),
    ])

    expect(packets).toHaveLength(1)
    expect(packets[0]?.blockIds).toEqual(["section-1"])
    expect(packets[0]?.blocks[0]?.role).toBe("primary")
  })

  test("suppresses useless unrelated blocks", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<p>Contacts: ir@example.com</p>",
        text: "Contacts: ir@example.com",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [
      makeClassificationRecord(records, 0, {
        usefulness: 0,
        supportScore: 0,
        targetBlockId: null,
      }),
    ])

    expect(packets).toEqual([])
  })

  test("keeps fallback-classified blocks visible and marks packet fallback usage", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<p>Revenue increased 20% year over year.</p>",
        text: "Revenue increased 20% year over year.",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [
      makeClassificationRecord(records, 0, {
        usefulness: 1,
        usedFallback: true,
        errorMessage: "backend exploded",
      }),
    ])

    expect(packets).toHaveLength(1)
    expect(packets[0]?.usedFallback).toBe(true)
    expect(packets[0]?.blocks[0]?.classification.usedFallback).toBe(true)
  })

  test("orders packets and packet blocks by original document position", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<h2>Adjusted Metrics</h2>",
        text: "Adjusted Metrics",
      }),
      makeRecord({
        recordId: "table-2",
        kind: "table",
        html: "<table><tr><td>Adjusted EBITDA</td><td>$92.3M</td></tr></table>",
        text: "Adjusted EBITDA\n$92.3M",
      }),
      makeRecord({
        recordId: "section-3",
        kind: "section",
        html: "<p>Revenue increased 20% year over year.</p>",
        text: "Revenue increased 20% year over year.",
      }),
    ] as const

    const packets = await reconcile(makeDocument(records), [
      makeClassificationRecord(records, 0, {
        usefulness: 0,
        supportScore: 2,
        targetBlockId: "table-2",
      }),
      makeClassificationRecord(records, 1),
      makeClassificationRecord(records, 2),
    ])

    expect(packets.map((packet) => packet.primaryRecordId)).toEqual(["table-2", "section-3"])
    expect(packets[0]?.blockIds).toEqual(["section-1", "table-2"])
  })

  test("fails when classifications do not align with flattened records", async () => {
    const records = [
      makeRecord({
        recordId: "section-1",
        kind: "section",
        html: "<p>Revenue increased 20% year over year.</p>",
        text: "Revenue increased 20% year over year.",
      }),
    ] as const

    await expect(reconcile(makeDocument(records), [])).rejects.toMatchObject({
      _tag: "EvidenceReconciliationError",
    })
  })
})
