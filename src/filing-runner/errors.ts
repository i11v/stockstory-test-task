import { Schema } from "effect"

export class FilingListError extends Schema.TaggedErrorClass<FilingListError>()(
  "FilingListError",
  {
    directory: Schema.String,
    cause: Schema.Defect,
  },
) {}

export class FilingReadError extends Schema.TaggedErrorClass<FilingReadError>()(
  "FilingReadError",
  {
    directory: Schema.String,
    fileName: Schema.String,
    cause: Schema.Defect,
  },
) {}
