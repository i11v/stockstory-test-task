import { createInMemoryStorage } from "evalite/in-memory-storage"
import { runEvalite } from "evalite/runner"

await runEvalite({
  cwd: process.cwd(),
  mode: "run-once-and-exit",
  path: "evals/extractor.eval.ts",
  storage: createInMemoryStorage(),
})
