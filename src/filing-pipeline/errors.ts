import { Schema } from "effect"

export class HtmlCleanupError extends Schema.TaggedErrorClass<HtmlCleanupError>()(
  "HtmlCleanupError",
  {
    message: Schema.String,
    cause: Schema.Defect,
  },
) {}
