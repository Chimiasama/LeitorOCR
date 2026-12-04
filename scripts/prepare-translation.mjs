import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

const modelUrl = 'https://huggingface.co/Xenova/opus-mt-en-ROMANCE/resolve/9d2ba69ac80c8e8453c3d9a1e2323a0e7b8ca3cd';
const files = {
  'config.json': 'dc4f6f9ffbbf1196ff9e8329e5666fe190aef1b1c6806649d86b962b9bde292c',
  'generation_config.json': 'b743baabb7da4c1a2f19fe558bd6b4c0c7c3b0762fcb5ca7a48fe5a2c2219803',
  'tokenizer.json': '31cabbd7e3857f21bcde266b0e84585ef3282133acce42d3765e8f31cb5f4040',
  'tokenizer_config.json': '666d091bdf094d476aac60b645efd7d18cac468510f5c71b327b7ae937126e05',
  'onnx/decoder_model_merged_quantized.onnx': 'b5f6d442da7fa69f9d500df90373d2fdca4f799c43696b41888353b5c3c8eb13',
  'onnx/encoder_model_quantized.onnx': 'b4ddfd9338ba3d7c6b9c2d1410ed94fb7e06741226918cef6148031101bbd019',
};
const root = 'dist/translation';
const cache = process.env.LEITOROCR_TRANSLATION_CACHE ?? '.translation-cache';

async function hash(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

await Promise.all(Object.entries(files).map(async ([name, expected]) => {
  const source = join(cache, 'opus', name);
  const target = join(root, 'opus', name);
  await mkdir(dirname(target), { recursive: true });
  if (await hash(source).catch(() => '') !== expected) {
    await mkdir(dirname(source), { recursive: true });
    const temporary = source + '.download';
    try {
      const response = await fetch(`${modelUrl}/${name}?download=true`, { signal: AbortSignal.timeout(600_000) });
      if (!response.ok || !response.body) throw new Error(`Falha ao baixar ${name} (HTTP ${response.status}).`);
      await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
      if (await hash(temporary) !== expected) throw new Error(`Arquivo do tradutor inválido: ${name}.`);
      await rename(temporary, source);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  await copyFile(source, target);
}));

await mkdir(join(root, 'runtime'), { recursive: true });
for (const extension of ['mjs', 'wasm']) {
  const file = `ort-wasm-simd-threaded.jsep.${extension}`;
  await copyFile(join('node_modules/@huggingface/transformers/dist', file), join(root, 'runtime', file));
}
await copyFile('node_modules/@huggingface/transformers/LICENSE', join(root, 'LICENSE-Apache-2.0.txt'));
await writeFile(join(root, 'NOTICE.txt'), [
  'Helsinki-NLP OPUS-MT (opus-mt-en-ROMANCE), Apache-2.0.',
  'https://huggingface.co/Helsinki-NLP/opus-mt-en-ROMANCE',
  'Quantized ONNX conversion by Xenova.',
  modelUrl.replace('/resolve/', '/tree/'),
  'Transformers.js (Apache-2.0); ONNX Runtime (MIT).',
].join('\n') + '\n');
await copyFile('desktop/onnx-runtime-license.txt', join(root, 'LICENSE-ONNX-Runtime.txt'));
