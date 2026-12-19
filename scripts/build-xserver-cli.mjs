/**
 * Builds the standalone CommonJS bundle `dist/xserver-cli/xserver-cli-runner.cjs`
 * for one-shot Node.js v20 CLI execution on Xserver Standard (sv10332.xserver.jp).
 *
 * Uses existing `esbuild` from node_modules — zero new dependencies added.
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const esbuild = require('esbuild');

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, 'dist', 'xserver-cli');
const OUT_FILE = path.join(OUT_DIR, 'xserver-cli-runner.cjs');

fs.mkdirSync(OUT_DIR, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(ROOT, 'scripts', 'xserver-cli-runner.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: OUT_FILE,
  tsconfig: path.join(ROOT, 'tsconfig.json'),
  external: ['@prisma/client', '.prisma/client'],
  sourcemap: false,
  minify: false,
  logLevel: 'info',
});

const stat = fs.statSync(OUT_FILE);
console.log(`[build-xserver-cli] Built ${OUT_FILE} (${(stat.size / 1024).toFixed(1)} KB)`);
