import { describe, expect, test } from "bun:test"
import { load } from "cheerio"
import { Effect } from "effect"

import type {
  FlattenedSectionRecord,
  FlattenedTableRecord,
  SemanticDocument,
  SemanticNode,
} from "../document-schema.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "../semantic-tree.js"
import { resolveXPathHtmlSnippet } from "./xpath-resolution.js"

const buildDocument = (input: { readonly fileName: string; readonly html: string }) =>
  Effect.gen(function* () {
    const semanticTreeProjector = yield* SemanticTreeProjector
    return yield* semanticTreeProjector.build(input)
  }).pipe(Effect.provide(semanticTreeProjectorLiveLayer), Effect.runPromise)

const loadFixture = async (fileName: string): Promise<string> =>
  Bun.file(new URL(`../../../data/${fileName}`, import.meta.url)).text()

const loadCorpusDocuments = async <const TFileNames extends ReadonlyArray<string>>(
  ...fileNames: TFileNames
): Promise<{ [TIndex in keyof TFileNames]: SemanticDocument }> =>
  Promise.all(
    fileNames.map(async (fileName) => {
      const html = await loadFixture(fileName)
      return buildDocument({ fileName, html })
    }),
  ) as Promise<{ [TIndex in keyof TFileNames]: SemanticDocument }>

const normalizeWhitespace = (text: string): string => text.replace(/\s+/g, " ").trim()

const getHtmlText = (html: string): string => normalizeWhitespace(load(html).text())

const getSectionRecords = (document: SemanticDocument): Array<FlattenedSectionRecord> =>
  document.flattened.filter(
    (record): record is FlattenedSectionRecord => record.kind === "section",
  )

const getTableRecords = (document: SemanticDocument): Array<FlattenedTableRecord> =>
  document.flattened.filter((record): record is FlattenedTableRecord => record.kind === "table")

const getSectionTexts = (document: SemanticDocument): Array<string> =>
  getSectionRecords(document).map((record) => record.text)

const collectNodes = (node: SemanticNode): Array<SemanticNode> => {
  if (node.kind === "text") {
    return [node]
  }

  return [node, ...node.children.flatMap(collectNodes)]
}

const renderNodeText = (node: SemanticNode): string => {
  if (node.kind === "text") {
    return node.text
  }

  const childTexts = node.children.map(renderNodeText).filter((text) => text.length > 0)

  if (node.kind === "document" || node.kind === "section") {
    return childTexts.join("\n\n")
  }

  if (node.kind === "list" || node.kind === "table") {
    return childTexts.join("\n")
  }

  return normalizeWhitespace(childTexts.join(" "))
}

const expectNoRecordText = (
  document: SemanticDocument,
  predicate: (normalizedText: string) => boolean,
): void => {
  expect(
    document.flattened.some((record) => predicate(normalizeWhitespace(record.text))),
  ).toBe(false)
}

const expectKeyTexts = (texts: ReadonlyArray<string>, expectedPhrases: ReadonlyArray<string>): void => {
  for (const phrase of expectedPhrases) {
    expect(texts.some((text) => text.includes(phrase))).toBe(true)
  }
}

const expectRecordLineageSlice = (document: SemanticDocument, phrase: string): void => {
  const record = document.flattened.find((candidate) => candidate.text.includes(phrase))

  expect(record).toBeDefined()
  expect(record?.html).toBe(
    document.html.slice(record!.lineage.startIndex, record!.lineage.endIndex),
  )
  expect(getHtmlText(record!.html)).toContain(phrase)
}

const expectHeadingLineage = (document: SemanticDocument, phrase: string): void => {
  const heading = collectNodes(document.tree).find(
    (node) => node.kind === "heading" && renderNodeText(node).includes(phrase),
  )

  expect(heading).toBeDefined()

  const elementXPath = heading?.lineage.xpaths.find((xpath) => !xpath.includes("/text()["))

  expect(elementXPath).toBeDefined()
  expect(getHtmlText(resolveXPathHtmlSnippet(document.html, elementXPath!))).toContain(phrase)
  expect(getHtmlText(document.html.slice(heading!.lineage.startIndex, heading!.lineage.endIndex))).toContain(
    phrase,
  )
}

describe("SemanticTreeProjector corpus regressions", () => {
  test("suppresses SEC envelope noise on representative SEC exhibit files", async () => {
    const [tripDocument, cohuDocument] = await loadCorpusDocuments(
      "TRIP_2025_Q4.html",
      "COHU_2025_Q4.html",
    )

    expect(getSectionTexts(tripDocument)[0]).toContain("Tripadvisor (TRIP) Segment Reporting Update Memo")
    expectNoRecordText(tripDocument, (text) => text.includes("trip-ex99_2.htm"))
    expectNoRecordText(cohuDocument, (text) => text.includes("ex_919868.htm"))

    for (const document of [tripDocument, cohuDocument]) {
      expectNoRecordText(document, (text) => text.includes("https://www.sec.gov/akam/13/"))
      expectNoRecordText(document, (text) => text.includes("<img"))
    }
  })

  test("suppresses noscript tracking output on representative files", async () => {
    const [tripDocument, cohuDocument] = await loadCorpusDocuments(
      "TRIP_2025_Q4.html",
      "COHU_2025_Q4.html",
    )

    for (const document of [tripDocument, cohuDocument]) {
      expect(
        collectNodes(document.tree).some(
          (node) => node.kind !== "text" && "tagName" in node && node.tagName === "noscript",
        ),
      ).toBe(false)
      expectNoRecordText(document, (text) => text.includes("<img"))
    }
  })

  test("suppresses empty, page-number-only, and standalone control sections on representative filings", async () => {
    const [tsemDocument, mxlDocument, vrmDocument, sklzDocument] = await loadCorpusDocuments(
      "TSEM_2022_Q2.html",
      "MXL_2025_Q4.html",
      "VRM_2024_Q3.html",
      "SKLZ_2025_Q4.html",
    )

    expect(getSectionTexts(tsemDocument).every((text) => normalizeWhitespace(text).length > 0)).toBe(true)

    for (const document of [mxlDocument, vrmDocument]) {
      expectNoRecordText(document, (text) =>
        /^(?:page\s+)?-?\s*\d{1,3}\s*-?(?:\s+(?:of|\/|-)\s*\d{1,3})?$/i.test(text),
      )
    }

    expectNoRecordText(sklzDocument, (text) => text === "Expand")
  })

  test("reduces page chrome artifacts on representative publisher-hosted filings", async () => {
    const [weavDocument, zipDocument, sklzDocument, wishDocument] = await loadCorpusDocuments(
      "WEAV_2025_Q4.html",
      "ZIP_2023_Q4.html",
      "SKLZ_2025_Q4.html",
      "WISH_2024_Q1.html",
    )

    for (const document of [weavDocument, zipDocument, sklzDocument]) {
      const sectionTexts = getSectionTexts(document).map(normalizeWhitespace)

      expect(sectionTexts.some((text) => text.startsWith("Contact Us Contact Us Newsroom"))).toBe(false)
      expect(sectionTexts.some((text) => text.includes("Privacy Preference Center"))).toBe(false)
      expect(sectionTexts.some((text) => text.includes("Manage Consent Preferences"))).toBe(false)
      expect(getSectionRecords(document).length).toBeGreaterThanOrEqual(8)
      expect(document.flattened.length).toBeLessThanOrEqual(20)
    }

    expectKeyTexts(getSectionTexts(weavDocument), ["Weave Announces Fourth Quarter"])
    expectKeyTexts(getSectionTexts(zipDocument), ["ZipRecruiter Announces Fourth Quarter"])
    expectKeyTexts(getSectionTexts(sklzDocument), ["Skillz Reports 2025 Fourth Quarter"])

    const wishSectionTexts = getSectionTexts(wishDocument).map(normalizeWhitespace)
    expect(wishSectionTexts.some((text) => text.startsWith("Share "))).toBe(false)
    expect(wishSectionTexts.some((text) => text.startsWith("OAKLAND, Calif., May 08, 2024"))).toBe(true)
  })

  test("preserves table output and key headings on representative filings", async () => {
    const [gfsDocument, wishDocument] = await loadCorpusDocuments(
      "GFS_2025_Q4.html",
      "WISH_2024_Q1.html",
    )

    expect(getTableRecords(gfsDocument).length).toBeGreaterThanOrEqual(10)
    expect(getTableRecords(gfsDocument).length).toBeLessThanOrEqual(20)
    expect(getTableRecords(wishDocument).length).toBeGreaterThanOrEqual(5)
    expect(getTableRecords(wishDocument).length).toBeLessThanOrEqual(8)

    expectKeyTexts(getSectionTexts(gfsDocument), [
      "Key Fourth Quarter Financial Highlights",
      "Financial Measures (Non-IFRS)",
    ])
    expectKeyTexts(getSectionTexts(wishDocument), [
      "Other Financial Data",
      "Consolidated Statements of Cash Flows",
    ])

    expect(
      getTableRecords(gfsDocument).some((record) =>
        record.text.includes("Condensed Consolidated Statements of Cash Flows"),
      ),
    ).toBe(true)
  })

  test("preserves lineage slices on representative nodes after hardening", async () => {
    const [weavDocument, zipDocument, gfsDocument] = await loadCorpusDocuments(
      "WEAV_2025_Q4.html",
      "ZIP_2023_Q4.html",
      "GFS_2025_Q4.html",
    )

    expectHeadingLineage(weavDocument, "Weave Announces Fourth Quarter")
    expectHeadingLineage(zipDocument, "ZipRecruiter Announces Fourth Quarter")
    expectRecordLineageSlice(gfsDocument, "Financial Measures (Non-IFRS)")
    expectRecordLineageSlice(gfsDocument, "Condensed Consolidated Statements of Cash Flows")
  })
})
