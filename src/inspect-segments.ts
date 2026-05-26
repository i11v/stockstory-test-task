import { resolve } from "node:path"

import { Console, Effect, Layer } from "effect"

import type { SourceReference } from "./filing-pipeline/fact-schema.js"
import type { DocumentBlock, DocumentSegment } from "./filing-pipeline/document-schema.js"
import {
  DocumentBlockParser,
  documentBlockParserLiveLayer,
} from "./filing-pipeline/document-block-parser.js"
import {
  DocumentSegmentation,
  documentSegmentationLiveLayer,
} from "./filing-pipeline/document-segmentation.js"
import { HtmlCleanup, htmlCleanupLiveLayer } from "./filing-pipeline/html-cleanup.js"
import { FilingSource, filingSourceLiveLayer } from "./filing-runner/source.js"

const dataDirectory = resolve(process.cwd(), "data")
const defaultFileNames = ["TRIP_2025_Q4.html", "TSM_2024_Q2.html", "BLND_2025_Q4.html"]
const maxPreviewLength = 220
const maxBlocksPerFile = 20
const maxSegmentsPerFile = 12
const maxSourcePreviewCount = 4

const formatPreview = (text: string): string =>
  text.length <= maxPreviewLength ? text : `${text.slice(0, maxPreviewLength)}...`

const formatSource = (source: SourceReference): string => {
  if (source.type === "xpath") {
    return `xpath=${source.value}`
  }

  return `offset=${source.startOffset}-${source.endOffset}`
}

const formatSources = (sources: ReadonlyArray<SourceReference>): string => {
  const preview = sources.slice(0, maxSourcePreviewCount).map(formatSource)
  const remainingCount = sources.length - preview.length

  return remainingCount > 0
    ? `${preview.join(", ")}, ... +${remainingCount} more`
    : preview.join(", ")
}

const formatBlock = (block: DocumentBlock, index: number): string =>
  [
    `  [${index}] ${block.kind}`,
    `id=${block.blockId}`,
    `sources=${formatSources(block.sources)}`,
    `text=${JSON.stringify(formatPreview(block.text))}`,
  ].join(" | ")

const formatSegment = (segment: DocumentSegment, index: number): string => {
  const heading = segment.heading === null ? "-" : segment.heading

  return [
    `  [${index}] ${segment.kind}`,
    `id=${segment.segmentId}`,
    `heading=${heading}`,
    `blocks=${segment.blockIds.join(",")}`,
    `sources=${formatSources(segment.sources)}`,
    `text=${JSON.stringify(formatPreview(segment.text))}`,
  ].join(" | ")
}

const inspectFile = Effect.fn("inspectSegments.inspectFile")(function* (fileName: string) {
  const filingSource = yield* FilingSource
  const htmlCleanup = yield* HtmlCleanup
  const documentBlockParser = yield* DocumentBlockParser
  const documentSegmentation = yield* DocumentSegmentation

  const rawHtml = yield* filingSource.readFile(dataDirectory, fileName)
  const cleanedHtml = yield* htmlCleanup.cleanup(rawHtml)
  const document = yield* documentBlockParser.build({ fileName, html: cleanedHtml })
  const segments = yield* documentSegmentation.segment(document)

  const tableCount = segments.filter((segment) => segment.kind === "table").length
  const narrativeCount = segments.filter((segment) => segment.kind === "narrative").length
  const headingCount = segments.filter((segment) => segment.kind === "heading").length
  const previewBlocks = document.blocks.slice(0, maxBlocksPerFile)
  const previewSegments = segments.slice(0, maxSegmentsPerFile)

  yield* Console.log(`\n# ${fileName}`)
  yield* Console.log(
    `blocks=${document.blocks.length}, segments=${segments.length}, headings=${headingCount}, narrative=${narrativeCount}, tables=${tableCount}`,
  )
  yield* Console.log("\n## Blocks")

  for (const [index, block] of previewBlocks.entries()) {
    yield* Console.log(formatBlock(block, index))
  }

  if (document.blocks.length > previewBlocks.length) {
    yield* Console.log(`  ... ${document.blocks.length - previewBlocks.length} more blocks omitted`)
  }

  yield* Console.log("\n## Segments")

  for (const [index, segment] of previewSegments.entries()) {
    yield* Console.log(formatSegment(segment, index))
  }

  if (segments.length > previewSegments.length) {
    yield* Console.log(`  ... ${segments.length - previewSegments.length} more segments omitted`)
  }
})

const appLayer = Layer.mergeAll(
  filingSourceLiveLayer,
  htmlCleanupLiveLayer,
  documentBlockParserLiveLayer,
  documentSegmentationLiveLayer,
)

const fileNames = process.argv.slice(2)
const selectedFileNames = fileNames.length === 0 ? defaultFileNames : fileNames

const program = Effect.forEach(selectedFileNames, inspectFile, { concurrency: 1 }).pipe(
  Effect.provide(appLayer),
)

void Effect.runPromise(program)
