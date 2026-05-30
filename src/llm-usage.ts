import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import { Schema } from "effect"

import { type UsageMetrics } from "./filing-pipeline/fact-schema.js"

const NonNegativeNumber = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))

export const LlmUsageEvent = Schema.Struct({
  operation: Schema.String,
  model: Schema.String,
  inputTokens: NonNegativeNumber,
  cachedInputTokens: NonNegativeNumber,
  outputTokens: NonNegativeNumber,
  totalCostUsd: NonNegativeNumber,
})

export type LlmUsageEvent = typeof LlmUsageEvent.Type

export type LlmTokenPricing = {
  readonly inputCostUsdPerMillionTokens: number
  readonly cachedInputCostUsdPerMillionTokens: number
  readonly outputCostUsdPerMillionTokens: number
}

const getUsageDetailNumber = (details: unknown, field: string): number => {
  if (details === null || details === undefined || typeof details !== "object") {
    return 0
  }

  const value = (details as Record<string, unknown>)[field]

  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

export const makeZeroUsageMetrics = (): UsageMetrics => ({
  inputTokens: 0,
  outputTokens: 0,
  totalCostUsd: 0,
})

export const addUsageMetrics = (left: UsageMetrics, right: UsageMetrics): UsageMetrics => ({
  inputTokens: left.inputTokens + right.inputTokens,
  outputTokens: left.outputTokens + right.outputTokens,
  totalCostUsd: left.totalCostUsd + right.totalCostUsd,
})

export const sumUsageMetrics = (metrics: ReadonlyArray<UsageMetrics>): UsageMetrics =>
  metrics.reduce(addUsageMetrics, makeZeroUsageMetrics())

export const usageMetricsFromEvent = (event: LlmUsageEvent): UsageMetrics => ({
  inputTokens: event.inputTokens,
  outputTokens: event.outputTokens,
  totalCostUsd: event.totalCostUsd,
})

export const sumLlmUsageEvents = (events: ReadonlyArray<LlmUsageEvent>): UsageMetrics =>
  sumUsageMetrics(events.map(usageMetricsFromEvent))

export const formatUsageMetrics = (usage: UsageMetrics): string =>
  `${usage.inputTokens} input tokens, ${usage.outputTokens} output tokens, $${usage.totalCostUsd.toFixed(6)}`

export const buildLlmUsageEventFromOpenAiUsage = (input: {
  readonly operation: string
  readonly model: string
  readonly usage: OpenAiClient.CreateResponse200["usage"]
  readonly pricing: LlmTokenPricing
}): LlmUsageEvent => {
  const inputTokens = input.usage?.prompt_tokens ?? 0
  const cachedInputTokens = getUsageDetailNumber(input.usage?.prompt_tokens_details, "cached_tokens")
  const uncachedInputTokens = Math.max(0, inputTokens - cachedInputTokens)
  const outputTokens = input.usage?.completion_tokens ?? 0
  const totalCostUsd =
    (uncachedInputTokens / 1_000_000) * input.pricing.inputCostUsdPerMillionTokens +
    (cachedInputTokens / 1_000_000) * input.pricing.cachedInputCostUsdPerMillionTokens +
    (outputTokens / 1_000_000) * input.pricing.outputCostUsdPerMillionTokens

  return {
    operation: input.operation,
    model: input.model,
    inputTokens,
    cachedInputTokens,
    outputTokens,
    totalCostUsd,
  }
}
