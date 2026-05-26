import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"

import {
  DocumentBlockParser,
  documentBlockParserLiveLayer,
} from "../document-block-parser.js"
import {
  DocumentSegmentation,
  documentSegmentationLiveLayer,
} from "../document-segmentation.js"
import type { SourceReference } from "../fact-schema.js"
import { resolveXPathHtmlSnippet } from "./xpath-resolution.js"

const segmentationTestLayer = Layer.merge(
  documentBlockParserLiveLayer,
  documentSegmentationLiveLayer,
)

const segmentDocument = (input: { readonly fileName: string; readonly html: string }) =>
  Effect.gen(function* () {
    const documentBlockParser = yield* DocumentBlockParser
    const documentSegmentation = yield* DocumentSegmentation
    const document = yield* documentBlockParser.build(input)

    return yield* documentSegmentation.segment(document)
  }).pipe(Effect.provide(segmentationTestLayer), Effect.runPromise)

const getXPathSource = (sources: ReadonlyArray<SourceReference>) => {
  const source = sources.find(
    (candidate): candidate is Extract<SourceReference, { readonly type: "xpath" }> =>
      candidate.type === "xpath",
  )

  expect(source).toBeDefined()
  return source!
}

const getOffsetRangeSources = (sources: ReadonlyArray<SourceReference>) =>
  sources.filter(
    (candidate): candidate is Extract<SourceReference, { readonly type: "offset-range" }> =>
      candidate.type === "offset-range",
  )

const expectSegmentLineage = (input: {
  readonly html: string
  readonly sources: ReadonlyArray<SourceReference>
  readonly xpaths: ReadonlyArray<string>
  readonly snippets: ReadonlyArray<string>
}) => {
  const xpathSources = input.sources
    .filter(
      (candidate): candidate is Extract<SourceReference, { readonly type: "xpath" }> =>
        candidate.type === "xpath",
    )
    .map((source) => source.value)
  const offsetRangeSources = getOffsetRangeSources(input.sources)

  expect(xpathSources).toEqual([...input.xpaths])
  expect(offsetRangeSources).toHaveLength(input.snippets.length)

  for (const [index, snippet] of input.snippets.entries()) {
    const expectedStartOffset = input.html.indexOf(snippet)
    const offsetRangeSource = offsetRangeSources[index]
    const xpathSource = xpathSources[index]

    expect(expectedStartOffset).toBeGreaterThanOrEqual(0)
    expect(offsetRangeSource?.startOffset).toBe(expectedStartOffset)
    expect(offsetRangeSource?.endOffset).toBe(expectedStartOffset + snippet.length)
    expect(input.html.slice(offsetRangeSource!.startOffset, offsetRangeSource!.endOffset)).toBe(snippet)
    expect(resolveXPathHtmlSnippet(input.html, xpathSource!)).toBe(snippet)
  }
}

describe("DocumentSegmentation", () => {
  test("groups narrative blocks under the current heading and preserves exact block lineage", async () => {
    const html = `
        <html>
          <body>
            <h1>Financial Outlook</h1>
            <p>We expect revenue growth next quarter.</p>
            <p>Management remains confident in guidance.</p>
            <table>
              <tr><th>Metric</th><th>Value</th></tr>
              <tr><td>Revenue</td><td>$100M</td></tr>
            </table>
            <h2>Risk Factors</h2>
            <p>Macro conditions remain uncertain.</p>
          </body>
        </html>
      `
    const segments = await segmentDocument({
      fileName: "sample.html",
      html,
    })

    expect(segments.map((segment) => segment.kind)).toEqual([
      "heading",
      "narrative",
      "table",
      "heading",
      "narrative",
    ])
    expect(segments[1]?.heading).toBe("Financial Outlook")
    expect(segments[1]?.text).toContain("We expect revenue growth next quarter.")
    expect(segments[1]?.text).toContain("Management remains confident in guidance.")
    expect(segments[2]?.kind).toBe("table")
    expect(segments[2]?.heading).toBe("Financial Outlook")
    expect(segments[4]?.heading).toBe("Risk Factors")

    expect(getXPathSource(segments[0]!.sources).value).toBe("/html[1]/body[1]/h1[1]")
    expectSegmentLineage({
      html,
      sources: segments[1]!.sources,
      xpaths: ["/html[1]/body[1]/p[1]", "/html[1]/body[1]/p[2]"],
      snippets: [
        "<p>We expect revenue growth next quarter.</p>",
        "<p>Management remains confident in guidance.</p>",
      ],
    })
    expectSegmentLineage({
      html,
      sources: segments[2]!.sources,
      xpaths: ["/html[1]/body[1]/table[1]"],
      snippets: [
        `<table>
              <tr><th>Metric</th><th>Value</th></tr>
              <tr><td>Revenue</td><td>$100M</td></tr>
            </table>`,
      ],
    })
    expectSegmentLineage({
      html,
      sources: segments[4]!.sources,
      xpaths: ["/html[1]/body[1]/p[3]"],
      snippets: ["<p>Macro conditions remain uncertain.</p>"],
    })
  })
})
