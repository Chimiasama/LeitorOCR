import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const version = 'b12992';
const filename = `llama-${version}-bin-win-vulkan-x64.zip`;
const expected = '3ecc777fd8c24dc846a7d6deafd16f8aac6b45fa87e2cdc4be46c27d08586ab2';
const cache = resolve(process.env.LEITOROCR_VISION_ENGINE_CACHE ?? '.vision-engine-cache');
const archive = join(cache, 'llama-win.zip');
const destination = resolve('desktop/.vision-engine');

async function sha256(file) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

if (await sha256(archive).catch(() => '') !== expected) {
  await mkdir(cache, { recursive: true });
  const temporary = archive + '.part';
  try {
    const response = await fetch(`https://github.com/ggml-org/llama.cpp/releases/download/${version}/${filename}`, {
      signal: AbortSignal.timeout(300_000),
    });
    if (!response.ok || !response.body) throw new Error(`Não foi possível baixar llama.cpp (HTTP ${response.status}).`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary));
    if (await sha256(temporary) !== expected) throw new Error('O arquivo do motor visual está corrompido.');
    await rename(temporary, archive);
  } finally {
    await rm(temporary, { force: true });
  }
}

const staging = await mkdtemp(join(tmpdir(), 'leitorocr-engine-'));
try {
  const [program, args] = process.platform === 'win32'
    ? ['tar.exe', ['-xf', archive, '-C', staging]]
    : ['unzip', ['-q', archive, '-d', staging]];
  const result = spawnSync(program, args, { stdio: 'inherit' });
  if (result.status !== 0) throw result.error ?? new Error('Falha ao extrair o motor visual.');
  await rm(destination, { recursive: true, force: true });
  await cp(staging, destination, {
    recursive: true,
    filter: (file) => file === staging || /(?:\/|\\)(?:llama-(?:mtmd-)?cli\.exe|(?:ggml[^/\\]*|llama|llama-(?:cli|server)-impl|llama-common|mtmd|libomp)\.dll|LICENSE[^/\\]*|NOTICE[^/\\]*)$/iu.test(file),
  });
  await copyFile('desktop/llama-cpp-license.txt', join(destination, 'LICENSE-llama.cpp.txt'));
} finally {
  await rm(staging, { recursive: true, force: true });
}
