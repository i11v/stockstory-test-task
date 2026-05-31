import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"

import { pipelineLlmRequestLimiterLayer } from "../../llm-request-limiter.js"
import type { BlockClassificationRecord, BlockClassificationResult } from "../evidence-classifier.js"
import {
  buildExtractorInputPacket,
  buildPacketExtractionPrompt,
  evidenceExtractorLayer,
  EvidenceExtractor,
  materializePacketFacts,
} from "../evidence-extractor.js"
import type { EvidencePacket, EvidencePacketBlock } from "../evidence-reconciler.js"
import type { ExtractedFactCandidate } from "../fact-schema.js"

const makeClassificationResult = (overrides?: Partial<BlockClassificationResult>): BlockClassificationResult => ({
  usefulness: 2,
  supportScore: 0,
  targetBlockId: null,
  rationale: 'Current block is useful because "revenue increased 20%" states the fact directly.',
  ...overrides,
})

const makeClassificationRecord = (recordId: string, overrides?: Partial<BlockClassificationResult>): BlockClassificationRecord => ({
  context: {
    current: {
      blockId: recordId,
      kind: recordId.startsWith("table-") ? "table" : "section",
      markupHtml: `<div>${recordId}</div>`,
    },
    previous: null,
    next: null,
  },
  result: makeClassificationResult(overrides),
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  },
  usageEvents: [],
  usedFallback: false,
  errorMessage: null,
})

const makePacketBlock = (input: {
  readonly recordId: string
  readonly kind: EvidencePacketBlock["kind"]
  readonly role: EvidencePacketBlock["role"]
  readonly text: string
  readonly html: string
  readonly startIndex: number
  readonly endIndex: number
  readonly xpaths?: ReadonlyArray<string>
}): EvidencePacketBlock => ({
  recordId: input.recordId,
  kind: input.kind,
  role: input.role,
  text: input.text,
  html: input.html,
  lineage: {
    startIndex: input.startIndex,
    endIndex: input.endIndex,
    xpaths: [...(input.xpaths ?? [])],
  },
  classification: makeClassificationRecord(input.recordId),
})

const samplePacket: EvidencePacket = {
  packetId: "packet:table-2",
  primaryRecordId: "table-2",
  primaryKind: "table",
  blockIds: ["section-1", "table-2"],
  blocks: [
    makePacketBlock({
      recordId: "section-1",
      kind: "section",
      role: "support",
      text: "Financial Measures (Non-GAAP)",
      html: "<h2>Financial Measures (Non-GAAP)</h2>",
      startIndex: 0,
      endIndex: 38,
      xpaths: ["/html/body/h2[1]"],
    }),
    makePacketBlock({
      recordId: "table-2",
      kind: "table",
      role: "primary",
      text: "Adjusted EBITDA\n$92.3 million",
      html: "<table><tr><td>Adjusted EBITDA</td><td>$92.3 million</td></tr></table>",
      startIndex: 39,
      endIndex: 112,
      xpaths: ["/html/body/table[1]"],
    }),
  ],
  usedFallback: false,
}

const cashFlowStatementPacket: EvidencePacket = {
  packetId: "packet:table-10",
  primaryRecordId: "table-10",
  primaryKind: "table",
  blockIds: ["table-10"],
  blocks: [
    makePacketBlock({
      recordId: "table-10",
      kind: "table",
      role: "primary",
      text: "Condensed Consolidated Statements of Cash Flows (Unaudited, in millions) Net cash provided by operating activities $374 Net change in working capital $(274) Cash and cash equivalents at the end of the period $1,809",
      html: "<table></table>",
      startIndex: 0,
      endIndex: 200,
      xpaths: ["/html/body/table[2]"],
    }),
  ],
  usedFallback: false,
}

const makeCandidate = (overrides?: Partial<ExtractedFactCandidate>): ExtractedFactCandidate => ({
  factType: "adjusted-ebitda",
  metricName: "Adjusted EBITDA",
  value: {
    kind: "money",
    amount: "92.3",
    currency: "USD",
    scale: "millions",
  },
  period: {
    label: "Q4 2025",
    fiscalPeriod: "Q4",
    fiscalYear: 2025,
  },
  segmentName: null,
  accountingBasis: "non-gaap",
  temporalKind: "actual",
  evidenceBlockIds: ["table-2", "section-1"],
  confidence: 0.98,
  ...overrides,
})

const makeClientResponse = (
  content: string,
  usage?: OpenAiClient.CreateResponse200["usage"],
): OpenAiClient.CreateResponse200 => ({
  id: "cmpl-test",
  model: "test-model",
  created: 0,
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      message: {
        role: "assistant",
        content,
      },
    },
  ],
  usage: usage ?? null,
})

const makeClientLayer = (
  createResponse: OpenAiClient.Service["createResponse"],
): Layer.Layer<OpenAiClient.OpenAiClient> =>
  Layer.succeed(OpenAiClient.OpenAiClient, {
    client: {} as OpenAiClient.Service["client"],
    createResponse,
    createResponseStream: () => Effect.die(new Error("Streaming is not used in this test")),
    createEmbedding: () => Effect.die(new Error("Embeddings are not used in this test")),
  })

const runExtractorEffect = <A>(
  effect: Effect.Effect<A, never, EvidenceExtractor>,
  clientLayer: Layer.Layer<OpenAiClient.OpenAiClient>,
): Promise<A> => {
  const extractorLayer = evidenceExtractorLayer({ model: "test-model" }).pipe(
    Layer.provideMerge(clientLayer),
    Layer.provideMerge(pipelineLlmRequestLimiterLayer()),
  )

  return effect.pipe(Effect.provide(extractorLayer), Effect.runPromise)
}

describe("EvidenceExtractor", () => {
  test("builds extractor input and prompt with ordered packet blocks", () => {
    const inputPacket = buildExtractorInputPacket(samplePacket)
    const prompt = buildPacketExtractionPrompt(samplePacket)

    expect(inputPacket.packetId).toBe("packet:table-2")
    expect(inputPacket.blocks.map((block) => block.recordId)).toEqual(["section-1", "table-2"])
    expect(inputPacket.blocks.map((block) => block.role)).toEqual(["support", "primary"])
    expect(prompt.systemPrompt).toContain("Every fact must include the packet primaryRecordId")
    expect(prompt.userPrompt).toContain("Example: table-actual-fact")
    expect(prompt.userPrompt).toContain('"packetId": "packet:table-2"')
  })

  test("materializes packet facts with deterministic sources and stable ids", async () => {
    const rawResponse = JSON.stringify({ facts: [makeCandidate()] })

    const [leftFact] = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: { facts: [makeCandidate()] },
        rawResponse,
      }),
    )
    const [rightFact] = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: { facts: [makeCandidate()] },
        rawResponse,
      }),
    )

    expect(leftFact?.factId).toBe(rightFact?.factId)
    expect(leftFact?.sources).toEqual([
      {
        type: "offset-range",
        startOffset: 39,
        endOffset: 112,
      },
      {
        type: "xpath",
        value: "/html/body/table[1]",
      },
      {
        type: "offset-range",
        startOffset: 0,
        endOffset: 38,
      },
      {
        type: "xpath",
        value: "/html/body/h2[1]",
      },
    ])
  })

  test("rejects unknown packet block ids during deterministic post-processing", async () => {
    await expect(
      Effect.runPromise(
        materializePacketFacts({
          packet: samplePacket,
          response: {
            facts: [
              makeCandidate({
                evidenceBlockIds: ["table-2", "section-999"],
              }),
            ],
          },
          rawResponse: JSON.stringify({ facts: [makeCandidate({ evidenceBlockIds: ["table-2", "section-999"] })] }),
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "EvidenceExtractorContractError",
    })
  })

  test("rejects facts that omit the packet primary from evidenceBlockIds", async () => {
    await expect(
      Effect.runPromise(
        materializePacketFacts({
          packet: samplePacket,
          response: {
            facts: [
              makeCandidate({
                evidenceBlockIds: ["section-1"],
              }),
            ],
          },
          rawResponse: JSON.stringify({ facts: [makeCandidate({ evidenceBlockIds: ["section-1"] })] }),
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "EvidenceExtractorContractError",
    })
  })

  test("extracts multiple facts and deduplicates exact within-packet duplicates", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify({
            facts: [
              makeCandidate(),
              makeCandidate(),
              makeCandidate({
                factType: "adjusted-ebitda-margin",
                metricName: "Adjusted EBITDA Margin",
                value: {
                  kind: "percent",
                  value: "24.5",
                },
                evidenceBlockIds: ["table-2"],
                confidence: 0.93,
              }),
            ],
          }),
          {
            prompt_tokens: 6,
            completion_tokens: 5,
            total_tokens: 11,
          },
        ),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(samplePacket)
      }),
      clientLayer,
    )

    expect(result.usedFallback).toBe(false)
    expect(result.errorMessage).toBeNull()
    expect(result.facts).toHaveLength(2)
    expect(result.facts.map((fact) => fact.factType)).toEqual(["adjusted-ebitda", "adjusted-ebitda-margin"])
    expect(result.usage).toEqual({
      inputTokens: 6,
      outputTokens: 5,
      totalCostUsd: 0,
    })
  })

  test("canonicalizes known fact type aliases during post-processing", async () => {
    const facts = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: {
          facts: [
            makeCandidate({
              factType: "operating-income-guidance",
              metricName: "Non-GAAP income from operations",
              value: {
                kind: "text",
                value: "$1.0 - $2.0 million",
              },
              period: {
                label: "First Quarter",
                fiscalPeriod: "Q1",
                fiscalYear: 2026,
              },
              accountingBasis: "non-gaap",
              temporalKind: "guidance",
            }),
            makeCandidate({
              factType: "cash-and-cash-equivalents-end",
              metricName: "Cash and cash equivalents at the end of the period",
            }),
          ],
        },
        rawResponse: JSON.stringify({ facts: [] }),
      }),
    )

    expect(facts.map((fact) => fact.factType)).toEqual([
      "income-from-operations-guidance",
      "cash-and-cash-equivalents-end-of-period",
    ])
  })

  test("infers fiscal periods conservatively from period labels", async () => {
    const guidanceFacts = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: {
          facts: [
            makeCandidate({
              factType: "revenue-guidance",
              metricName: "Revenue",
              value: {
                kind: "text",
                value: "$10 - $12 million",
              },
              temporalKind: "guidance",
              period: {
                label: "First Quarter",
                fiscalPeriod: null,
                fiscalYear: 2026,
              },
            }),
          ],
        },
        rawResponse: JSON.stringify({ facts: [] }),
      }),
    )

    const cashFlowFacts = await Effect.runPromise(
      materializePacketFacts({
        packet: cashFlowStatementPacket,
        response: {
          facts: [
            makeCandidate({
              factType: "net-cash-provided-by-operating-activities",
              metricName: "Net cash provided by operating activities",
              period: {
                label: "Three Months Ended December 31, 2025",
                fiscalPeriod: null,
                fiscalYear: null,
              },
              evidenceBlockIds: ["table-10"],
            }),
            makeCandidate({
              factType: "cash-and-cash-equivalents-end-of-period",
              metricName: "Cash and cash equivalents at the end of the period",
              period: {
                label: "December 31, 2025",
                fiscalPeriod: "FY",
                fiscalYear: null,
              },
              evidenceBlockIds: ["table-10"],
            }),
          ],
        },
        rawResponse: JSON.stringify({ facts: [] }),
      }),
    )

    expect(guidanceFacts[0]?.period).toEqual({
      label: "First Quarter",
      fiscalPeriod: "Q1",
      fiscalYear: 2026,
    })
    expect(cashFlowFacts.map((fact) => fact.period).sort((left, right) => (left?.label ?? "").localeCompare(right?.label ?? ""))).toEqual([
      {
        label: "Three Months Ended December 31, 2025",
        fiscalPeriod: "Q4",
        fiscalYear: 2025,
      },
      {
        label: "Year Ended December 31, 2025",
        fiscalPeriod: "FY",
        fiscalYear: 2025,
      },
    ])
  })

  test("drops unsupported inferred scales when the packet does not state them", async () => {
    const [fact] = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: {
          facts: [
            makeCandidate({
              factType: "free-cash-flow",
              metricName: "Free cash flow",
              value: {
                kind: "money",
                amount: "12,860",
                currency: "USD",
                scale: "billions",
              },
            }),
          ],
        },
        rawResponse: JSON.stringify({ facts: [] }),
      }),
    )

    expect(fact?.value).toEqual({
      kind: "money",
      amount: "12,860",
      currency: "USD",
      scale: null,
    })
  })

  test("keeps only headline facts for cash flow statement packets", async () => {
    const facts = await Effect.runPromise(
      materializePacketFacts({
        packet: cashFlowStatementPacket,
        response: {
          facts: [
            makeCandidate({
              factType: "net-cash-provided-by-operating-activities",
              metricName: "Net cash provided by operating activities",
              evidenceBlockIds: ["table-10"],
            }),
            makeCandidate({
              factType: "net-change-in-working-capital",
              metricName: "Net change in working capital",
              evidenceBlockIds: ["table-10"],
            }),
            makeCandidate({
              factType: "cash-and-cash-equivalents-end-of-period",
              metricName: "Cash and cash equivalents at the end of the period",
              evidenceBlockIds: ["table-10"],
            }),
          ],
        },
        rawResponse: JSON.stringify({ facts: [] }),
      }),
    )

    expect(facts.map((fact) => fact.metricName).sort()).toEqual([
      "Cash and cash equivalents at the end of the period",
      "Net cash provided by operating activities",
    ])
  })

  test("normalizes negative presentation for net cash used facts", async () => {
    const [fact] = await Effect.runPromise(
      materializePacketFacts({
        packet: cashFlowStatementPacket,
        response: {
          facts: [
            makeCandidate({
              factType: "net-cash-used-in-investing-activities",
              metricName: "Net cash used in investing activities",
              value: {
                kind: "money",
                amount: "(527)",
                currency: "USD",
                scale: "millions",
              },
              evidenceBlockIds: ["table-10"],
            }),
          ],
        },
        rawResponse: JSON.stringify({ facts: [] }),
      }),
    )

    expect(fact?.value).toEqual({
      kind: "money",
      amount: "527",
      currency: "USD",
      scale: "millions",
    })
  })

  test("falls back locally when the provider returns malformed JSON", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse("not-json", {
          prompt_tokens: 4,
          completion_tokens: 2,
          total_tokens: 6,
        }),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(samplePacket)
      }),
      clientLayer,
    )

    expect(result).toEqual({
      packetId: "packet:table-2",
      facts: [],
      usage: {
        inputTokens: 8,
        outputTokens: 4,
        totalCostUsd: 0,
      },
      usedFallback: true,
      errorMessage: "Extractor response was not valid JSON for the expected schema",
    })
  })

  test("falls back locally when the provider cites unknown packet block ids", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify({
            facts: [
              makeCandidate({
                evidenceBlockIds: ["table-2", "section-999"],
              }),
            ],
          }),
          {
            prompt_tokens: 5,
            completion_tokens: 3,
            total_tokens: 8,
          },
        ),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(samplePacket)
      }),
      clientLayer,
    )

    expect(result.packetId).toBe("packet:table-2")
    expect(result.facts).toEqual([])
    expect(result.usedFallback).toBe(true)
    expect(result.errorMessage).toContain("unknown packet block id")
    expect(result.usage).toEqual({
      inputTokens: 10,
      outputTokens: 6,
      totalCostUsd: 0,
    })
  })
})
