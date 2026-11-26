import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const uiDir = path.join(rootDir, 'ui');
const serverDir = path.join(rootDir, 'server');
const distDir = path.join(rootDir, 'dist');

await fs.mkdir(distDir, { recursive: true });

// 1. Build self-contained single-file MCP App UI HTML
const uiBuilt = await esbuild.build({
  entryPoints: [path.join(uiDir, 'app.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  write: false,
});

const jsBundle = uiBuilt.outputFiles[0].text;
const cssText = await fs.readFile(path.join(uiDir, 'styles.css'), 'utf8');
const template = await fs.readFile(path.join(uiDir, 'template.html'), 'utf8');

const safeJs = jsBundle.replace(/<\/script/gi, '<\\/script');
const html = template
  .replace('/*__INLINE_CSS__*/', () => cssText)
  .replace('/*__INLINE_JS__*/', () => safeJs);

const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
if (!scriptMatch) {
  throw new Error('Failed to locate inline <script> block in built HTML');
}
new vm.Script(scriptMatch[1], { filename: 'dist/app.html#inline-script' });

const htmlOutPath = path.join(distDir, 'app.html');
await fs.writeFile(htmlOutPath, html, 'utf8');
const htmlKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`Built & verified ${htmlOutPath} (${htmlKb} KiB)`);

// 2. Build self-contained cross-platform Node.js ESM MCP server (zero runtime node_modules needed)
const serverOutPath = path.join(distDir, 'server.mjs');
await esbuild.build({
  entryPoints: [path.join(serverDir, 'index.mjs')],
  outfile: serverOutPath,
  bundle: true,
  minify: false,
  platform: 'node',
  format: 'esm',
  target: ['node18'],
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

const serverStat = await fs.stat(serverOutPath);
console.log(`Built ${serverOutPath} (${(serverStat.size / 1024).toFixed(1)} KiB)`);
