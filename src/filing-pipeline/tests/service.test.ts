import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"

import { FilingPipeline, filingPipelineLayer } from "../service.js"
import { filingConsolidatorLiveLayer } from "../filing-consolidator.js"
import {
  evidenceClassifierLayer,
  type BlockClassificationResult,
} from "../evidence-classifier.js"
import {
  EvidenceReconciler,
  evidenceReconcilerLiveLayer,
} from "../evidence-reconciler.js"
import { evidenceExtractorLayer } from "../evidence-extractor.js"
import { EvidenceReconciliationError } from "../errors.js"
import { semanticTreeProjectorLiveLayer } from "../semantic-tree.js"
import { pipelineLlmRequestLimiterLayer } from "../../llm-request-limiter.js"

const sampleHtml = [
  "<html><body>",
  "<h2>Financial Outlook</h2>",
  '<p>"We are entering 2026 with strong demand and healthy momentum," said Jane Doe, Chief Executive Officer.</p>',
  "<p>Revenue increased 20% year over year.</p>",
  "<table><tr><th>Metric</th><th>Value</th></tr><tr><td>Revenue</td><td>$100M</td></tr></table>",
  "<p>Contacts: ir@example.com</p>",
  "</body></html>",
].join("")

const makeValidResult = (overrides?: Partial<BlockClassificationResult>): BlockClassificationResult => ({
  usefulness: 2,
  supportScore: 0,
  targetBlockId: null,
  rationale: 'Current block is useful because "revenue increased 20%" states the fact directly.',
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

const makePipelineClientLayer = (options?: {
  readonly failAll?: boolean
}): Layer.Layer<OpenAiClient.OpenAiClient> =>
  makeClientLayer((request) => {
    if (options?.failAll === true) {
      return Effect.fail(new Error("backend exploded") as never)
    }

    const systemPrompt = request.messages?.[0]?.content
    const userPrompt = request.messages?.[1]?.content

    if (typeof systemPrompt !== "string" || typeof userPrompt !== "string") {
      return Effect.fail(new Error("Unexpected request shape") as never)
    }

    if (systemPrompt.includes("You classify one filing block")) {
      return Effect.succeed([
        makeClientResponse(
          JSON.stringify(makeValidResult()),
          {
            prompt_tokens: 9,
            completion_tokens: 4,
            total_tokens: 13,
          },
        ),
        {} as never,
      ])
    }

    if (systemPrompt.includes("You extract structured financial facts from one evidence packet")) {
      if (userPrompt.includes('"packetId": "packet:section-1"')) {
        return Effect.succeed([
          makeClientResponse(
            JSON.stringify({
              facts: [
                {
                  factType: "revenue-growth",
                  metricName: "Revenue growth",
                  value: {
                    kind: "percent",
                    value: "20",
                  },
                  period: null,
                  segmentName: null,
                  financialStatementAccount: null,
                  counterparty: null,
                  rowLabel: null,
                  columnLabel: null,
                  noteTopic: null,
                  accountingBasis: "unknown",
                  temporalKind: "actual",
                  evidenceBlockIds: ["section-1"],
                  confidence: 0.9,
                },
              ],
              narrative: [
                {
                  kind: "management-quote",
                  text: "We are entering 2026 with strong demand and healthy momentum",
                  speakerName: "Jane Doe",
                  speakerRole: "Chief Executive Officer",
                  topic: "guidance",
                  confidence: 0.95,
                  evidenceBlockIds: ["section-1"],
                },
              ],
            }),
            {
              prompt_tokens: 7,
              completion_tokens: 5,
              total_tokens: 12,
            },
          ),
          {} as never,
        ])
      }

      if (userPrompt.includes('"packetId": "packet:table-18"')) {
        return Effect.succeed([
          makeClientResponse(
            JSON.stringify({
              facts: [
                {
                  factType: "revenue",
                  metricName: "Revenue",
                  value: {
                    kind: "money",
                    amount: "100",
                    currency: "USD",
                    scale: "millions",
                  },
                  period: null,
                  segmentName: null,
                  financialStatementAccount: null,
                  counterparty: null,
                  rowLabel: null,
                  columnLabel: null,
                  noteTopic: null,
                  accountingBasis: "gaap",
                  temporalKind: "actual",
                  evidenceBlockIds: ["table-18"],
                  confidence: 0.97,
                },
              ],
              narrative: [],
            }),
            {
              prompt_tokens: 7,
              completion_tokens: 5,
              total_tokens: 12,
            },
          ),
          {} as never,
        ])
      }

      return Effect.succeed([
        makeClientResponse(
          JSON.stringify({ facts: [], narrative: [] }),
          {
            prompt_tokens: 7,
            completion_tokens: 1,
            total_tokens: 8,
          },
        ),
        {} as never,
      ])
    }

    return Effect.fail(new Error(`Unexpected request prompt: ${systemPrompt}`) as never)
  })

const runPipeline = (
  clientLayer: Layer.Layer<OpenAiClient.OpenAiClient>,
  input = { fileName: "sample.html", html: sampleHtml },
) => {
  const limiterLayer = pipelineLlmRequestLimiterLayer()
  const classifierLayer = evidenceClassifierLayer({ model: "test-model" }).pipe(
    Layer.provideMerge(clientLayer),
    Layer.provideMerge(limiterLayer),
  )
  const extractorLayer = evidenceExtractorLayer({ model: "test-model" }).pipe(
    Layer.provideMerge(clientLayer),
    Layer.provideMerge(limiterLayer),
  )
  const pipelineLayer = filingPipelineLayer.pipe(
    Layer.provideMerge(semanticTreeProjectorLiveLayer),
    Layer.provideMerge(classifierLayer),
    Layer.provideMerge(evidenceReconcilerLiveLayer),
    Layer.provideMerge(extractorLayer),
    Layer.provideMerge(filingConsolidatorLiveLayer),
  )

  return Effect.gen(function* () {
    const filingPipeline = yield* FilingPipeline
    return yield* filingPipeline.run(input)
  }).pipe(Effect.provide(pipelineLayer), Effect.runPromise)
}

describe("FilingPipeline", () => {
  test("classifies every flattened block and returns packet extractions and facts", async () => {
    const clientLayer = makePipelineClientLayer()

    const result = await runPipeline(clientLayer)

    expect(result.type).toBe("success")

    if (result.type !== "success") {
      throw new Error("Expected a successful pipeline result")
    }

    expect(result.document.flattened).toHaveLength(3)
    expect(result.blockClassifications).toHaveLength(result.document.flattened.length)
    expect(result.evidencePackets).toHaveLength(2)
    expect(result.packetExtractions).toHaveLength(result.evidencePackets.length)
    expect(result.evidencePackets.map((packet) => packet.primaryRecordId)).toEqual(["section-1", "table-18"])
    expect(result.blockClassifications.every((classification) => classification.usedFallback === false)).toBe(true)
    expect(result.packetExtractions.every((packetExtraction) => packetExtraction.usedFallback === false)).toBe(true)
    expect(result.facts).toHaveLength(2)
    expect(result.observations).toHaveLength(2)
    expect(result.narrative).toEqual([
      expect.objectContaining({
        packetId: "packet:section-1",
        primaryRecordId: "section-1",
        kind: "management-quote",
        speakerName: "Jane Doe",
        speakerRole: "Chief Executive Officer",
        topic: "guidance",
      }),
    ])
    expect(result.facts.map((fact) => fact.factType)).toEqual(["revenue-growth", "revenue"])
    expect(result.observations.map((observation) => observation.observationId)).toEqual(result.facts.map((fact) => fact.factId))
    expect(result.consolidated.filing.sourceFileName).toBe("sample.html")
    expect(result.consolidated.filing.documentTitle).toBe(null)
    expect(result.consolidated.filingId).toBe("sample")
    expect(result.consolidated.narrative).toEqual(result.narrative)
    expect(result.consolidated.facts).toHaveLength(2)
    expect(result.consolidated.conflicts).toEqual([])
    expect(result.consolidated.candidateFacts).toEqual(result.facts)
    expect(result.consolidated.candidateObservations).toEqual(result.observations)
    expect(result.consolidated.facts.map((fact) => fact.semanticIdentity.conceptId)).toEqual(["revenue", "revenue"])
    expect(result.consolidated.facts.map((fact) => fact.observation.concept.canonicalName)).toEqual(["revenue", "revenue"])
    expect(result.usage).toEqual({
      inputTokens: 41,
      outputTokens: 22,
      totalCostUsd: 0,
    })
  })

  test("falls back per packet without failing the filing when provider calls fail", async () => {
    const clientLayer = makePipelineClientLayer({ failAll: true })

    const result = await runPipeline(clientLayer)

    expect(result.type).toBe("success")

    if (result.type !== "success") {
      throw new Error("Expected a successful pipeline result")
    }

    expect(result.blockClassifications).toHaveLength(result.document.flattened.length)
    expect(result.evidencePackets).toHaveLength(result.document.flattened.length)
    expect(result.packetExtractions).toHaveLength(result.evidencePackets.length)
    expect(result.evidencePackets.every((packet) => packet.usedFallback === true)).toBe(true)
    expect(result.blockClassifications.every((classification) => classification.usedFallback === true)).toBe(true)
    expect(result.packetExtractions.every((packetExtraction) => packetExtraction.usedFallback === true)).toBe(true)
    expect(result.blockClassifications.every((classification) => classification.errorMessage?.includes("backend exploded"))).toBe(
      true,
    )
    expect(result.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
    })
    expect(result.packetExtractions.every((packetExtraction) => packetExtraction.errorMessage?.includes("backend exploded"))).toBe(
      true,
    )
    expect(result.facts).toEqual([])
    expect(result.observations).toEqual([])
    expect(result.narrative).toEqual([])
    expect(result.consolidated.facts).toEqual([])
    expect(result.consolidated.conflicts).toEqual([])
    expect(result.consolidated.narrative).toEqual(result.narrative)
  })

  test("preserves filing-level conflicts when packet candidates disagree", async () => {
    const clientLayer = makeClientLayer((request) => {
      const systemPrompt = request.messages?.[0]?.content
      const userPrompt = request.messages?.[1]?.content

      if (typeof systemPrompt !== "string" || typeof userPrompt !== "string") {
        return Effect.fail(new Error("Unexpected request shape") as never)
      }

      if (systemPrompt.includes("You classify one filing block")) {
        return Effect.succeed([
          makeClientResponse(JSON.stringify(makeValidResult())),
          {} as never,
        ])
      }

      if (systemPrompt.includes("You extract structured financial facts from one evidence packet")) {
        if (userPrompt.includes('"packetId": "packet:section-1"')) {
          return Effect.succeed([
            makeClientResponse(
              JSON.stringify({
                facts: [
                  {
                    factType: "revenue",
                    metricName: "Revenue",
                    value: {
                      kind: "money",
                      amount: "90",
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
                    evidenceBlockIds: ["section-1"],
                    confidence: 0.9,
                  },
                ],
                narrative: [
                  {
                    kind: "management-quote",
                    text: "We are entering 2026 with strong demand and healthy momentum",
                    speakerName: "Jane Doe",
                    speakerRole: "Chief Executive Officer",
                    topic: "guidance",
                    confidence: 0.95,
                    evidenceBlockIds: ["section-1"],
                  },
                ],
              }),
            ),
            {} as never,
          ])
        }

        if (userPrompt.includes('"packetId": "packet:table-18"')) {
          return Effect.succeed([
            makeClientResponse(
              JSON.stringify({
                facts: [
                  {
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
                    evidenceBlockIds: ["table-18"],
                    confidence: 0.97,
                  },
                ],
                narrative: [],
              }),
            ),
            {} as never,
          ])
        }

        return Effect.succeed([
          makeClientResponse(JSON.stringify({ facts: [], narrative: [] })),
          {} as never,
        ])
      }

      return Effect.fail(new Error(`Unexpected request prompt: ${systemPrompt}`) as never)
    })

    const result = await runPipeline(clientLayer, {
      fileName: "WEAV_2025_Q4.html",
      html: sampleHtml,
    })

    expect(result.type).toBe("success")

    if (result.type !== "success") {
      throw new Error("Expected a successful pipeline result")
    }

    expect(result.facts).toHaveLength(2)
    expect(result.observations).toHaveLength(2)
    expect(result.narrative).toHaveLength(1)
    expect(result.consolidated.filingId).toBe("WEAV:2025:Q4")
    expect(result.consolidated.narrative).toEqual(result.narrative)
    expect(result.consolidated.facts).toEqual([])
    expect(result.consolidated.conflicts).toHaveLength(1)
    expect(result.consolidated.conflicts[0]?.semanticIdentity.conceptId).toBe("revenue")
    expect(result.consolidated.conflicts[0]?.candidates).toHaveLength(2)
    expect(result.consolidated.conflicts[0]?.candidateObservations).toHaveLength(2)
    expect(result.consolidated.candidateFacts).toEqual(result.facts)
    expect(result.consolidated.candidateObservations).toEqual(result.observations)
  })

  test("returns a pipeline error when reconciliation fails", async () => {
    const clientLayer = makePipelineClientLayer()
    const limiterLayer = pipelineLlmRequestLimiterLayer()
    const classifierLayer = evidenceClassifierLayer({ model: "test-model" }).pipe(
      Layer.provideMerge(clientLayer),
      Layer.provideMerge(limiterLayer),
    )
    const extractorLayer = evidenceExtractorLayer({ model: "test-model" }).pipe(
      Layer.provideMerge(clientLayer),
      Layer.provideMerge(limiterLayer),
    )
    const failingReconcilerLayer = Layer.succeed(EvidenceReconciler, {
      reconcile: () =>
        Effect.fail(
          new EvidenceReconciliationError({
            message: "forced reconciliation failure",
          }),
        ),
    })
    const pipelineLayer = filingPipelineLayer.pipe(
      Layer.provideMerge(semanticTreeProjectorLiveLayer),
      Layer.provideMerge(classifierLayer),
      Layer.provideMerge(failingReconcilerLayer),
      Layer.provideMerge(extractorLayer),
      Layer.provideMerge(filingConsolidatorLiveLayer),
    )

    const result = await Effect.gen(function* () {
      const filingPipeline = yield* FilingPipeline
      return yield* filingPipeline.run({ fileName: "sample.html", html: sampleHtml })
    }).pipe(Effect.provide(pipelineLayer), Effect.runPromise)

    expect(result).toEqual({
      type: "error",
      fileName: "sample.html",
      message: "forced reconciliation failure",
    })
  })
})
