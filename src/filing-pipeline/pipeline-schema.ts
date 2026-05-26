import { Schema } from "effect"

import { DocumentMetrics } from "./document-schema.js"
import { ExtractedFact, UsageMetrics } from "./fact-schema.js"

export const PipelineInput = Schema.Struct({
  fileName: Schema.String,
  html: Schema.String,
})

export type PipelineInput = typeof PipelineInput.Type

export const PipelineSuccess = Schema.Struct({
  type: Schema.Literal("success"),
  fileName: Schema.String,
  cleanedHtml: Schema.String,
  documentMetrics: DocumentMetrics,
  facts: Schema.Array(ExtractedFact),
  usage: UsageMetrics,
})

export type PipelineSuccess = typeof PipelineSuccess.Type

export const PipelineError = Schema.Struct({
  type: Schema.Literal("error"),
  fileName: Schema.String,
  message: Schema.String,
})

export type PipelineError = typeof PipelineError.Type

export const PipelineResult = Schema.Union([PipelineSuccess, PipelineError])

export type PipelineResult = typeof PipelineResult.Type

export const makePipelineSuccess = (input: {
  readonly fileName: string
  readonly cleanedHtml: string
  readonly documentMetrics: typeof DocumentMetrics.Type
  readonly facts: ReadonlyArray<typeof ExtractedFact.Type>
  readonly usage: typeof UsageMetrics.Type
}): PipelineSuccess => ({
  type: "success",
  fileName: input.fileName,
  cleanedHtml: input.cleanedHtml,
  documentMetrics: input.documentMetrics,
  facts: [...input.facts],
  usage: input.usage,
})

export const makePipelineError = (input: {
  readonly fileName: string
  readonly message: string
}): PipelineError => ({
  type: "error",
  fileName: input.fileName,
  message: input.message,
})

export const formatUnknownError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}
