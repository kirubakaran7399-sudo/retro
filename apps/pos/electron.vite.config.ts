import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

function copySchemaSqlPlugin() {
  return {
    name: 'copy-schema-sql',
    writeBundle() {
      const src = path.resolve(__dirname, 'src/main/db/schema.sql');
      const destDir = path.resolve(__dirname, 'out/main');
      fs.mkdirSync(destDir, { recursive: true });
      fs.copyFileSync(src, path.join(destDir, 'schema.sql'));
      const iconSrc = path.resolve(__dirname, 'src/main/retro-icon.png');
      if (fs.existsSync(iconSrc)) {
        fs.copyFileSync(iconSrc, path.join(destDir, 'retro-icon.png'));
      }
    },
  };
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin({ exclude: ['@retro/shared'] }), copySchemaSqlPlugin()],
    resolve: {
      alias: {
        '@retro/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@retro/shared'] })],
    resolve: {
      alias: {
        '@retro/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
  renderer: {
    plugins: [react()],
    resolve: {
      alias: {
        '@retro/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
});
