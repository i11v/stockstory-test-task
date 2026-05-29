import { resolve } from "node:path"

import { Console, Effect, Layer } from "effect"

import type { FlattenedRecord, SemanticNode } from "../src/filing-pipeline/document-schema.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "../src/filing-pipeline/semantic-tree.js"
import { FilingSource, filingSourceLiveLayer } from "../src/filing-runner/source.js"

const dataDirectory = resolve(import.meta.dir, "..", "data")
const maxPreviewLength = 220
const sectionPreviewCount = 3
const shortSectionWordThreshold = 5
const meaningfulSuspiciousTagNames = new Set(["header", "footer", "nav", "noscript", "img"])

const suspiciousXPathChecks = [
  {
    label: "noscript-ancestry",
    patterns: ["/noscript["],
  },
  {
    label: "page-chrome-ancestry",
    patterns: ["/header[", "/footer[", "/nav["],
  },
] as const

type SuspiciousLabel =
  | "ex-99-text"
  | "raw-markup-text"
  | (typeof suspiciousXPathChecks)[number]["label"]

type SectionMetrics = {
  readonly wordCount: number
  readonly renderedTextLength: number
  readonly isEmpty: boolean
  readonly isShort: boolean
  readonly isPageNumberOnly: boolean
  readonly isControlOnly: boolean
}

type RecordInspection = {
  readonly record: FlattenedRecord
  readonly previewText: string
  readonly labels: ReadonlyArray<SuspiciousLabel>
  readonly evidenceXpaths: ReadonlyArray<string>
  readonly suspiciousTagNames: ReadonlyArray<string>
  readonly sectionMetrics: SectionMetrics | null
}

type FileInspection = {
  readonly fileName: string
  readonly semanticNodeCount: number
  readonly topLevelNodeCount: number
  readonly flattenedRecordCount: number
  readonly sectionCount: number
  readonly tableCount: number
  readonly topLevelKindCounts: ReadonlyMap<string, number>
  readonly flattenedKindCounts: ReadonlyMap<string, number>
  readonly shortSectionCount: number
  readonly emptySectionCount: number
  readonly pageNumberOnlySectionCount: number
  readonly controlOnlySectionCount: number
  readonly longestSections: ReadonlyArray<RecordInspection>
  readonly shortestNonEmptySections: ReadonlyArray<RecordInspection>
  readonly suspiciousRecords: ReadonlyArray<RecordInspection>
  readonly suspiciousCategoryCounts: ReadonlyMap<SuspiciousLabel, number>
  readonly suspiciousTagCounts: ReadonlyMap<string, number>
}

type AggregateReport = {
  readonly fileCount: number
  readonly filesWithSuspiciousRecords: number
  readonly semanticNodeCount: number
  readonly topLevelNodeCount: number
  readonly flattenedRecordCount: number
  readonly sectionCount: number
  readonly tableCount: number
  readonly shortSectionCount: number
  readonly emptySectionCount: number
  readonly pageNumberOnlySectionCount: number
  readonly controlOnlySectionCount: number
  readonly topLevelKindCounts: ReadonlyMap<string, number>
  readonly flattenedKindCounts: ReadonlyMap<string, number>
  readonly suspiciousCategoryCounts: ReadonlyMap<SuspiciousLabel, number>
  readonly suspiciousCategoryFileCounts: ReadonlyMap<SuspiciousLabel, number>
  readonly suspiciousTagCounts: ReadonlyMap<string, number>
}

const normalizeWhitespace = (text: string): string => text.replace(/\s+/g, " ").trim()

const formatPreview = (text: string): string =>
  text.length <= maxPreviewLength ? text : `${text.slice(0, maxPreviewLength)}...`

const countWords = (text: string): number => {
  const normalized = normalizeWhitespace(text)
  return normalized.length === 0 ? 0 : normalized.split(" ").length
}

const isEmptySectionText = (text: string): boolean => normalizeWhitespace(text).length === 0

const isPageNumberOnlyText = (text: string): boolean =>
  /^(?:page\s+)?\d+(?:\s+(?:of|\/|-)\s*\d+)?$/i.test(normalizeWhitespace(text))

const isControlOnlyText = (text: string): boolean => normalizeWhitespace(text) === "Expand"

const containsRawMarkupText = (text: string): boolean => /<img\b/i.test(text)

const containsEnvelopeText = (text: string): boolean => /\bEX-99(?:\.\d+)?\b/i.test(text)

const incrementCount = <T extends string>(counts: Map<T, number>, key: T, amount = 1): void => {
  counts.set(key, (counts.get(key) ?? 0) + amount)
}

const sortCounts = <T extends string>(counts: ReadonlyMap<T, number>): Array<readonly [T, number]> =>
  [...counts.entries()].sort((left, right) => {
    if (right[1] !== left[1]) {
      return right[1] - left[1]
    }

    return left[0].localeCompare(right[0])
  })

const formatCountSummary = <T extends string>(counts: ReadonlyMap<T, number>): string => {
  const entries = sortCounts(counts)
  return entries.length === 0 ? "-" : entries.map(([key, value]) => `${key}=${value}`).join(", ")
}

const buildNodeIndex = (root: SemanticNode): Map<string, SemanticNode> => {
  const index = new Map<string, SemanticNode>()

  const visit = (node: SemanticNode) => {
    index.set(node.nodeId, node)

    if (node.kind === "text") {
      return
    }

    for (const child of node.children) {
      visit(child)
    }
  }

  visit(root)
  return index
}

const countSemanticNodes = (root: SemanticNode): number => {
  if (root.kind === "text") {
    return 1
  }

  return 1 + root.children.reduce((count, child) => count + countSemanticNodes(child), 0)
}

const collectLineageXpaths = (node: SemanticNode): Array<string> => {
  const xpaths = [...node.lineage.xpaths]

  if (node.kind === "text") {
    return xpaths
  }

  for (const child of node.children) {
    xpaths.push(...collectLineageXpaths(child))
  }

  return [...new Set(xpaths)]
}

const extractMeaningfulSuspiciousTagNames = (input: {
  readonly text: string
  readonly xpaths: ReadonlyArray<string>
}): Array<string> => {
  const tagNames = new Set<string>()

  for (const xpath of input.xpaths) {
    const matches = xpath.matchAll(/\/([a-z-]+)\[/gi)

    for (const match of matches) {
      const tagName = match[1]?.toLowerCase()

      if (tagName !== undefined && meaningfulSuspiciousTagNames.has(tagName)) {
        tagNames.add(tagName)
      }
    }
  }

  if (containsRawMarkupText(input.text)) {
    tagNames.add("img")
  }

  return [...tagNames].sort((left, right) => left.localeCompare(right))
}

const buildSectionMetrics = (record: FlattenedRecord): SectionMetrics | null => {
  if (record.kind !== "section") {
    return null
  }

  const normalizedText = normalizeWhitespace(record.text)
  const wordCount = countWords(record.text)
  const isEmpty = isEmptySectionText(record.text)

  return {
    wordCount,
    renderedTextLength: normalizedText.length,
    isEmpty,
    isShort: !isEmpty && wordCount <= shortSectionWordThreshold,
    isPageNumberOnly: !isEmpty && isPageNumberOnlyText(record.text),
    isControlOnly: !isEmpty && isControlOnlyText(record.text),
  }
}

const inspectRecord = (record: FlattenedRecord, node: SemanticNode): RecordInspection => {
  const labels: Array<SuspiciousLabel> = []
  const evidenceXpaths = new Set<string>()

  if (containsEnvelopeText(record.text)) {
    labels.push("ex-99-text")
  }

  if (containsRawMarkupText(record.text)) {
    labels.push("raw-markup-text")
  }

  const lineageXpaths = collectLineageXpaths(node)

  for (const check of suspiciousXPathChecks) {
    const matches = lineageXpaths.filter((xpath) =>
      check.patterns.some((pattern) => xpath.toLowerCase().includes(pattern)),
    )

    if (matches.length === 0) {
      continue
    }

    labels.push(check.label)

    for (const match of matches) {
      evidenceXpaths.add(match)
    }
  }

  const sortedLabels = [...new Set(labels)].sort((left, right) => left.localeCompare(right))
  const sortedEvidenceXpaths = [...evidenceXpaths].sort((left, right) => left.localeCompare(right))

  return {
    record,
    previewText: formatPreview(normalizeWhitespace(record.text)),
    labels: sortedLabels,
    evidenceXpaths: sortedEvidenceXpaths,
    suspiciousTagNames: extractMeaningfulSuspiciousTagNames({
      text: record.text,
      xpaths: sortedEvidenceXpaths,
    }),
    sectionMetrics: buildSectionMetrics(record),
  }
}

const selectSectionExtremes = (
  sections: ReadonlyArray<RecordInspection>,
  direction: "longest" | "shortest",
): Array<RecordInspection> => {
  const ranked = [...sections].sort((left, right) => {
    const leftLength = left.sectionMetrics?.renderedTextLength ?? 0
    const rightLength = right.sectionMetrics?.renderedTextLength ?? 0

    if (direction === "longest") {
      if (rightLength !== leftLength) {
        return rightLength - leftLength
      }
    } else if (leftLength !== rightLength) {
      return leftLength - rightLength
    }

    return left.record.recordId.localeCompare(right.record.recordId)
  })

  return ranked.slice(0, sectionPreviewCount)
}

const formatSectionPreviewList = (records: ReadonlyArray<RecordInspection>): string => {
  if (records.length === 0) {
    return "-"
  }

  return records
    .map((inspection) => {
      const metrics = inspection.sectionMetrics
      const wordCount = metrics?.wordCount ?? 0
      const renderedTextLength = metrics?.renderedTextLength ?? 0

      return `${inspection.record.recordId}(${wordCount}w/${renderedTextLength}c): ${JSON.stringify(inspection.previewText)}`
    })
    .join(" | ")
}

const formatSuspiciousRecord = (inspection: RecordInspection, index: number): Array<string> => {
  const metrics = inspection.sectionMetrics
  const details = [
    `  [${index}] ${inspection.record.kind}`,
    `id=${inspection.record.recordId}`,
    `labels=${inspection.labels.join(",")}`,
  ]

  if (metrics !== null) {
    details.push(`words=${metrics.wordCount}`)
  }

  details.push(`text=${JSON.stringify(inspection.previewText)}`)

  const lines = [details.join(" | ")]

  if (inspection.evidenceXpaths.length > 0) {
    const previewXpaths = inspection.evidenceXpaths.slice(0, 3)
    const omittedCount = inspection.evidenceXpaths.length - previewXpaths.length
    const evidenceText = previewXpaths.join(" ; ")
    lines.push(
      `      evidence=${evidenceText}${omittedCount > 0 ? ` ; ... ${omittedCount} more` : ""}`,
    )
  }

  if (inspection.suspiciousTagNames.length > 0) {
    lines.push(`      tags=${inspection.suspiciousTagNames.join(",")}`)
  }

  return lines
}

const inspectFile = Effect.fn("inspectSegments.inspectFile")(function* (fileName: string) {
  const filingSource = yield* FilingSource
  const semanticTreeProjector = yield* SemanticTreeProjector

  const rawHtml = yield* filingSource.readFile(dataDirectory, fileName)
  const document = yield* semanticTreeProjector.build({ fileName, html: rawHtml })
  const nodeIndex = buildNodeIndex(document.tree)
  const topLevelKindCounts = new Map<string, number>()
  const flattenedKindCounts = new Map<string, number>()
  const suspiciousCategoryCounts = new Map<SuspiciousLabel, number>()
  const suspiciousTagCounts = new Map<string, number>()
  const recordInspections: Array<RecordInspection> = []

  for (const node of document.tree.children) {
    incrementCount(topLevelKindCounts, node.kind)
  }

  for (const record of document.flattened) {
    incrementCount(flattenedKindCounts, record.kind)

    const node = nodeIndex.get(record.semanticNodeId)

    if (node === undefined) {
      throw new Error(`Missing semantic node for record ${record.recordId}`)
    }

    const inspection = inspectRecord(record, node)
    recordInspections.push(inspection)

    for (const label of inspection.labels) {
      incrementCount(suspiciousCategoryCounts, label)
    }

    for (const tagName of inspection.suspiciousTagNames) {
      incrementCount(suspiciousTagCounts, tagName)
    }
  }

  const sectionInspections = recordInspections.filter(
    (inspection) => inspection.record.kind === "section",
  )
  const nonEmptySectionInspections = sectionInspections.filter(
    (inspection) => !(inspection.sectionMetrics?.isEmpty ?? true),
  )

  return {
    fileName,
    semanticNodeCount: countSemanticNodes(document.tree),
    topLevelNodeCount: document.tree.children.length,
    flattenedRecordCount: document.flattened.length,
    sectionCount: sectionInspections.length,
    tableCount: recordInspections.length - sectionInspections.length,
    topLevelKindCounts,
    flattenedKindCounts,
    shortSectionCount: sectionInspections.filter((inspection) => inspection.sectionMetrics?.isShort ?? false)
      .length,
    emptySectionCount: sectionInspections.filter((inspection) => inspection.sectionMetrics?.isEmpty ?? false)
      .length,
    pageNumberOnlySectionCount: sectionInspections.filter(
      (inspection) => inspection.sectionMetrics?.isPageNumberOnly ?? false,
    ).length,
    controlOnlySectionCount: sectionInspections.filter(
      (inspection) => inspection.sectionMetrics?.isControlOnly ?? false,
    ).length,
    longestSections: selectSectionExtremes(sectionInspections, "longest"),
    shortestNonEmptySections: selectSectionExtremes(nonEmptySectionInspections, "shortest"),
    suspiciousRecords: recordInspections.filter((inspection) => inspection.labels.length > 0),
    suspiciousCategoryCounts,
    suspiciousTagCounts,
  } satisfies FileInspection
})

const resolveSelectedFiles = Effect.fn("inspectSegments.resolveSelectedFiles")(function* () {
  const filingSource = yield* FilingSource
  const explicitFileNames = process.argv.slice(2)

  if (explicitFileNames.length > 0) {
    return {
      mode: "explicit" as const,
      fileNames: explicitFileNames,
    }
  }

  return {
    mode: "corpus" as const,
    fileNames: yield* filingSource.listTopLevelHtmlFiles(dataDirectory),
  }
})

const buildAggregateReport = (fileInspections: ReadonlyArray<FileInspection>): AggregateReport => {
  const topLevelKindCounts = new Map<string, number>()
  const flattenedKindCounts = new Map<string, number>()
  const suspiciousCategoryCounts = new Map<SuspiciousLabel, number>()
  const suspiciousCategoryFileCounts = new Map<SuspiciousLabel, number>()
  const suspiciousTagCounts = new Map<string, number>()

  let filesWithSuspiciousRecords = 0
  let semanticNodeCount = 0
  let topLevelNodeCount = 0
  let flattenedRecordCount = 0
  let sectionCount = 0
  let tableCount = 0
  let shortSectionCount = 0
  let emptySectionCount = 0
  let pageNumberOnlySectionCount = 0
  let controlOnlySectionCount = 0

  for (const inspection of fileInspections) {
    semanticNodeCount += inspection.semanticNodeCount
    topLevelNodeCount += inspection.topLevelNodeCount
    flattenedRecordCount += inspection.flattenedRecordCount
    sectionCount += inspection.sectionCount
    tableCount += inspection.tableCount
    shortSectionCount += inspection.shortSectionCount
    emptySectionCount += inspection.emptySectionCount
    pageNumberOnlySectionCount += inspection.pageNumberOnlySectionCount
    controlOnlySectionCount += inspection.controlOnlySectionCount

    if (inspection.suspiciousRecords.length > 0) {
      filesWithSuspiciousRecords += 1
    }

    for (const [kind, count] of inspection.topLevelKindCounts.entries()) {
      incrementCount(topLevelKindCounts, kind, count)
    }

    for (const [kind, count] of inspection.flattenedKindCounts.entries()) {
      incrementCount(flattenedKindCounts, kind, count)
    }

    for (const [label, count] of inspection.suspiciousCategoryCounts.entries()) {
      incrementCount(suspiciousCategoryCounts, label, count)
      incrementCount(suspiciousCategoryFileCounts, label, 1)
    }

    for (const [tagName, count] of inspection.suspiciousTagCounts.entries()) {
      incrementCount(suspiciousTagCounts, tagName, count)
    }
  }

  return {
    fileCount: fileInspections.length,
    filesWithSuspiciousRecords,
    semanticNodeCount,
    topLevelNodeCount,
    flattenedRecordCount,
    sectionCount,
    tableCount,
    shortSectionCount,
    emptySectionCount,
    pageNumberOnlySectionCount,
    controlOnlySectionCount,
    topLevelKindCounts,
    flattenedKindCounts,
    suspiciousCategoryCounts,
    suspiciousCategoryFileCounts,
    suspiciousTagCounts,
  }
}

const formatSummaryLine = (inspection: FileInspection): string =>
  [
    inspection.fileName,
    `semanticNodes=${inspection.semanticNodeCount}`,
    `topLevel=${inspection.topLevelNodeCount}`,
    `flattened=${inspection.flattenedRecordCount}`,
    `sections=${inspection.sectionCount}`,
    `tables=${inspection.tableCount}`,
    `short=${inspection.shortSectionCount}`,
    `empty=${inspection.emptySectionCount}`,
    `pageOnly=${inspection.pageNumberOnlySectionCount}`,
    `controlOnly=${inspection.controlOnlySectionCount}`,
    `suspicious=${inspection.suspiciousRecords.length}`,
  ].join(" | ")

const formatFileReport = (inspection: FileInspection, expanded: boolean): string => {
  if (!expanded) {
    return formatSummaryLine(inspection)
  }

  const lines = [
    `# ${inspection.fileName}`,
    formatSummaryLine(inspection),
    `topLevelKinds: ${formatCountSummary(inspection.topLevelKindCounts)}`,
    `flattenedKinds: ${formatCountSummary(inspection.flattenedKindCounts)}`,
    `suspiciousCategories: ${formatCountSummary(inspection.suspiciousCategoryCounts)}`,
    `suspiciousTags: ${formatCountSummary(inspection.suspiciousTagCounts)}`,
    `longestSections: ${formatSectionPreviewList(inspection.longestSections)}`,
    `shortestNonEmptySections: ${formatSectionPreviewList(inspection.shortestNonEmptySections)}`,
  ]

  if (inspection.suspiciousRecords.length > 0) {
    lines.push("suspiciousRecords:")

    for (const [index, suspiciousRecord] of inspection.suspiciousRecords.entries()) {
      lines.push(...formatSuspiciousRecord(suspiciousRecord, index))
    }
  }

  return lines.join("\n")
}

const formatAggregateReport = (aggregate: AggregateReport): string => {
  const suspiciousCategoryEntries = sortCounts(aggregate.suspiciousCategoryCounts)
  const suspiciousCategorySummary =
    suspiciousCategoryEntries.length === 0
      ? "-"
      : suspiciousCategoryEntries
          .map(([label, count]) => {
            const fileCount = aggregate.suspiciousCategoryFileCounts.get(label) ?? 0
            return `${label}=${count} records in ${fileCount} file${fileCount === 1 ? "" : "s"}`
          })
          .join(", ")

  return [
    "# Aggregate",
    `files=${aggregate.fileCount}, filesWithSuspiciousRecords=${aggregate.filesWithSuspiciousRecords}`,
    `semanticNodes=${aggregate.semanticNodeCount}, topLevel=${aggregate.topLevelNodeCount}, flattened=${aggregate.flattenedRecordCount}, sections=${aggregate.sectionCount}, tables=${aggregate.tableCount}`,
    `short=${aggregate.shortSectionCount}, empty=${aggregate.emptySectionCount}, pageOnly=${aggregate.pageNumberOnlySectionCount}, controlOnly=${aggregate.controlOnlySectionCount}`,
    `topLevelKinds: ${formatCountSummary(aggregate.topLevelKindCounts)}`,
    `flattenedKinds: ${formatCountSummary(aggregate.flattenedKindCounts)}`,
    `suspiciousCategories: ${suspiciousCategorySummary}`,
    `suspiciousTags: ${formatCountSummary(aggregate.suspiciousTagCounts)}`,
  ].join("\n")
}

const formatReport = (input: {
  readonly mode: "corpus" | "explicit"
  readonly inspections: ReadonlyArray<FileInspection>
}): string => {
  const aggregate = buildAggregateReport(input.inspections)
  const fileReports = input.inspections.map((inspection) => {
    const expanded = input.mode === "explicit" || inspection.suspiciousRecords.length > 0
    return formatFileReport(inspection, expanded)
  })

  return [...fileReports, formatAggregateReport(aggregate)].join("\n\n")
}

const appLayer = Layer.mergeAll(filingSourceLiveLayer, semanticTreeProjectorLiveLayer)

const program = Effect.gen(function* () {
  const selection = yield* resolveSelectedFiles()
  const inspections = yield* Effect.forEach(selection.fileNames, inspectFile, { concurrency: 1 })
  yield* Console.log(formatReport({ mode: selection.mode, inspections }))
}).pipe(Effect.provide(appLayer))

void Effect.runPromise(program)
