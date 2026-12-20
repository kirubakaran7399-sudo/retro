import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as { version: string };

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
        '@retro/shared/ipcSchemas': path.resolve(__dirname, '../../packages/shared/src/ipcSchemas.ts'),
        '@retro/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['@retro/shared'] })],
    resolve: {
      alias: {
        '@retro/shared/ipcSchemas': path.resolve(__dirname, '../../packages/shared/src/ipcSchemas.ts'),
        '@retro/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
  renderer: {
    plugins: [react()],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    resolve: {
      alias: {
        '@retro/shared/ipcSchemas': path.resolve(__dirname, '../../packages/shared/src/ipcSchemas.ts'),
        '@retro/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
    },
  },
});
