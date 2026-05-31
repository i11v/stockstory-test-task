import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import {
  classifyBlocksWithFallback,
  EvidenceClassifier,
  evidenceClassifierLiveLayer,
} from "./evidence-classifier.js"
import {
  EvidenceReconciler,
  evidenceReconcilerLiveLayer,
} from "./evidence-reconciler.js"
import {
  EvidenceExtractor,
  evidenceExtractorLiveLayer,
} from "./evidence-extractor.js"
import {
  type PipelineResult,
  type PipelineInput,
  formatUnknownError,
  makePipelineError,
  makePipelineSuccess,
} from "./pipeline-schema.js"
import { sumUsageMetrics } from "../llm-usage.js"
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

export const filingPipelineLayer: Layer.Layer<
  FilingPipeline,
  never,
  SemanticTreeProjector | EvidenceClassifier | EvidenceReconciler | EvidenceExtractor
> = Layer.effect(
  FilingPipeline,
  Effect.gen(function* () {
    const semanticTreeProjector = yield* SemanticTreeProjector
    const evidenceClassifier = yield* EvidenceClassifier
    const evidenceReconciler = yield* EvidenceReconciler
    const evidenceExtractor = yield* EvidenceExtractor

    const run = Effect.fn("FilingPipeline.run")((input: PipelineInput) =>
      Effect.gen(function* () {
        const document = yield* semanticTreeProjector.build({
          fileName: input.fileName,
          html: input.html,
        })
        const blockClassifications = yield* classifyBlocksWithFallback(document.flattened).pipe(
          Effect.provideService(EvidenceClassifier, evidenceClassifier),
        )
        const evidencePackets = yield* evidenceReconciler.reconcile(document, blockClassifications)
        const packetExtractions = yield* evidenceExtractor.extractPackets(evidencePackets)
        const facts = packetExtractions.flatMap((packetExtraction) => packetExtraction.facts)

        return makePipelineSuccess({
          fileName: input.fileName,
          document,
          documentMetrics: {
            semanticNodeCount: countSemanticNodes(document.tree),
            sectionCount: document.flattened.filter((record) => record.kind === "section").length,
            tableCount: document.flattened.filter((record) => record.kind === "table").length,
            flattenedRecordCount: document.flattened.length,
          },
          blockClassifications,
          evidencePackets,
          packetExtractions,
          facts,
          usage: sumUsageMetrics([
            ...blockClassifications.map((classification) => classification.usage),
            ...packetExtractions.map((packetExtraction) => packetExtraction.usage),
          ]),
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
)

export const filingPipelineLiveLayer = filingPipelineLayer.pipe(
  Layer.provideMerge(semanticTreeProjectorLiveLayer),
  Layer.provideMerge(evidenceClassifierLiveLayer),
  Layer.provideMerge(evidenceReconcilerLiveLayer),
  Layer.provideMerge(evidenceExtractorLiveLayer),
)

const countSemanticNodes = (node: { readonly children?: ReadonlyArray<unknown> }): number => {
  const children = Array.isArray(node.children) ? node.children : []

  return 1 + children.reduce((count, child) => count + countSemanticNodes(child as any), 0)
}
