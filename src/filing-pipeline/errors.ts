import { Schema } from "effect"

export class SemanticTreeProjectionError extends Schema.TaggedErrorClass<SemanticTreeProjectionError>()(
  "SemanticTreeProjectionError",
  {
    fileName: Schema.String,
    message: Schema.String,
    cause: Schema.Defect,
  },
) {}
