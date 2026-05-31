import { Schema } from "effect"

export class SemanticTreeProjectionError extends Schema.TaggedErrorClass<SemanticTreeProjectionError>()(
  "SemanticTreeProjectionError",
  {
    fileName: Schema.String,
    message: Schema.String,
    cause: Schema.Defect,
  },
) {}

export class EvidenceReconciliationError extends Schema.TaggedErrorClass<EvidenceReconciliationError>()(
  "EvidenceReconciliationError",
  {
    message: Schema.String,
  },
) {}
