import * as Context from "effect/Context"
import { Effect, Layer, Semaphore } from "effect"

const DEFAULT_PIPELINE_LLM_MAX_CONCURRENCY = 8

export class PipelineLlmRequestLimiter extends Context.Service<
  PipelineLlmRequestLimiter,
  {
    readonly withPermit: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  }
>()("@stockstory/PipelineLlmRequestLimiter") {}

const makePipelineLlmRequestLimiter = (maxConcurrency: number) =>
  Effect.gen(function* () {
    const semaphore = yield* Semaphore.make(maxConcurrency)

    const withPermit = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      semaphore.withPermits(1)(effect)

    return { withPermit }
  })

export const pipelineLlmRequestLimiterLayer = (options?: {
  readonly maxConcurrency?: number
}): Layer.Layer<PipelineLlmRequestLimiter> =>
  Layer.effect(
    PipelineLlmRequestLimiter,
    makePipelineLlmRequestLimiter(options?.maxConcurrency ?? DEFAULT_PIPELINE_LLM_MAX_CONCURRENCY),
  )

export const pipelineLlmRequestLimiterLiveLayer = pipelineLlmRequestLimiterLayer()
