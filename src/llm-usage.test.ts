import { describe, expect, test } from "bun:test"

import { buildLlmUsageEventFromOpenAiUsage } from "./llm-usage.js"

describe("llm-usage", () => {
  test("prices cached and uncached input tokens separately", () => {
    const event = buildLlmUsageEventFromOpenAiUsage({
      operation: "evidence-classifier",
      model: "test-model",
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        total_tokens: 1200,
        prompt_tokens_details: {
          cached_tokens: 400,
        },
      },
      pricing: {
        inputCostUsdPerMillionTokens: 0.75,
        cachedInputCostUsdPerMillionTokens: 0.07,
        outputCostUsdPerMillionTokens: 4.5,
      },
    })

    expect(event).toEqual({
      operation: "evidence-classifier",
      model: "test-model",
      inputTokens: 1000,
      cachedInputTokens: 400,
      outputTokens: 200,
      totalCostUsd: 0.001378,
    })
  })
})
