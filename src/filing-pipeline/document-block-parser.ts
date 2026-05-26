import type { AnyNode, Element } from "domhandler"
import * as Context from "effect/Context"
import { Effect, Layer } from "effect"
import { load } from "cheerio"

import type { SourceReference } from "./fact-schema.js"
import type { DocumentBlock, DocumentBlockKind, FilingDocument } from "./document-schema.js"
import { DocumentBlockParseError } from "./errors.js"

type TextNode = {
  readonly type: "text"
  readonly data: string
  readonly sourceCodeLocation?: {
    readonly startOffset: number
    readonly endOffset: number
  }
}

type BlockAccumulator = {
  textParts: Array<string>
  sources: Array<SourceReference>
}

type BlockCollectionState = {
  blocks: Array<DocumentBlock>
  nextBlockIndex: number
}

const HEADING_TAG_NAMES = new Set(["h1", "h2", "h3", "h4", "h5", "h6"])
const ATOMIC_BLOCK_TAG_NAMES = new Set(["p", "blockquote", "pre", "table"])
const SPLIT_CONTAINER_TAG_NAMES = new Set(["div", "section", "article", "li", "ul", "ol"])
const NESTED_BLOCK_SELECTOR = [
  ...HEADING_TAG_NAMES,
  ...ATOMIC_BLOCK_TAG_NAMES,
  ...SPLIT_CONTAINER_TAG_NAMES,
].join(", ")

export class DocumentBlockParser extends Context.Service<
  DocumentBlockParser,
  {
    readonly build: (input: {
      readonly fileName: string
      readonly html: string
    }) => Effect.Effect<FilingDocument, DocumentBlockParseError>
  }
>()("@stockstory/DocumentBlockParser") {}

const normalizeText = (text: string): string => text.replace(/\s+/g, " ").trim()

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

const getTextNode = (node: AnyNode): TextNode | null =>
  (node as { readonly type?: string }).type === "text" ? (node as TextNode) : null

const isElement = (node: AnyNode): node is Element => node.type === "tag"

const buildXPath = (element: Element): string => {
  const segments: Array<string> = []
  let current: Element | null = element

  while (current !== null) {
    const currentElement: Element = current
    const tagName = currentElement.name.toLowerCase()
    const siblings = currentElement.parent?.children.filter(
      (child: AnyNode): child is Element =>
        child.type === "tag" && child.name === currentElement.name,
    )
    const index = siblings
      ? siblings.findIndex((sibling: Element) => sibling === currentElement) + 1
      : 1

    segments.unshift(`${tagName}[${index}]`)
    current = currentElement.parent?.type === "tag" ? currentElement.parent : null
  }

  return `/${segments.join("/")}`
}

const getStartOffset = (sources: ReadonlyArray<SourceReference>): number | null => {
  const offsetSource = sources.find(
    (source): source is Extract<SourceReference, { readonly type: "offset-range" }> =>
      source.type === "offset-range",
  )

  return offsetSource?.startOffset ?? null
}

const isAtomicBlockElement = (element: Element): boolean => {
  const tagName = element.name.toLowerCase()

  return HEADING_TAG_NAMES.has(tagName) || ATOMIC_BLOCK_TAG_NAMES.has(tagName)
}

const isSplitContainerElement = (element: Element): boolean =>
  SPLIT_CONTAINER_TAG_NAMES.has(element.name.toLowerCase())

const getElementBlockKind = (element: Element): DocumentBlockKind => {
  const tagName = element.name.toLowerCase()

  if (HEADING_TAG_NAMES.has(tagName)) {
    return "heading"
  }

  if (tagName === "li") {
    return "list-item"
  }

  if (tagName === "table") {
    return "table"
  }

  return "paragraph"
}

const buildOffsetRangeSource = (location: {
  readonly startOffset: number
  readonly endOffset: number
}): SourceReference => ({
  type: "offset-range",
  startOffset: location.startOffset,
  endOffset: location.endOffset,
})

const buildTextNodeSources = (node: TextNode): Array<SourceReference> =>
  node.sourceCodeLocation === undefined ? [] : [buildOffsetRangeSource(node.sourceCodeLocation)]

const pushBlock = (input: {
  readonly state: BlockCollectionState
  readonly kind: DocumentBlockKind
  readonly text: string
  readonly sources: ReadonlyArray<SourceReference>
}) => {
  const normalizedText = normalizeText(input.text)

  if (normalizedText.length === 0) {
    return
  }

  input.state.blocks.push({
    blockId: `block-${input.state.nextBlockIndex}`,
    kind: input.kind,
    text: normalizedText,
    sources: dedupeSources(input.sources),
  })
  input.state.nextBlockIndex += 1
}

const flushAccumulator = (input: {
  readonly state: BlockCollectionState
  readonly accumulator: BlockAccumulator
  readonly kind: DocumentBlockKind
}) => {
  pushBlock({
    state: input.state,
    kind: input.kind,
    text: input.accumulator.textParts.join(""),
    sources: input.accumulator.sources,
  })
  input.accumulator.textParts = []
  input.accumulator.sources = []
}

const appendInlineNode = (input: {
  readonly node: AnyNode
  readonly accumulator: BlockAccumulator
}) => {
  const textNode = getTextNode(input.node)

  if (textNode !== null) {
    input.accumulator.textParts.push(textNode.data)
    input.accumulator.sources.push(...buildTextNodeSources(textNode))
    return
  }

  if (!isElement(input.node)) {
    return
  }

  for (const child of input.node.children) {
    appendInlineNode({
      node: child,
      accumulator: input.accumulator,
    })
  }
}

const hasNestedBlockCandidate = ($: ReturnType<typeof load>, element: Element): boolean =>
  $(element).find(NESTED_BLOCK_SELECTOR).length > 0

const walkNodes = (input: {
  readonly $: ReturnType<typeof load>
  readonly nodes: ReadonlyArray<AnyNode>
  readonly state: BlockCollectionState
  readonly textKind: DocumentBlockKind
}) => {
  const accumulator: BlockAccumulator = {
    textParts: [],
    sources: [],
  }

  for (const node of input.nodes) {
    const textNode = getTextNode(node)

    if (textNode !== null) {
      accumulator.textParts.push(textNode.data)
      accumulator.sources.push(...buildTextNodeSources(textNode))
      continue
    }

    if (!isElement(node)) {
      continue
    }

    // Keep table content as one chunk to avoid duplicating cell text as narrative blocks.
    if (node.name.toLowerCase() !== "table" && input.$(node).closest("table").length > 0) {
      continue
    }

    if (isAtomicBlockElement(node)) {
      flushAccumulator({
        state: input.state,
        accumulator,
        kind: input.textKind,
      })
      pushBlock({
        state: input.state,
        kind: getElementBlockKind(node),
        text: input.$(node).text(),
        sources: buildSources(node),
      })
      continue
    }

    if (isSplitContainerElement(node)) {
      if (!hasNestedBlockCandidate(input.$, node)) {
        flushAccumulator({
          state: input.state,
          accumulator,
          kind: input.textKind,
        })
        pushBlock({
          state: input.state,
          kind: getElementBlockKind(node),
          text: input.$(node).text(),
          sources: buildSources(node),
        })
        continue
      }

      flushAccumulator({
        state: input.state,
        accumulator,
        kind: input.textKind,
      })
      walkNodes({
        $: input.$,
        nodes: node.children,
        state: input.state,
        textKind: node.name.toLowerCase() === "li" ? "list-item" : "paragraph",
      })
      continue
    }

    appendInlineNode({
      node,
      accumulator,
    })
  }

  flushAccumulator({
    state: input.state,
    accumulator,
    kind: input.textKind,
  })
}

const buildSources = (element: Element): Array<SourceReference> => {
  const sources: Array<SourceReference> = [
    {
      type: "xpath",
      value: buildXPath(element),
    },
  ]

  const location = element.sourceCodeLocation

  if (location !== undefined && location !== null) {
    sources.push({
      type: "offset-range",
      startOffset: location.startOffset,
      endOffset: location.endOffset,
    })
  }

  return sources
}

export const documentBlockParserLiveLayer = Layer.sync(DocumentBlockParser, () => {
  const build = Effect.fn("DocumentBlockParser.build")((input: {
    readonly fileName: string
    readonly html: string
  }) =>
    Effect.try({
      try: () => {
        const $ = load(input.html, { sourceCodeLocationInfo: true })
        const state: BlockCollectionState = {
          blocks: [],
          nextBlockIndex: 0,
        }
        const body = $("body").first().toArray()[0]

        walkNodes({
          $,
          nodes: body?.children ?? $.root().contents().toArray(),
          state,
          textKind: "paragraph",
        })

        state.blocks.sort((left, right) => {
          const leftOffset = getStartOffset(left.sources)
          const rightOffset = getStartOffset(right.sources)

          if (leftOffset !== null && rightOffset !== null) {
            return leftOffset - rightOffset
          }

          return left.blockId.localeCompare(right.blockId)
        })

        return {
          fileName: input.fileName,
          html: input.html,
          blocks: state.blocks,
        }
      },
      catch: (cause) =>
        new DocumentBlockParseError({
          fileName: input.fileName,
          message: "Failed to parse filing document blocks",
          cause,
        }),
    }),
  )

  return { build }
})
