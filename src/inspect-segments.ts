import { resolve } from "node:path"

import { Console, Effect, Layer } from "effect"

import type { FlattenedRecord, SemanticNode } from "./filing-pipeline/document-schema.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "./filing-pipeline/semantic-tree.js"
import { FilingSource, filingSourceLiveLayer } from "./filing-runner/source.js"

const dataDirectory = resolve(process.cwd(), "data")
const defaultFileNames = ["TRIP_2025_Q4.html", "TSM_2024_Q2.html", "BLND_2025_Q4.html"]
const maxPreviewLength = 220
const maxTopLevelNodesPerFile = 20
const maxFlattenedRecordsPerFile = 12

const formatPreview = (text: string): string =>
  text.length <= maxPreviewLength ? text : `${text.slice(0, maxPreviewLength)}...`

const formatLineage = (node: { readonly lineage: { readonly startIndex: number; readonly endIndex: number; readonly xpaths: ReadonlyArray<string> } }): string =>
  `offset=${node.lineage.startIndex}-${node.lineage.endIndex}, xpaths=${node.lineage.xpaths.join(",")}`

const formatNode = (node: SemanticNode, index: number): string =>
  [
    `  [${index}] ${node.kind}`,
    `id=${node.nodeId}`,
    `lineage=${formatLineage(node)}`,
    `text=${JSON.stringify(formatPreview(renderPreviewText(node)))}`,
  ].join(" | ")

const formatRecord = (record: FlattenedRecord, index: number): string => {
  return [
    `  [${index}] ${record.kind}`,
    `id=${record.recordId}`,
    `node=${record.semanticNodeId}`,
    `lineage=offset=${record.lineage.startIndex}-${record.lineage.endIndex}`,
    `text=${JSON.stringify(formatPreview(record.text))}`,
  ].join(" | ")
}

const inspectFile = Effect.fn("inspectSegments.inspectFile")(function* (fileName: string) {
  const filingSource = yield* FilingSource
  const semanticTreeProjector = yield* SemanticTreeProjector

  const rawHtml = yield* filingSource.readFile(dataDirectory, fileName)
  const document = yield* semanticTreeProjector.build({ fileName, html: rawHtml })

  const previewNodes = document.tree.children.slice(0, maxTopLevelNodesPerFile)
  const previewRecords = document.flattened.slice(0, maxFlattenedRecordsPerFile)
  const tableCount = document.flattened.filter((record) => record.kind === "table").length
  const sectionCount = document.flattened.filter((record) => record.kind === "section").length

  yield* Console.log(`\n# ${fileName}`)
  yield* Console.log(
    `topLevelNodes=${document.tree.children.length}, flattened=${document.flattened.length}, sections=${sectionCount}, tables=${tableCount}`,
  )
  yield* Console.log(`metadata.title=${document.tree.metadata.title ?? "-"}`)
  yield* Console.log("\n## Top-Level Nodes")

  for (const [index, node] of previewNodes.entries()) {
    yield* Console.log(formatNode(node, index))
  }

  if (document.tree.children.length > previewNodes.length) {
    yield* Console.log(`  ... ${document.tree.children.length - previewNodes.length} more nodes omitted`)
  }

  yield* Console.log("\n## Flattened Records")

  for (const [index, record] of previewRecords.entries()) {
    yield* Console.log(formatRecord(record, index))
  }

  if (document.flattened.length > previewRecords.length) {
    yield* Console.log(`  ... ${document.flattened.length - previewRecords.length} more records omitted`)
  }
})

const renderPreviewText = (node: SemanticNode): string => {
  if (node.kind === "text") {
    return node.text
  }

  return node.children.map(renderPreviewText).join(" ").replace(/\s+/g, " ").trim()
}

const appLayer = Layer.mergeAll(filingSourceLiveLayer, semanticTreeProjectorLiveLayer)

const fileNames = process.argv.slice(2)
const selectedFileNames = fileNames.length === 0 ? defaultFileNames : fileNames

const program = Effect.forEach(selectedFileNames, inspectFile, { concurrency: 1 }).pipe(
  Effect.provide(appLayer),
)

void Effect.runPromise(program)
