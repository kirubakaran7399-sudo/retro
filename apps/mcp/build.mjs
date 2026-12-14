import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(here, 'dist');
fs.mkdirSync(distDir, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(here, 'src', 'index.ts')],
  outfile: path.join(distDir, 'index.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['better-sqlite3', 'pdfkit'],
  banner: {
    js: `try { const _p = require('path'); module.paths.push(_p.resolve(__dirname, '../../pos/node_modules')); } catch {}`,
  },
  alias: {
    '@retro/shared': path.resolve(here, '../../packages/shared/src/index.ts'),
  },
});

const schemaSrc = path.resolve(here, '../pos/src/main/db/schema.sql');
fs.copyFileSync(schemaSrc, path.join(distDir, 'schema.sql'));
console.error(`[MCP] Built dist/index.cjs and copied schema.sql`);
