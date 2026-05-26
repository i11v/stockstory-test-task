import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import {
  type PipelineResult,
  type PipelineInput,
  formatUnknownError,
  makePipelineError,
  makePipelineSuccess,
} from "./schema.js"
import { HtmlCleanup, htmlCleanupLiveLayer } from "./html-cleanup.js"

export class FilingPipeline extends Context.Service<
  FilingPipeline,
  {
    readonly run: (input: PipelineInput) => Effect.Effect<PipelineResult>
  }
>()("@stockstory/FilingPipeline") {}

export const filingPipelineLiveLayer = Layer.effect(
  FilingPipeline,
  Effect.gen(function* () {
    const htmlCleanup = yield* HtmlCleanup

    const run = Effect.fn("FilingPipeline.run")((input: PipelineInput) =>
      Effect.gen(function* () {
        const cleanedHtml = yield* htmlCleanup.cleanup(input.html)

        return makePipelineSuccess({
          fileName: input.fileName,
          originalLength: input.html.length,
          cleanedLength: cleanedHtml.length,
          cleanedHtml,
        })
      }).pipe(
        Effect.catch((error: unknown) =>
          Effect.succeed(
            makePipelineError({
              fileName: input.fileName,
              message: formatUnknownError(error),
            }),
          ),
        ),
      ),
    )

    return { run }
  }),
).pipe(Layer.provide(htmlCleanupLiveLayer))
