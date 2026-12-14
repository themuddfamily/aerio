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
    // Suites run in parallel; a longer ceiling avoids load-only timeouts, both in
    // tests and in hooks (electron/main.test.ts imports the whole main process in beforeAll).
    testTimeout: 20000,
    hookTimeout: 20000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
      include: ['src/**/*.{ts,tsx}', 'shared/**/*.ts', 'electron/**/*.ts'],
      exclude: [
        '**/*.test.ts',
        '**/*.d.ts',
        // Fixture servers and helpers that live beside the code but are imported only by tests.
        'electron/chat/test-homeserver.ts',
        'electron/exchange/ews-fixture-server.ts',
        'electron/mail/attachments/attachment-test-fixtures.ts',
        'electron/mail/cloud/cloud-storage-fixtures.ts',
        'electron/mail/import/mail-import.fixtures.ts',
        'electron/mail/offline/offline-test-fixtures.ts',
        'electron/mail/pop3/pop3-test-server.ts',
        'electron/mail/smime/smime-openssl.fixtures.ts',
        'electron/mail/smime/smime-test-fixtures.ts',
        'electron/mcp/test-fixtures.ts',
        'electron/productivity/dav/dav-fixture-server.ts',
        'electron/productivity/dav/dav-test-harness.ts'
      ],
      // Enforced in CI (.github/workflows/ci.yml). These are a floor just under what the
      // code meets today, not the target: raise them toward 90 as coverage improves, never lower.
      thresholds: {
        statements: 87,
        branches: 79,
        functions: 85,
        lines: 90
      },
      clean: true
    }
  }
})
