import { Schema } from "effect"

export class HtmlCleanupError extends Schema.TaggedErrorClass<HtmlCleanupError>()(
  "HtmlCleanupError",
  {
    message: Schema.String,
    cause: Schema.Defect,
  },
) {}

export class DocumentBlockParseError extends Schema.TaggedErrorClass<DocumentBlockParseError>()(
  "DocumentBlockParseError",
  {
    fileName: Schema.String,
    message: Schema.String,
    cause: Schema.Defect,
  },
) {}

export class DocumentSegmentationError extends Schema.TaggedErrorClass<DocumentSegmentationError>()(
  "DocumentSegmentationError",
  {
    fileName: Schema.String,
    message: Schema.String,
    cause: Schema.Defect,
  },
) {}
