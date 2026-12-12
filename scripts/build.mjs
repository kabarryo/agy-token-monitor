import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle MCP server into a standalone CJS file (zero runtime node_modules needed)
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'server.mjs')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: path.join(distDir, 'server.cjs'),
  minify: false,
  logLevel: 'info',
});

// 2. Bundle frontend UI JS (including @modelcontextprotocol/ext-apps)
const uiBundle = await esbuild.build({
  entryPoints: [path.join(root, 'src', 'ui', 'app.js')],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  write: false,
  minify: true,
  logLevel: 'info',
});

const jsCode = uiBundle.outputFiles[0].text;
const cssCode = fs.readFileSync(path.join(root, 'src', 'ui', 'styles.css'), 'utf-8');
const templateHtml = fs.readFileSync(path.join(root, 'src', 'ui', 'template.html'), 'utf-8');

const finalHtml = templateHtml
  .replace('/*__INLINE_CSS__*/', () => cssCode)
  .replace('/*__INLINE_JS__*/', () => jsCode);

fs.writeFileSync(path.join(distDir, 'app.html'), finalHtml, 'utf-8');
console.log(`Built dist/server.cjs and dist/app.html (${(Buffer.byteLength(finalHtml) / 1024).toFixed(1)} KiB)`);
