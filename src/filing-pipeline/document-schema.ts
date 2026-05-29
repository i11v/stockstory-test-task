import { Schema } from "effect"

const NonNegativeNumber = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))

export const SemanticLineage = Schema.Struct({
  startIndex: NonNegativeNumber,
  endIndex: NonNegativeNumber,
  xpaths: Schema.Array(Schema.String),
})

export type SemanticLineage = typeof SemanticLineage.Type

export const DocumentMetadataTag = Schema.Struct({
  name: Schema.NullOr(Schema.String),
  property: Schema.NullOr(Schema.String),
  httpEquiv: Schema.NullOr(Schema.String),
  content: Schema.String,
})

export type DocumentMetadataTag = typeof DocumentMetadataTag.Type

export const DocumentMetadata = Schema.Struct({
  title: Schema.NullOr(Schema.String),
  metaTags: Schema.Array(DocumentMetadataTag),
})

export type DocumentMetadata = typeof DocumentMetadata.Type

export const SemanticNodeKind = Schema.Literals([
  "document",
  "section",
  "heading",
  "paragraph",
  "quote",
  "list",
  "list-item",
  "table",
  "container",
  "inline",
  "rule",
  "text",
])

export type SemanticNodeKind = typeof SemanticNodeKind.Type

export interface SemanticNodeBase {
  readonly nodeId: string
  readonly kind: SemanticNodeKind
  readonly lineage: SemanticLineage
}

export interface DocumentNode extends SemanticNodeBase {
  readonly kind: "document"
  readonly metadata: DocumentMetadata
  readonly children: ReadonlyArray<SemanticNode>
}

export interface SectionNode extends SemanticNodeBase {
  readonly kind: "section"
  readonly headingNodeIds: ReadonlyArray<string>
  readonly children: ReadonlyArray<SemanticNode>
}

export interface ElementSemanticNode extends SemanticNodeBase {
  readonly kind:
    | "heading"
    | "paragraph"
    | "quote"
    | "list"
    | "list-item"
    | "table"
    | "container"
    | "inline"
    | "rule"
  readonly tagName: string
  readonly children: ReadonlyArray<SemanticNode>
}

export interface TextNode extends SemanticNodeBase {
  readonly kind: "text"
  readonly text: string
}

export type SemanticNode = DocumentNode | SectionNode | ElementSemanticNode | TextNode

export type FlattenedRecordKind = "section" | "table"

export interface FlattenedRecordBase {
  readonly recordId: string
  readonly kind: FlattenedRecordKind
  readonly semanticNodeId: string
  readonly lineage: SemanticLineage
  readonly html: string
  readonly text: string
}

export interface FlattenedSectionRecord extends FlattenedRecordBase {
  readonly kind: "section"
  readonly headingNodeIds: ReadonlyArray<string>
  readonly childNodeIds: ReadonlyArray<string>
}

export interface FlattenedTableRecord extends FlattenedRecordBase {
  readonly kind: "table"
}

export type FlattenedRecord = FlattenedSectionRecord | FlattenedTableRecord

export interface SemanticDocument {
  readonly fileName: string
  readonly html: string
  readonly tree: DocumentNode
  readonly flattened: ReadonlyArray<FlattenedRecord>
}

export const DocumentMetrics = Schema.Struct({
  semanticNodeCount: NonNegativeNumber,
  sectionCount: NonNegativeNumber,
  tableCount: NonNegativeNumber,
  flattenedRecordCount: NonNegativeNumber,
})

export type DocumentMetrics = typeof DocumentMetrics.Type
