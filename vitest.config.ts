import { defineConfig } from 'vitest/config'

// The test files share one database, so they run one after the other.
export default defineConfig({ test: { fileParallelism: false } })
