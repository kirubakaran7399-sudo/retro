import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string };

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: {
      '@retro/shared/ipcSchemas': path.resolve(__dirname, '../../packages/shared/src/ipcSchemas.ts'),
      '@retro/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    testTimeout: 15000,
    exclude: ['**/node_modules/**', '**/dist/**', '**/out/**', 'e2e/**'],
  },
});
