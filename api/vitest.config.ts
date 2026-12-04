import { defineConfig } from 'vitest/config'
// every test file shares one local Postgres database, so run them one at a time
export default defineConfig({ test: { fileParallelism: false, testTimeout: 20000 } })
