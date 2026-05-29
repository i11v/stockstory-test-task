import { isTag } from "domhandler"
import type { AnyNode, Element, Node as DomNode } from "domhandler"
import * as Context from "effect/Context"
import { Effect, Layer } from "effect"
import { load } from "cheerio"

import type {
  DocumentMetadata,
  DocumentMetadataTag,
  DocumentNode,
  ElementSemanticNode,
  FlattenedRecord,
  FlattenedSectionRecord,
  FlattenedTableRecord,
  SectionNode,
  SemanticDocument,
  SemanticLineage,
  SemanticNode,
  SemanticNodeKind,
  TextNode,
} from "./document-schema.js"
import { SemanticTreeProjectionError } from "./errors.js"

type RuntimeDomLink =
  | { readonly type: "single"; readonly nodes: readonly [AnyNode] }
  | { readonly type: "multiple"; readonly nodes: ReadonlyArray<AnyNode> }

type RuntimeDocumentNode = {
  readonly nodeId: string
  readonly kind: "document"
  readonly metadata: DocumentMetadata
  readonly lineage: SemanticLineage
  readonly children: Array<RuntimeSemanticNode>
  readonly domLink: RuntimeDomLink
}

type RuntimeSectionNode = {
  readonly nodeId: string
  readonly kind: "section"
  readonly lineage: SemanticLineage
  readonly headingNodeIds: ReadonlyArray<string>
  readonly children: Array<RuntimeSemanticNode>
  readonly domLink: RuntimeDomLink
}

type RuntimeElementNode = {
  readonly nodeId: string
  readonly kind: Exclude<SemanticNodeKind, "document" | "section" | "text">
  readonly tagName: string
  readonly lineage: SemanticLineage
  readonly children: Array<RuntimeSemanticNode>
  readonly domLink: RuntimeDomLink
}

type RuntimeTextNode = {
  readonly nodeId: string
  readonly kind: "text"
  readonly lineage: SemanticLineage
  readonly text: string
  readonly domLink: RuntimeDomLink
}

type RuntimeSemanticNode =
  | RuntimeDocumentNode
  | RuntimeSectionNode
  | RuntimeElementNode
  | RuntimeTextNode

type ProjectionState = {
  nextNodeIndex: number
  nextSectionIndex: number
}

type TextSourceNode = {
  readonly type: "text"
  readonly data: string
  readonly parent?: DomNode | null
  readonly sourceCodeLocation?: {
    readonly startOffset: number
    readonly endOffset: number
  }
}

const HEADING_TAG_NAMES = new Set(["h1", "h2", "h3", "h4", "h5", "h6"])
const PARAGRAPH_TAG_NAMES = new Set(["p", "pre"])
const QUOTE_TAG_NAMES = new Set(["blockquote", "q"])
const LIST_TAG_NAMES = new Set(["ul", "ol", "dl"])
const LIST_ITEM_TAG_NAMES = new Set(["li", "dt", "dd"])
const INLINE_TAG_NAMES = new Set([
  "a",
  "abbr",
  "b",
  "cite",
  "code",
  "em",
  "font",
  "i",
  "label",
  "mark",
  "s",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "u",
])
const CONTAINER_TAG_NAMES = new Set([
  "html",
  "body",
  "main",
  "section",
  "article",
  "div",
  "header",
  "footer",
  "nav",
  "aside",
  "figure",
  "figcaption",
  "details",
  "summary",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "colgroup",
  "col",
  "caption",
])
const DENIED_TAG_NAMES = new Set(["script", "style", "head", "title", "meta", "link", "noscript"])
const TRANSPORT_WRAPPER_TAG_NAMES = new Set(["document", "text"])
const GENERIC_TRANSPARENT_WRAPPER_TAG_NAMES = new Set([
  "html",
  "body",
  "main",
  "section",
  "article",
  "div",
  "figure",
  "figcaption",
  "details",
  "summary",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "colgroup",
  "col",
  "caption",
])
const CHROME_WRAPPER_TAG_NAMES = new Set(["header", "footer", "nav", "aside"])
const CONTROL_WRAPPER_TAG_NAMES = new Set(["button"])
const INTERACTIVE_CONTROL_TAG_NAMES = new Set(["button", "input", "select", "option", "textarea"])
const DATA_ENTRY_CONTROL_TAG_NAMES = new Set(["input", "select", "option", "textarea"])
const TRANSPORT_METADATA_TAG_NAMES = new Set(["type", "sequence", "filename", "description"])
const MEANINGFUL_ATTRIBUTE_NAMES = new Set(["alt", "title", "aria-label", "content"])

type WrapperCategory = "transport" | "generic" | "chrome" | "control" | "none"

export class SemanticTreeProjector extends Context.Service<
  SemanticTreeProjector,
  {
    readonly build: (input: {
      readonly fileName: string
      readonly html: string
    }) => Effect.Effect<SemanticDocument, SemanticTreeProjectionError>
  }
>()("@stockstory/SemanticTreeProjector") {}

const normalizeText = (text: string): string => text.replace(/\s+/g, " ").trim()

const uniqueStrings = (values: ReadonlyArray<string>): Array<string> => {
  const seen = new Set<string>()

  return values.filter((value) => {
    if (seen.has(value)) {
      return false
    }

    seen.add(value)
    return true
  })
}

const getTextNode = (node: AnyNode): TextSourceNode | null =>
  (node as { readonly type?: string }).type === "text" ? (node as TextSourceNode) : null

const buildXPath = (node: AnyNode): string => {
  const parent = node.parent

  if (isTag(node)) {
    const siblings = parent?.children.filter(
      (child): child is Element => isTag(child) && child.name === node.name,
    )
    const index = siblings === undefined ? 1 : siblings.findIndex((sibling) => sibling === node) + 1
    const currentSegment = `${node.name.toLowerCase()}[${index}]`

    if (parent === null || parent === undefined || parent.type === "root") {
      return `/${currentSegment}`
    }

    return `${buildXPath(parent)}/${currentSegment}`
  }

  const siblings = parent?.children.filter((child) => getTextNode(child) !== null)
  const index = siblings === undefined ? 1 : siblings.findIndex((sibling) => sibling === (node as AnyNode)) + 1
  const currentSegment = `text()[${index}]`

  if (parent === null || parent === undefined || parent.type === "root") {
    return `/${currentSegment}`
  }

  return `${buildXPath(parent)}/${currentSegment}`
}

const buildNodeId = (state: ProjectionState, kind: SemanticNodeKind): string => {
  state.nextNodeIndex += 1
  return `${kind}-${state.nextNodeIndex}`
}

const buildSectionId = (state: ProjectionState): string => {
  state.nextSectionIndex += 1
  return `section-${state.nextSectionIndex}`
}

const hasMeaningfulAttributes = (element: Element): boolean =>
  Object.entries(element.attribs ?? {}).some(
    ([name, value]) => MEANINGFUL_ATTRIBUTE_NAMES.has(name.toLowerCase()) && normalizeText(value).length > 0,
  )

const classifyWrapperCategory = (tagName: string): WrapperCategory => {
  if (TRANSPORT_WRAPPER_TAG_NAMES.has(tagName)) {
    return "transport"
  }

  if (CHROME_WRAPPER_TAG_NAMES.has(tagName)) {
    return "chrome"
  }

  if (CONTROL_WRAPPER_TAG_NAMES.has(tagName)) {
    return "control"
  }

  if (GENERIC_TRANSPARENT_WRAPPER_TAG_NAMES.has(tagName)) {
    return "generic"
  }

  return "none"
}

const classifyElementKind = (tagName: string): RuntimeElementNode["kind"] => {
  if (HEADING_TAG_NAMES.has(tagName)) {
    return "heading"
  }

  if (PARAGRAPH_TAG_NAMES.has(tagName)) {
    return "paragraph"
  }

  if (QUOTE_TAG_NAMES.has(tagName)) {
    return "quote"
  }

  if (LIST_TAG_NAMES.has(tagName)) {
    return "list"
  }

  if (LIST_ITEM_TAG_NAMES.has(tagName)) {
    return "list-item"
  }

  if (tagName === "table") {
    return "table"
  }

  if (tagName === "hr") {
    return "rule"
  }

  if (CONTAINER_TAG_NAMES.has(tagName)) {
    return "container"
  }

  if (INLINE_TAG_NAMES.has(tagName)) {
    return "inline"
  }

  return "container"
}

const buildLineageFromLocation = (input: {
  readonly startIndex: number
  readonly endIndex: number
  readonly xpaths: ReadonlyArray<string>
}): SemanticLineage => ({
  startIndex: input.startIndex,
  endIndex: input.endIndex,
  xpaths: uniqueStrings(input.xpaths),
})

const buildAggregatedLineage = (children: ReadonlyArray<RuntimeSemanticNode>): SemanticLineage | null => {
  if (children.length === 0) {
    return null
  }

  const sortedChildren = [...children].sort(
    (left, right) => left.lineage.startIndex - right.lineage.startIndex,
  )
  const firstChild = sortedChildren[0]
  const lastChild = sortedChildren[sortedChildren.length - 1]

  if (firstChild === undefined || lastChild === undefined) {
    return null
  }

  return buildLineageFromLocation({
    startIndex: firstChild.lineage.startIndex,
    endIndex: lastChild.lineage.endIndex,
    xpaths: sortedChildren.flatMap((child) => child.lineage.xpaths),
  })
}

const buildElementLineage = (
  element: Element,
  children: ReadonlyArray<RuntimeSemanticNode>,
): SemanticLineage | null => {
  const location = element.sourceCodeLocation

  if (location !== undefined && location !== null) {
    return buildLineageFromLocation({
      startIndex: location.startOffset,
      endIndex: location.endOffset,
      xpaths: [buildXPath(element)],
    })
  }

  return buildAggregatedLineage(children)
}

const aggregateDomLinkNodes = (children: ReadonlyArray<RuntimeSemanticNode>): Array<AnyNode> => {
  const seen = new Set<DomNode>()
  const nodes: Array<AnyNode> = []

  for (const child of children) {
    for (const node of child.domLink.nodes) {
      if (seen.has(node)) {
        continue
      }

      seen.add(node)
      nodes.push(node)
    }
  }

  return nodes
}

const buildDomLink = (nodes: ReadonlyArray<AnyNode>): RuntimeDomLink =>
  nodes.length === 1
    ? { type: "single", nodes: [nodes[0]!] }
    : { type: "multiple", nodes: [...nodes] }

const buildTransparentContainerNode = (input: {
  readonly element: Element
  readonly tagName: string
  readonly children: ReadonlyArray<RuntimeSemanticNode>
  readonly state: ProjectionState
}): RuntimeElementNode | null => {
  if (input.children.length === 0) {
    return null
  }

  const lineage = buildElementLineage(input.element, input.children)

  if (lineage === null) {
    return null
  }

  return {
    nodeId: buildNodeId(input.state, "container"),
    kind: "container",
    tagName: input.tagName,
    lineage,
    children: [...input.children],
    domLink: { type: "single", nodes: [input.element] },
  }
}

const extractMetadata = ($: ReturnType<typeof load>): DocumentMetadata => {
  const titleText = normalizeText($("head > title").first().text())
  const metaTags: Array<DocumentMetadataTag> = []

  for (const element of $("head meta").toArray()) {
    const content = element.attribs.content ?? ""
    const name = element.attribs.name ?? null
    const property = element.attribs.property ?? null
    const httpEquiv = element.attribs["http-equiv"] ?? null

    if (
      normalizeText(content).length === 0 &&
      name === null &&
      property === null &&
      httpEquiv === null
    ) {
      continue
    }

    metaTags.push({
      name,
      property,
      httpEquiv,
      content,
    })
  }

  return {
    title: titleText.length === 0 ? null : titleText,
    metaTags,
  }
}

const projectNode = (
  node: AnyNode,
  state: ProjectionState,
  insideTransportEnvelope = false,
): RuntimeSemanticNode | null => {
  const textNode = getTextNode(node)

  if (textNode !== null) {
    const text = normalizeText(textNode.data)
    const location = textNode.sourceCodeLocation

    if (text.length === 0 || location === undefined || location === null) {
      return null
    }

    return {
      nodeId: buildNodeId(state, "text"),
      kind: "text",
      text,
      lineage: buildLineageFromLocation({
        startIndex: location.startOffset,
        endIndex: location.endOffset,
        xpaths: [buildXPath(textNode as AnyNode)],
      }),
      domLink: { type: "single", nodes: [textNode as AnyNode] },
    }
  }

  if (!isTag(node)) {
    return null
  }

  const tagName = node.name.toLowerCase()

  if (DENIED_TAG_NAMES.has(tagName) || tagName === "br") {
    return null
  }

  const nextInsideTransportEnvelope =
    insideTransportEnvelope || TRANSPORT_WRAPPER_TAG_NAMES.has(tagName)

  if (insideTransportEnvelope && TRANSPORT_METADATA_TAG_NAMES.has(tagName)) {
    const descendantChildren = node.children
      .filter((child) => getTextNode(child) === null)
      .map((child) => projectNode(child, state, nextInsideTransportEnvelope))
      .filter((child): child is RuntimeSemanticNode => child !== null)

    return buildTransparentContainerNode({
      element: node,
      tagName,
      children: descendantChildren,
      state,
    })
  }

  const children = node.children
    .map((child) => projectNode(child, state, nextInsideTransportEnvelope))
    .filter((child): child is RuntimeSemanticNode => child !== null)

  if (TRANSPORT_WRAPPER_TAG_NAMES.has(tagName)) {
    return buildTransparentContainerNode({
      element: node,
      tagName,
      children,
      state,
    })
  }

  const kind = classifyElementKind(tagName)

  if (kind !== "rule" && children.length === 0 && !hasMeaningfulAttributes(node)) {
    return null
  }

  const lineage = buildElementLineage(node, children)

  if (lineage === null) {
    return null
  }

  return {
    nodeId: buildNodeId(state, kind),
    kind,
    tagName,
    lineage,
    children,
    domLink: { type: "single", nodes: [node] },
  }
}

const flattenTransparentContainers = (
  nodes: ReadonlyArray<RuntimeSemanticNode>,
): Array<RuntimeSemanticNode> => {
  const flattened: Array<RuntimeSemanticNode> = []

  for (const node of nodes) {
    if (node.kind === "container" && isControlDominatedContainer(node)) {
      continue
    }

    if (node.kind === "container" && classifyWrapperCategory(node.tagName) === "generic") {
      flattened.push(...flattenTransparentContainers(node.children))
      continue
    }

    if (node.kind === "container") {
      flattened.push({
        ...node,
        children: flattenTransparentContainers(node.children),
      })
      continue
    }

    flattened.push(node)
  }

  return flattened
}

const visitNode = (
  node: RuntimeSemanticNode,
  visit: (candidate: RuntimeSemanticNode) => void,
): void => {
  visit(node)

  if (node.kind === "text") {
    return
  }

  for (const child of node.children) {
    visitNode(child, visit)
  }
}

const someNode = (
  node: RuntimeSemanticNode,
  predicate: (candidate: RuntimeSemanticNode) => boolean,
): boolean => {
  let matched = false

  visitNode(node, (candidate) => {
    if (matched || !predicate(candidate)) {
      return
    }

    matched = true
  })

  return matched
}

const hasDescendantKind = (
  node: RuntimeSemanticNode,
  kind: RuntimeSemanticNode["kind"],
): boolean => someNode(node, (candidate) => candidate !== node && candidate.kind === kind)

const hasDescendantTagName = (node: RuntimeSemanticNode, tagNames: ReadonlySet<string>): boolean =>
  someNode(
    node,
    (candidate) =>
      candidate !== node &&
      candidate.kind !== "text" &&
      "tagName" in candidate &&
      tagNames.has(candidate.tagName),
  )

const countDescendantTagName = (node: RuntimeSemanticNode, tagName: string): number => {
  let count = 0

  visitNode(node, (candidate) => {
    if (
      candidate !== node &&
      candidate.kind !== "text" &&
      "tagName" in candidate &&
      candidate.tagName === tagName
    ) {
      count += 1
    }
  })

  return count
}

const hasNarrativeBlockDescendant = (node: RuntimeSemanticNode): boolean =>
  someNode(
    node,
    (candidate) =>
      candidate !== node &&
      (candidate.kind === "paragraph" || candidate.kind === "quote" || candidate.kind === "list"),
  )

const isControlDominatedContainer = (node: RuntimeElementNode): boolean => {
  if (hasDescendantTagName(node, DATA_ENTRY_CONTROL_TAG_NAMES) && !hasDescendantKind(node, "table")) {
    return true
  }

  if (!hasDescendantTagName(node, INTERACTIVE_CONTROL_TAG_NAMES)) {
    return false
  }

  if (hasDescendantKind(node, "table") || hasNarrativeBlockDescendant(node)) {
    return false
  }

  return !hasDescendantKind(node, "heading")
}

const buildSectionNode = (
  state: ProjectionState,
  children: ReadonlyArray<RuntimeSemanticNode>,
): RuntimeSectionNode => {
  const lineage = buildAggregatedLineage(children)

  if (lineage === null) {
    throw new Error("Cannot build a section without lineage-backed children")
  }

  return {
    nodeId: buildSectionId(state),
    kind: "section",
    headingNodeIds: children.filter((child) => child.kind === "heading").map((child) => child.nodeId),
    lineage,
    children: [...children],
    domLink: buildDomLink(aggregateDomLinkNodes(children)),
  }
}

const isNarrativeSectionChild = (node: RuntimeSemanticNode): boolean => {
  if (
    node.kind === "heading" ||
    node.kind === "paragraph" ||
    node.kind === "quote" ||
    node.kind === "table"
  ) {
    return true
  }

  if (node.kind === "list") {
    return !hasDescendantTagName(node, INTERACTIVE_CONTROL_TAG_NAMES)
  }

  return hasNarrativeBlockDescendant(node)
}

const stripControlAdjacentRuns = (
  children: ReadonlyArray<RuntimeSemanticNode>,
): Array<RuntimeSemanticNode> => {
  const stripped: Array<RuntimeSemanticNode> = []
  let index = 0

  while (index < children.length) {
    const child = children[index]

    if (child !== undefined && isNarrativeSectionChild(child)) {
      stripped.push(child)
      index += 1
      continue
    }

    const run: Array<RuntimeSemanticNode> = []
    let runHasInteractiveControls = false

    while (index < children.length) {
      const runChild = children[index]

      if (runChild === undefined || isNarrativeSectionChild(runChild)) {
        break
      }

      run.push(runChild)
      runHasInteractiveControls ||= hasDescendantTagName(runChild, INTERACTIVE_CONTROL_TAG_NAMES)
      index += 1
    }

    if (!runHasInteractiveControls) {
      stripped.push(...run)
    }
  }

  return stripped
}

const isPageNumberOnlyText = (text: string): boolean =>
  /^(?:page\s+)?-?\s*\d{1,3}\s*-?(?:\s+(?:of|\/|-)\s*\d{1,3})?$/i.test(text)

const hasAncestorTagName = (node: RuntimeSemanticNode, tagNames: ReadonlySet<string>): boolean => {
  for (const domNode of node.domLink.nodes) {
    let current: DomNode | null | undefined = domNode

    while (current !== null && current !== undefined && current.type !== "root") {
      if (isTag(current) && tagNames.has(current.name.toLowerCase())) {
        return true
      }

      current = current.parent
    }
  }

  return false
}

const isTrivialSection = (node: RuntimeSectionNode): boolean => {
  const renderedText = normalizeText(renderText(node))
  const renderedWordCount = renderedText.length === 0 ? 0 : renderedText.split(/\s+/).length

  if (renderedText.length === 0) {
    return true
  }

  if (isPageNumberOnlyText(renderedText)) {
    return true
  }

  if (
    !hasNarrativeBlockDescendant(node) &&
    !hasDescendantKind(node, "table") &&
    countDescendantTagName(node, "a") >= 2 &&
    renderedWordCount <= 12
  ) {
    return true
  }

  if (hasAncestorTagName(node, CHROME_WRAPPER_TAG_NAMES) && !hasNarrativeBlockDescendant(node)) {
    return true
  }

  if (
    hasAncestorTagName(node, CHROME_WRAPPER_TAG_NAMES) &&
    !hasDescendantKind(node, "heading") &&
    countDescendantTagName(node, "a") >= 5
  ) {
    return true
  }

  if (hasDescendantTagName(node, DATA_ENTRY_CONTROL_TAG_NAMES)) {
    return true
  }

  if (hasDescendantTagName(node, INTERACTIVE_CONTROL_TAG_NAMES) && !hasNarrativeBlockDescendant(node)) {
    return true
  }

  return renderedText === "Expand"
}

const synthesizeDocumentChildren = (
  children: ReadonlyArray<RuntimeSemanticNode>,
  state: ProjectionState,
): Array<RuntimeSemanticNode> => {
  const flattenedChildren = flattenTransparentContainers(children)
  const result: Array<RuntimeSemanticNode> = []
  let pendingSectionChildren: Array<RuntimeSemanticNode> = []

  const flushSection = () => {
    const sectionChildren = stripControlAdjacentRuns(pendingSectionChildren)

    if (sectionChildren.length === 0) {
      pendingSectionChildren = []
      return
    }

    const section = buildSectionNode(state, sectionChildren)

    if (!isTrivialSection(section)) {
      result.push(section)
    }

    pendingSectionChildren = []
  }

  for (const child of flattenedChildren) {
    if (child.kind === "rule") {
      flushSection()
      continue
    }

    if (child.kind === "container") {
      const wrapperCategory = classifyWrapperCategory(child.tagName)

      if (wrapperCategory === "control") {
        flushSection()
        continue
      }

      if (wrapperCategory === "chrome") {
        flushSection()
        result.push(...synthesizeDocumentChildren(child.children, state))
        continue
      }
    }

    if (child.kind === "table") {
      flushSection()
      result.push(child)
      continue
    }

    if (child.kind === "heading") {
      flushSection()
    }

    pendingSectionChildren.push(child)
  }

  flushSection()
  return result
}

const toSerializableNode = (node: RuntimeSemanticNode): SemanticNode => {
  if (node.kind === "document") {
    return {
      nodeId: node.nodeId,
      kind: "document",
      metadata: node.metadata,
      lineage: node.lineage,
      children: node.children.map(toSerializableNode),
    } satisfies DocumentNode
  }

  if (node.kind === "section") {
    return {
      nodeId: node.nodeId,
      kind: "section",
      headingNodeIds: node.headingNodeIds,
      lineage: node.lineage,
      children: node.children.map(toSerializableNode),
    } satisfies SectionNode
  }

  if (node.kind === "text") {
    return {
      nodeId: node.nodeId,
      kind: "text",
      lineage: node.lineage,
      text: node.text,
    } satisfies TextNode
  }

  return {
    nodeId: node.nodeId,
    kind: node.kind,
    tagName: node.tagName,
    lineage: node.lineage,
    children: node.children.map(toSerializableNode),
  } satisfies ElementSemanticNode
}

const renderText = (node: RuntimeSemanticNode): string => {
  if (node.kind === "text") {
    return node.text
  }

  const childTexts = node.children.map(renderText).filter((text) => text.length > 0)

  switch (node.kind) {
    case "document":
    case "section":
      return childTexts.join("\n\n")
    case "list":
      return childTexts.join("\n")
    case "table":
      return childTexts.join("\n")
    default:
      return normalizeText(childTexts.join(" "))
  }
}

const buildFlattenedRecords = (
  root: RuntimeDocumentNode,
  html: string,
): ReadonlyArray<FlattenedRecord> => {
  const records: Array<FlattenedRecord> = []

  const visit = (node: RuntimeSemanticNode) => {
    if (node.kind === "section") {
      records.push({
        recordId: node.nodeId,
        kind: "section",
        semanticNodeId: node.nodeId,
        headingNodeIds: node.headingNodeIds,
        childNodeIds: node.children.map((child) => child.nodeId),
        lineage: node.lineage,
        html: html.slice(node.lineage.startIndex, node.lineage.endIndex),
        text: renderText(node),
      } satisfies FlattenedSectionRecord)
    }

    if (node.kind === "table") {
      records.push({
        recordId: node.nodeId,
        kind: "table",
        semanticNodeId: node.nodeId,
        lineage: node.lineage,
        html: html.slice(node.lineage.startIndex, node.lineage.endIndex),
        text: renderText(node),
      } satisfies FlattenedTableRecord)
    }

    if (node.kind === "text") {
      return
    }

    for (const child of node.children) {
      visit(child)
    }
  }

  visit(root)
  return records
}

const getProjectionRoots = ($: ReturnType<typeof load>): ReadonlyArray<AnyNode> => {
  const body = $("body").first().toArray()[0]

  if (body !== undefined) {
    return body.children
  }

  const htmlElement = $("html").first().toArray()[0]

  if (htmlElement !== undefined) {
    return htmlElement.children.filter(
      (child) => !(isTag(child) && child.name.toLowerCase() === "head"),
    )
  }

  return $.root().contents().toArray()
}

export const semanticTreeProjectorLiveLayer = Layer.sync(SemanticTreeProjector, () => {
  const build = Effect.fn("SemanticTreeProjector.build")((input: {
    readonly fileName: string
    readonly html: string
  }) =>
    Effect.try({
      try: () => {
        const $ = load(input.html, { sourceCodeLocationInfo: true })
        const state: ProjectionState = {
          nextNodeIndex: 0,
          nextSectionIndex: 0,
        }
        const projectedChildren = getProjectionRoots($)
          .map((node) => projectNode(node, state))
          .filter((node): node is RuntimeSemanticNode => node !== null)
        const documentLineage =
          buildAggregatedLineage(projectedChildren) ??
          buildLineageFromLocation({ startIndex: 0, endIndex: input.html.length, xpaths: [] })
        const runtimeTree: RuntimeDocumentNode = {
          nodeId: buildNodeId(state, "document"),
          kind: "document",
          metadata: extractMetadata($),
          lineage: documentLineage,
          children: synthesizeDocumentChildren(projectedChildren, state),
          domLink: buildDomLink($.root().contents().toArray()),
        }
        const tree = toSerializableNode(runtimeTree)

        if (tree.kind !== "document") {
          throw new Error("Semantic tree root must be a document node")
        }

        return {
          fileName: input.fileName,
          html: input.html,
          tree,
          flattened: buildFlattenedRecords(runtimeTree, input.html),
        } satisfies SemanticDocument
      },
      catch: (cause) =>
        new SemanticTreeProjectionError({
          fileName: input.fileName,
          message: "Failed to project filing HTML into a semantic tree",
          cause,
        }),
    }),
  )

  return { build }
})
