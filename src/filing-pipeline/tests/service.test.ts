import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"

import { FilingPipeline, filingPipelineLayer } from "../service.js"
import {
  evidenceClassifierLayer,
  type BlockClassificationResult,
} from "../evidence-classifier.js"
import {
  EvidenceReconciler,
  evidenceReconcilerLiveLayer,
} from "../evidence-reconciler.js"
import { EvidenceReconciliationError } from "../errors.js"
import { semanticTreeProjectorLiveLayer } from "../semantic-tree.js"
import { pipelineLlmRequestLimiterLayer } from "../../llm-request-limiter.js"

const sampleHtml = [
  "<html><body>",
  "<h2>Financial Outlook</h2>",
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

const runPipeline = (
  clientLayer: Layer.Layer<OpenAiClient.OpenAiClient>,
  input = { fileName: "sample.html", html: sampleHtml },
) => {
  const classifierLayer = evidenceClassifierLayer({ model: "test-model" }).pipe(
    Layer.provideMerge(clientLayer),
    Layer.provideMerge(pipelineLlmRequestLimiterLayer()),
  )
  const pipelineLayer = filingPipelineLayer.pipe(
    Layer.provideMerge(semanticTreeProjectorLiveLayer),
    Layer.provideMerge(classifierLayer),
    Layer.provideMerge(evidenceReconcilerLiveLayer),
  )

  return Effect.gen(function* () {
    const filingPipeline = yield* FilingPipeline
    return yield* filingPipeline.run(input)
  }).pipe(Effect.provide(pipelineLayer), Effect.runPromise)
}

describe("FilingPipeline", () => {
  test("classifies every flattened block and returns the routing output", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify(makeValidResult()),
          {
            prompt_tokens: 9,
            completion_tokens: 4,
            total_tokens: 13,
          },
        ),
        {} as never,
      ]),
    )

    const result = await runPipeline(clientLayer)

    expect(result.type).toBe("success")

    if (result.type !== "success") {
      throw new Error("Expected a successful pipeline result")
    }

    expect(result.document.flattened).toHaveLength(3)
    expect(result.blockClassifications).toHaveLength(result.document.flattened.length)
    expect(result.evidencePackets).toHaveLength(2)
    expect(result.evidencePackets.map((packet) => packet.primaryRecordId)).toEqual(["section-1", "table-16"])
    expect(result.blockClassifications.every((classification) => classification.usedFallback === false)).toBe(true)
    expect(result.facts).toEqual([])
    expect(result.usage).toEqual({
      inputTokens: 27,
      outputTokens: 12,
      totalCostUsd: 0,
    })
  })

  test("falls back per block when classifier calls fail without failing the filing", async () => {
    const clientLayer = makeClientLayer(() => Effect.fail(new Error("backend exploded") as never))

    const result = await runPipeline(clientLayer)

    expect(result.type).toBe("success")

    if (result.type !== "success") {
      throw new Error("Expected a successful pipeline result")
    }

    expect(result.blockClassifications).toHaveLength(result.document.flattened.length)
    expect(result.evidencePackets).toHaveLength(result.document.flattened.length)
    expect(result.evidencePackets.every((packet) => packet.usedFallback === true)).toBe(true)
    expect(result.blockClassifications.every((classification) => classification.usedFallback === true)).toBe(true)
    expect(result.blockClassifications.every((classification) => classification.errorMessage?.includes("backend exploded"))).toBe(
      true,
    )
    expect(result.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
    })
    expect(result.facts).toEqual([])
  })

  test("returns a pipeline error when reconciliation fails", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(JSON.stringify(makeValidResult())),
        {} as never,
      ]),
    )
    const classifierLayer = evidenceClassifierLayer({ model: "test-model" }).pipe(
      Layer.provideMerge(clientLayer),
      Layer.provideMerge(pipelineLlmRequestLimiterLayer()),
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
