import { copyFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const core = dirname(require.resolve('tesseract.js-core'));
const output = new URL('../public/ocr/', import.meta.url);
await mkdir(output, { recursive: true });

for (const name of [
  'tesseract-core-lstm.wasm.js',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-relaxedsimd-lstm.wasm.js',
]) {
  await copyFile(join(core, name), new URL(name, output));
}
for (const language of ['por', 'eng']) {
  const model = require(`@tesseract.js-data/${language}`);
  const name = `${language}.traineddata`;
  // Android strips .gz suffixes during asset merging. Tesseract detects gzip
  // from the bytes, so the same compressed model can use this name everywhere.
  await copyFile(join(model.langPath, `${name}.gz`), new URL(name, output));
}
