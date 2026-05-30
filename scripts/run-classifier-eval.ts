import { runEvalite } from "evalite/runner"
import { createInMemoryStorage } from "evalite/in-memory-storage"

await runEvalite({
  cwd: process.cwd(),
  mode: "run-once-and-exit",
  path: "evals/classifier.eval.ts",
  storage: createInMemoryStorage(),
})
