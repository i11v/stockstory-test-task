import { Schema } from "effect"

import { LlmUsageEvent } from "../llm-usage.js"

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

export class EvidenceExtractorInvocationError extends Schema.TaggedErrorClass<EvidenceExtractorInvocationError>()(
  "EvidenceExtractorInvocationError",
  {
    packetId: Schema.String,
    message: Schema.String,
    cause: Schema.Defect,
    usageEvents: Schema.Array(LlmUsageEvent),
  },
) {}

export class EvidenceExtractorValidationError extends Schema.TaggedErrorClass<EvidenceExtractorValidationError>()(
  "EvidenceExtractorValidationError",
  {
    packetId: Schema.String,
    message: Schema.String,
    rawResponse: Schema.String,
    cause: Schema.Defect,
    usageEvents: Schema.Array(LlmUsageEvent),
  },
) {}

export class EvidenceExtractorContractError extends Schema.TaggedErrorClass<EvidenceExtractorContractError>()(
  "EvidenceExtractorContractError",
  {
    packetId: Schema.String,
    message: Schema.String,
    rawResponse: Schema.String,
    usageEvents: Schema.Array(LlmUsageEvent),
  },
) {}
