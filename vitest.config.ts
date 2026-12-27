import { resolve } from 'path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@typos': resolve(__dirname, 'src') } },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'premiere/**/*.test.ts'],
    setupFiles: ['src/renderer/src/__tests__/setup.ts']
  }
})
