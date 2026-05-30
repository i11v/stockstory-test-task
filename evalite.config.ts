import { defineConfig } from "evalite/config"

export default defineConfig({
  maxConcurrency: 1,
  scoreThreshold: 75,
  testTimeout: 120000,
})
