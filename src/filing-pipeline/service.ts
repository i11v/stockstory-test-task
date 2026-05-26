import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import {
  DocumentBlockParser,
  documentBlockParserLiveLayer,
} from "./document-block-parser.js"
import {
  DocumentSegmentation,
  documentSegmentationLiveLayer,
} from "./document-segmentation.js"
import {
  type PipelineResult,
  type PipelineInput,
  formatUnknownError,
  makePipelineError,
  makePipelineSuccess,
} from "./pipeline-schema.js"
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
    const documentBlockParser = yield* DocumentBlockParser
    const documentSegmentation = yield* DocumentSegmentation

    const run = Effect.fn("FilingPipeline.run")((input: PipelineInput) =>
      Effect.gen(function* () {
        const cleanedHtml = yield* htmlCleanup.cleanup(input.html)
        const document = yield* documentBlockParser.build({
          fileName: input.fileName,
          html: cleanedHtml,
        })
        const segments = yield* documentSegmentation.segment(document)
        const tableSegmentCount = segments.filter((segment) => segment.kind === "table").length
        const narrativeSegmentCount = segments.filter(
          (segment) => segment.kind === "narrative",
        ).length

        return makePipelineSuccess({
          fileName: input.fileName,
          cleanedHtml,
          documentMetrics: {
            blockCount: document.blocks.length,
            segmentCount: segments.length,
            tableSegmentCount,
            narrativeSegmentCount,
          },
          facts: [],
          usage: {
            inputTokens: 0,
            outputTokens: 0,
            totalCostUsd: 0,
          },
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
).pipe(
  Layer.provide(documentSegmentationLiveLayer),
  Layer.provide(documentBlockParserLiveLayer),
  Layer.provide(htmlCleanupLiveLayer),
)
