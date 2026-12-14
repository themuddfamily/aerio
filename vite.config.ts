import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { alias } from './config/aliases.ts'

export default defineConfig({
  root: '.',
  base: './',
  plugins: [react()],
  build: {
    target: 'chrome150',
    outDir: 'dist',
    rolldownOptions: {
      input: 'index.html'
    }
  },
  resolve: { alias },
  test: {
    setupFiles: ['./config/vitest.setup.ts'],
    // Vitest 5 clears mock history before every test by default; suites here
    // assert on calls recorded at import time and in beforeAll hooks.
    clearMocks: false,
    exclude: ['**/node_modules/**', '**/dist/**', '.claude/**', 'mobile/**'],
    // Component suites run in parallel; a longer ceiling avoids load-only timeouts.
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}', 'shared/**/*.ts', 'electron/**/*.ts'],
      exclude: ['**/*.test.ts', '**/*.d.ts'],
      thresholds: {
        statements: 90,
        branches: 90,
        functions: 90,
        lines: 90
      },
      clean: true
    }
  }
})
