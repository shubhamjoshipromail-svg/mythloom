// Bundles everything into one self-contained dist/index.html (the form a Claude artifact needs).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = dirname(fileURLToPath(import.meta.url));

export async function buildPage({ minify = true } = {}) {
  const r = await build({ entryPoints: [join(ROOT, 'src/main.js')], bundle: true, format: 'iife', minify, write: false, target: 'es2022', legalComments: 'none' });
  const js = r.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
  const css = readFileSync(join(ROOT, 'src/style.css'), 'utf8');
  const html = readFileSync(join(ROOT, 'src/index.html'), 'utf8').replace('/*CSS*/', () => css).replace('/*JS*/', () => js);
  mkdirSync(join(ROOT, 'dist'), { recursive: true });
  writeFileSync(join(ROOT, 'dist/index.html'), html);
  return html;
}
if (fileURLToPath(import.meta.url) === process.argv[1]) { const html = await buildPage(); console.log(`dist/index.html ${(html.length / 1024).toFixed(0)} KB`); }
