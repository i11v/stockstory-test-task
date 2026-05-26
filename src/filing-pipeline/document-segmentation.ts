import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import type { SourceReference } from "./fact-schema.js"
import type { DocumentBlock, DocumentSegment, FilingDocument } from "./document-schema.js"
import { DocumentSegmentationError } from "./errors.js"

const dedupeSources = (sources: ReadonlyArray<SourceReference>): Array<SourceReference> => {
  const seen = new Set<string>()

  return sources.filter((source) => {
    const key = JSON.stringify(source)

    if (seen.has(key)) {
      return false
    }

    seen.add(key)
    return true
  })
}

const buildNarrativeSegment = (segmentId: number, heading: string | null, blocks: ReadonlyArray<DocumentBlock>): DocumentSegment => ({
  segmentId: `segment-${segmentId}`,
  kind: "narrative",
  heading,
  text: blocks.map((block) => block.text).join("\n\n"),
  blockIds: blocks.map((block) => block.blockId),
  sources: dedupeSources(blocks.flatMap((block) => block.sources)),
})

export class DocumentSegmentation extends Context.Service<
  DocumentSegmentation,
  {
    readonly segment: (
      document: FilingDocument,
    ) => Effect.Effect<ReadonlyArray<DocumentSegment>, DocumentSegmentationError>
  }
>()("@stockstory/DocumentSegmentation") {}

export const documentSegmentationLiveLayer = Layer.sync(DocumentSegmentation, () => {
  const segment = Effect.fn("DocumentSegmentation.segment")((document: FilingDocument) =>
    Effect.try({
      try: () => {
        const segments: Array<DocumentSegment> = []
        let segmentIndex = 0
        let currentHeading: string | null = null
        let pendingNarrativeBlocks: Array<DocumentBlock> = []

        const flushNarrative = () => {
          if (pendingNarrativeBlocks.length === 0) {
            return
          }

          segments.push(buildNarrativeSegment(segmentIndex, currentHeading, pendingNarrativeBlocks))
          segmentIndex += 1
          pendingNarrativeBlocks = []
        }

        for (const block of document.blocks) {
          if (block.kind === "heading") {
            flushNarrative()
            currentHeading = block.text
            segments.push({
              segmentId: `segment-${segmentIndex}`,
              kind: "heading",
              heading: block.text,
              text: block.text,
              blockIds: [block.blockId],
              sources: block.sources,
            })
            segmentIndex += 1
            continue
          }

          if (block.kind === "table") {
            flushNarrative()
            segments.push({
              segmentId: `segment-${segmentIndex}`,
              kind: "table",
              heading: currentHeading,
              text: block.text,
              blockIds: [block.blockId],
              sources: block.sources,
            })
            segmentIndex += 1
            continue
          }

          pendingNarrativeBlocks.push(block)
        }

        flushNarrative()
        return segments
      },
      catch: (cause) =>
        new DocumentSegmentationError({
          fileName: document.fileName,
          message: "Failed to segment filing document",
          cause,
        }),
    }),
  )

  return { segment }
})
