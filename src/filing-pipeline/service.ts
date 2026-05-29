import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import {
  type PipelineResult,
  type PipelineInput,
  formatUnknownError,
  makePipelineError,
  makePipelineSuccess,
} from "./pipeline-schema.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "./semantic-tree.js"

export class FilingPipeline extends Context.Service<
  FilingPipeline,
  {
    readonly run: (input: PipelineInput) => Effect.Effect<PipelineResult>
  }
>()("@stockstory/FilingPipeline") {}

export const filingPipelineLiveLayer = Layer.effect(
  FilingPipeline,
  Effect.gen(function* () {
    const semanticTreeProjector = yield* SemanticTreeProjector

    const run = Effect.fn("FilingPipeline.run")((input: PipelineInput) =>
      Effect.gen(function* () {
        const document = yield* semanticTreeProjector.build({
          fileName: input.fileName,
          html: input.html,
        })

        return makePipelineSuccess({
          fileName: input.fileName,
          document,
          documentMetrics: {
            semanticNodeCount: countSemanticNodes(document.tree),
            sectionCount: document.flattened.filter((record) => record.kind === "section").length,
            tableCount: document.flattened.filter((record) => record.kind === "table").length,
            flattenedRecordCount: document.flattened.length,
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
  Layer.provide(semanticTreeProjectorLiveLayer),
)

const countSemanticNodes = (node: { readonly children?: ReadonlyArray<unknown> }): number => {
  const children = Array.isArray(node.children) ? node.children : []

  return 1 + children.reduce((count, child) => count + countSemanticNodes(child as any), 0)
}
