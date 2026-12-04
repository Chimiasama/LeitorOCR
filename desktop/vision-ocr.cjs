const { spawn } = require('node:child_process');
const { mkdtemp, open, readFile, readdir, rename, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

const INPUT_PROMPT = 'Transcribe all visible text verbatim. Return a JSON array of text blocks in reading order. Each item has "bbox_2d" with four integers [left, top, right, bottom] normalized to 0 to 1000 and "text" with the actual transcription. Do not describe artwork or guess text. Return [] if there are no visible characters.';
const MAX_OUTPUT = 1024 * 1024;
const MAX_IMAGE = 24 * 1024 * 1024;

function createVisionOcr({ executable, settingsFile }) {
  let active;
  let busy = false;

  async function settings() {
    try {
      return JSON.parse(await readFile(settingsFile, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return { folder: '', cpu: false };
      throw error;
    }
  }

  async function findModels(folder) {
    const files = (await readdir(folder, { withFileTypes: true }))
      .filter((file) => file.isFile() && /\.gguf$/iu.test(file.name));
    const projectors = files.filter((file) => /^mmproj/iu.test(file.name));
    const models = files.filter((file) => !/^mmproj/iu.test(file.name));
    if (models.length !== 1 || projectors.length !== 1) {
      throw new Error('A pasta deve ter um GGUF do modelo e um GGUF mmproj correspondente.');
    }
    const paths = [models[0], projectors[0]].map(({ name }) => path.join(folder, name));
    for (const filename of paths) {
      const file = await open(filename, 'r');
      try {
        const signature = Buffer.alloc(4);
        await file.read(signature, 0, signature.length, 0);
        if (signature.toString('ascii') !== 'GGUF') throw new Error('Um dos arquivos GGUF está inválido ou incompleto.');
      } finally {
        await file.close();
      }
    }
    return { model: paths[0], projector: paths[1] };
  }

  function stop() {
    if (!active) return;
    active.kill();
  }

  async function configure(patch) {
    if (busy) throw new Error('Aguarde o fim da leitura visual.');
    const configuration = { ...await settings(), ...patch };
    if (configuration.folder) await findModels(configuration.folder);
    const temporary = settingsFile + '.tmp';
    await writeFile(temporary, JSON.stringify(configuration), { mode: 0o600 });
    await rename(temporary, settingsFile);
    stop();
    return configuration;
  }

  async function run(config, image, prompt, verify) {
    const { model, projector } = await findModels(config.folder);
    if (!executable) throw new Error('O executável do motor visual não está disponível.');
    const args = [
      '-m', model, '--mmproj', projector, '--ctx-size', verify ? '4096' : '8192', '-n', verify ? '6' : '3072',
      '--temp', '0', '--log-colors', 'off', '--image-max-tokens', verify ? '512' : '1536',
      '-t', String(Math.min(8, os.availableParallelism())),
      '--image', image, '-p', prompt,
    ];
    if (verify) args.push('--grammar', 'root ::= "YES" | "NO"');
    if (config.cpu) args.push('--device', 'none', '-ngl', '0', '--no-mmproj-offload');
    const child = spawn(executable, args, {
      cwd: path.dirname(executable), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    active = child;
    try {
      return await new Promise((resolve, reject) => {
        let output = '';
        let log = '';
        let failure;
        const timer = setTimeout(() => {
          failure = new Error('O motor visual excedeu cinco minutos. Tente um recorte menor ou ajuste o dispositivo.');
          child.kill();
        }, 300_000);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.length > MAX_OUTPUT) {
            failure = new Error('A saída do motor visual excedeu o limite.');
            child.kill();
          }
        });
        child.stderr.on('data', (chunk) => { log = (log + chunk).slice(-1500); });
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(new Error(`Falha ao iniciar o motor visual. ${error.message}`));
        });
        child.once('close', (code) => {
          clearTimeout(timer);
          if (failure) reject(failure);
          else if (code !== 0) reject(new Error(`O motor visual encerrou (código ${code ?? 'interrompido'}). ${log.trim()}`));
          else resolve(output.trim());
        });
      });
    } finally {
      if (active === child) active = undefined;
    }
  }

  async function recognize(dataUrl, segment, language, verify = false, review = false) {
    if (busy) throw new Error('Já há uma leitura visual em execução.');
    if (typeof dataUrl !== 'string' || dataUrl.length > MAX_IMAGE * 4 / 3 + 32 ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/u.test(dataUrl)) {
      throw new Error('Imagem inválida ou grande demais para a leitura visual.');
    }
    busy = true;
    let folder;
    try {
      const config = await settings();
      if (!config.folder) throw new Error('Escolha a pasta com os arquivos GGUF antes de iniciar a leitura visual.');
      folder = await mkdtemp(path.join(os.tmpdir(), 'leitorocr-visao-'));
      const image = path.join(folder, 'pagina.jpg');
      await writeFile(image, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
      const crop = segment ? 'Transcribe only what is visible in this crop. ' : '';
      const languageHint = language === 'pt-BR' ? 'The document is mainly in Brazilian Portuguese. ' :
        language === 'en' ? 'The document is mainly in English. ' : '';
      const prompt = verify
        ? 'Can you see letters or digits visibly written on this image? Objects, shapes and illustrations are not letters. Answer YES only if there are actual written characters, otherwise NO.'
        : crop + languageHint + INPUT_PROMPT + (review ? ' Give a separate item and tight box for each printed line. Do not merge lines into paragraphs.' : '');
      return await run(config, image, prompt, verify);
    } catch (error) {
      stop();
      throw error;
    } finally {
      if (folder) await rm(folder, { recursive: true, force: true }).catch(() => {});
      busy = false;
    }
  }

  return { settings, configure, recognize, stop };
}

module.exports = { createVisionOcr };
