import { Schema } from "effect"

export const PipelineInput = Schema.Struct({
  fileName: Schema.String,
  html: Schema.String,
})

export type PipelineInput = typeof PipelineInput.Type

export const PipelineSuccess = Schema.Struct({
  type: Schema.Literal("success"),
  fileName: Schema.String,
  originalLength: Schema.Number,
  cleanedLength: Schema.Number,
  cleanedHtml: Schema.String,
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
  readonly originalLength: number
  readonly cleanedLength: number
  readonly cleanedHtml: string
}): PipelineSuccess => ({
  type: "success",
  fileName: input.fileName,
  originalLength: input.originalLength,
  cleanedLength: input.cleanedLength,
  cleanedHtml: input.cleanedHtml,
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
