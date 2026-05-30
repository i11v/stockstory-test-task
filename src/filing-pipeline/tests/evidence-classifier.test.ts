import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"

import type { FlattenedRecord } from "../document-schema.js"
import {
  type BlockClassificationResult,
  buildBlockClassifierContexts,
  buildBlockClassifierPrompt,
  classifyBlockContextWithFallback,
  evidenceClassifierLayer,
  EvidenceClassifier,
} from "../evidence-classifier.js"
import {
  PipelineLlmRequestLimiter,
  pipelineLlmRequestLimiterLayer,
} from "../../llm-request-limiter.js"
import { sumLlmUsageEvents } from "../../llm-usage.js"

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

const testRecords = [
  makeRecord({
    recordId: "section-1",
    kind: "section",
    html: "<h2>Financial Outlook</h2>",
    text: "Financial Outlook",
  }),
  makeRecord({
    recordId: "section-2",
    kind: "section",
    html: "<p>Revenue increased 20% year over year.</p>",
    text: "Revenue increased 20% year over year.",
  }),
  makeRecord({
    recordId: "table-3",
    kind: "table",
    html: "<table><tr><td>Revenue</td><td>$100M</td></tr></table>",
    text: "Revenue\n$100M",
  }),
] as const satisfies ReadonlyArray<FlattenedRecord>

const testContexts = buildBlockClassifierContexts(testRecords)

const makeClientLayer = (
  createResponse: OpenAiClient.Service["createResponse"],
): Layer.Layer<OpenAiClient.OpenAiClient> =>
  Layer.succeed(OpenAiClient.OpenAiClient, {
    client: {} as OpenAiClient.Service["client"],
    createResponse,
    createResponseStream: () => Effect.die(new Error("Streaming is not used in this test")),
    createEmbedding: () => Effect.die(new Error("Embeddings are not used in this test")),
  })

const runClassifierEffect = <A, E>(
  effect: Effect.Effect<A, E, EvidenceClassifier>,
  clientLayer: Layer.Layer<OpenAiClient.OpenAiClient>,
  options?: {
    readonly maxConcurrency?: number
  },
): Promise<A> => {
  const limiterOptions =
    options?.maxConcurrency === undefined ? undefined : { maxConcurrency: options.maxConcurrency }

  const classifierLayer = evidenceClassifierLayer({ model: "test-model" }).pipe(
    Layer.provideMerge(clientLayer),
    Layer.provideMerge(pipelineLlmRequestLimiterLayer(limiterOptions)),
  )

  return effect.pipe(Effect.provide(classifierLayer), Effect.runPromise)
}

describe("EvidenceClassifier", () => {
  test("builds block contexts with explicit previous and next neighbors", () => {
    expect(testContexts).toHaveLength(3)
    expect(testContexts[0]).toEqual({
      current: {
        blockId: "section-1",
        kind: "section",
        markupHtml: "<h2>Financial Outlook</h2>",
      },
      previous: null,
      next: {
        blockId: "section-2",
        kind: "section",
        markupHtml: "<p>Revenue increased 20% year over year.</p>",
      },
    })
    expect(testContexts[1]?.previous?.blockId).toBe("section-1")
    expect(testContexts[1]?.next?.blockId).toBe("table-3")
    expect(testContexts[2]?.next).toBeNull()
  })

  test("builds a unified prompt with inline examples and JSON input", () => {
    const prompt = buildBlockClassifierPrompt(testContexts[1]!)

    expect(prompt.systemPrompt).toContain("Return only flat JSON")
    expect(prompt.systemPrompt).toContain("Prefer support over useful")
    expect(prompt.systemPrompt).toContain("Company descriptions")
    expect(prompt.systemPrompt).toContain("Tables with concrete metrics")
    expect(prompt.userPrompt).toContain("Example: useful-section")
    expect(prompt.userPrompt).toContain("Example: about-company-weak-signal-no-link")
    expect(prompt.userPrompt).toContain("Example: supporting-footnote-table")
    expect(prompt.userPrompt).toContain('"current"')
    expect(prompt.userPrompt).toContain('"blockId": "section-2"')
  })

  test("retries once when the first classifier response is malformed", async () => {
    let callCount = 0

    const clientLayer = makeClientLayer(() =>
      Effect.sync(() => {
        callCount += 1
        return [
          makeClientResponse(
            callCount === 1 ? "not-json" : JSON.stringify(makeValidResult()),
            callCount === 1
              ? {
                  prompt_tokens: 10,
                  completion_tokens: 2,
                  total_tokens: 12,
                }
              : {
                  prompt_tokens: 8,
                  completion_tokens: 3,
                  total_tokens: 11,
                },
          ),
          {} as never,
        ]
      }),
    )

    const result = await runClassifierEffect(
      Effect.gen(function* () {
        const classifier = yield* EvidenceClassifier
        return yield* classifier.classifyWithUsage(testContexts[1]!)
      }),
      clientLayer,
    )

    expect(callCount).toBe(2)
    expect(result.result).toEqual(makeValidResult())
    expect(sumLlmUsageEvents(result.usageEvents)).toEqual({
      inputTokens: 18,
      outputTokens: 5,
      totalCostUsd: 0,
    })
  })

  test("fails when a support relation omits the target block id", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify(
            makeValidResult({
              usefulness: 0,
              supportScore: 2,
              targetBlockId: null,
            }),
          ),
        ),
        {} as never,
      ]),
    )

    await expect(
      runClassifierEffect(
        Effect.gen(function* () {
          const classifier = yield* EvidenceClassifier
          return yield* classifier.classify(testContexts[0]!)
        }),
        clientLayer,
      ),
    ).rejects.toMatchObject({
      _tag: "EvidenceClassifierValidationError",
    })
  })

  test("fails when a support relation targets a non-neighbor block", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify(
            makeValidResult({
              usefulness: 0,
              supportScore: 2,
              targetBlockId: "section-99",
            }),
          ),
        ),
        {} as never,
      ]),
    )

    await expect(
      runClassifierEffect(
        Effect.gen(function* () {
          const classifier = yield* EvidenceClassifier
          return yield* classifier.classify(testContexts[1]!)
        }),
        clientLayer,
      ),
    ).rejects.toMatchObject({
      _tag: "EvidenceClassifierContractError",
      targetBlockId: "section-99",
    })
  })

  test("returns a fallback result without failing the caller", async () => {
    const clientLayer = makeClientLayer(() => Effect.fail(new Error("backend exploded") as never))

    const result = await runClassifierEffect(classifyBlockContextWithFallback(testContexts[1]!), clientLayer)

    expect(result.usedFallback).toBe(true)
    expect(result.errorMessage).toContain("backend exploded")
    expect(result.result).toEqual({
      usefulness: 1,
      supportScore: 0,
      targetBlockId: null,
      rationale: "Fallback kept this block after classifier failure.",
    })
    expect(result.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalCostUsd: 0,
    })
    expect(result.usageEvents).toEqual([])
  })

  test("normalizes useful metric tables back to standalone evidence", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify(
            makeValidResult({
              usefulness: 2,
              supportScore: 1,
              targetBlockId: "section-2",
            }),
          ),
        ),
        {} as never,
      ]),
    )

    const result = await runClassifierEffect(
      Effect.gen(function* () {
        const classifier = yield* EvidenceClassifier
        return yield* classifier.classify(testContexts[2]!)
      }),
      clientLayer,
    )

    expect(result).toEqual(
      makeValidResult({
        usefulness: 2,
        supportScore: 0,
        targetBlockId: null,
      }),
    )
  })

  test("normalizes about-company sections to weak standalone signals", async () => {
    const aboutContext = {
      current: {
        blockId: "section-10",
        kind: "section" as const,
        markupHtml:
          "<h2>About ExampleCo</h2><p>ExampleCo is a leading marketplace platform serving customers worldwide.</p>",
      },
      previous: null,
      next: {
        blockId: "table-11",
        kind: "table" as const,
        markupHtml: "<table><tr><td>(1)</td><td>Based on app store ratings.</td></tr></table>",
      },
    }

    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify(
            makeValidResult({
              usefulness: 2,
              supportScore: 1,
              targetBlockId: "table-11",
            }),
          ),
        ),
        {} as never,
      ]),
    )

    const result = await runClassifierEffect(
      Effect.gen(function* () {
        const classifier = yield* EvidenceClassifier
        return yield* classifier.classify(aboutContext)
      }),
      clientLayer,
    )

    expect(result).toEqual(
      makeValidResult({
        usefulness: 1,
        supportScore: 0,
        targetBlockId: null,
      }),
    )
  })

  test("preserves usage when fallback happens after a malformed provider response", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse("not-json", {
          prompt_tokens: 7,
          completion_tokens: 4,
          total_tokens: 11,
        }),
        {} as never,
      ]),
    )

    const result = await runClassifierEffect(classifyBlockContextWithFallback(testContexts[1]!), clientLayer)

    expect(result.usedFallback).toBe(true)
    expect(result.usage).toEqual({
      inputTokens: 14,
      outputTokens: 8,
      totalCostUsd: 0,
    })
    expect(result.usageEvents).toHaveLength(2)
  })

  test("shares one global limiter across independent workloads", async () => {
    let inFlight = 0
    let maxInFlight = 0

    const runWorkload = (label: string) =>
      Effect.gen(function* () {
        const requestLimiter = yield* PipelineLlmRequestLimiter

        return yield* Effect.forEach(
          Array.from({ length: 6 }, (_, index) => `${label}-${index}`),
          () =>
            requestLimiter.withPermit(
              Effect.gen(function* () {
                inFlight += 1
                maxInFlight = Math.max(maxInFlight, inFlight)

                return yield* Effect.sleep("20 millis").pipe(
                  Effect.ensuring(
                    Effect.sync(() => {
                      inFlight -= 1
                    }),
                  ),
                )
              }),
            ),
          { concurrency: 6 },
        )
      })

    await Effect.all([runWorkload("pipeline-a"), runWorkload("pipeline-b")], { concurrency: 2 }).pipe(
      Effect.provide(pipelineLlmRequestLimiterLayer({ maxConcurrency: 3 })),
      Effect.runPromise,
    )

    expect(maxInFlight).toBeLessThanOrEqual(3)
  })

  test("respects the shared request limiter across parallel block calls", async () => {
    let inFlight = 0
    let maxInFlight = 0

    const manyContexts = buildBlockClassifierContexts(
      Array.from({ length: 12 }, (_, index) =>
        makeRecord({
          recordId: `section-${index + 1}`,
          kind: "section",
          html: `<p>Block ${index + 1}</p>`,
          text: `Block ${index + 1}`,
        }),
      ),
    )

    const clientLayer = makeClientLayer((request) =>
      Effect.gen(function* () {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)

        const blockId = String(request.messages?.[1]?.content ?? "unknown")

        return yield* Effect.sleep("20 millis").pipe(
          Effect.andThen(
            Effect.succeed([
              makeClientResponse(
                JSON.stringify(
                  makeValidResult({
                    rationale: `Current block is useful because ${JSON.stringify(blockId)} stayed within the limiter.`,
                  }),
                ),
              ),
              {} as never,
            ] as [OpenAiClient.CreateResponse200, never]),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              inFlight -= 1
            }),
          ),
        )
      }),
    )

    const results = await runClassifierEffect(
      Effect.forEach(manyContexts, (context) => classifyBlockContextWithFallback(context), {
        concurrency: manyContexts.length,
      }),
      clientLayer,
      { maxConcurrency: 3 },
    )

    expect(results).toHaveLength(12)
    expect(results.every((result) => result.usedFallback === false)).toBe(true)
    expect(maxInFlight).toBeLessThanOrEqual(3)
  })
})
