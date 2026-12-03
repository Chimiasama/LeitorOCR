import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

test('processes a scan without external services, reviews page 12 and exports PDF and text', async ({ page }, testInfo) => {
  const externalRequests: string[] = [];
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1') return route.continue();
    externalRequests.push(url.href);
    return route.abort();
  });
  await page.goto('/');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 1600;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 1200, 1600);
    ctx.fillStyle = '#286080';
    ctx.fillRect(670, 150, 390, 440);
    ctx.fillStyle = '#111';
    ctx.font = '34px Arial';
    function paragraph(x: number, y: number, word: string) {
      ctx.fillText(`${word} capítulo do livro`, x, y);
      ctx.fillText('Documento para validação.', x, y + 48);
      ctx.fillText('Regras de personagem.', x, y + 96);
    }
    paragraph(95, 230, 'PRIMEIRO');
    paragraph(95, 820, 'SEGUNDO');
    paragraph(665, 690, 'TERCEIRO');
    return canvas.toDataURL('image/png');
  });
  const input = await PDFDocument.create();
  const image = await input.embedPng(png);
  for (let number = 1; number <= 13; number++) {
    const pdfPage = input.addPage([600, 800]);
    if (number === 12) pdfPage.drawImage(image, { x: 0, y: 0, width: 600, height: 800 });
  }

  const filePath = testInfo.outputPath('livro.pdf');
  await writeFile(filePath, await input.save());
  await page.locator('input[type=file]').setInputFiles(filePath);
  await page.getByRole('spinbutton', { name: 'Número da página' }).fill('12');
  await page.getByRole('button', { name: 'Ir', exact: true }).click();
  const detailed = page.getByRole('button', { name: 'Leitura detalhada' });
  await expect(detailed).toBeInViewport();
  await detailed.click();
  await expect(page.getByText(/\d+ blocos ·/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /Bloco 1:.*PRIMEIRO/ })).toBeVisible();

  await page.getByRole('button', { name: 'Exportar PDF e texto' }).click();
  async function download(button: RegExp) {
    const event = page.waitForEvent('download');
    await page.getByRole('button', { name: button }).click();
    return readFile((await (await event).path())!);
  }
  const text = (await download(/baixar.*txt/i)).toString();
  expect(text).toMatch(/PRIMEIRO[\s\S]*SEGUNDO[\s\S]*TERCEIRO/);
  expect(text).toMatch(/Página 13[\s\S]*OCR pendente/);
  const faithfulEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: /baixar PDF pesquisável/i }).click();
  const faithfulPath = (await (await faithfulEvent).path())!;
  const recognized = execFileSync('pdftotext', ['-raw', '-f', '12', '-l', '12', faithfulPath, '-'], { encoding: 'utf8' });
  expect(recognized).toMatch(/PRIMEIRO[\s\S]*SEGUNDO[\s\S]*TERCEIRO/);
  const faithful = await PDFDocument.load(await readFile(faithfulPath));
  expect(faithful.getPageCount()).toBe(13);
  expect(faithful.getPage(11).getSize()).toEqual({ width: 600, height: 800 });
  const compact = await PDFDocument.load(await download(/baixar PDF compacto/i));
  expect(compact.getPageCount()).toBe(13);

  await page.getByRole('button', { name: 'Estúdio OCR', exact: true }).click();
  await page.getByRole('button', { name: 'Ordem de leitura' }).click();
  await page.getByRole('button', { name: 'Subir bloco 2' }).click();
  await page.getByRole('button', { name: 'Exportar PDF e texto' }).click();
  const revised = (await download(/baixar.*txt/i)).toString();
  expect(revised).toMatch(/SEGUNDO[\s\S]*PRIMEIRO[\s\S]*TERCEIRO/);
  await page.reload();
  await page.locator('input[type=file]').setInputFiles(filePath);
  await expect(page.getByText('Revisão restaurada de 1 páginas neste dispositivo.')).toBeVisible();
  await page.getByRole('button', { name: 'Exportar PDF e texto' }).click();
  const restored = (await download(/baixar.*txt/i)).toString();
  expect(restored).toMatch(/SEGUNDO[\s\S]*PRIMEIRO[\s\S]*TERCEIRO/);
  expect(externalRequests).toEqual([]);
});

test('jumps to a page in a 500-page PDF and keeps detailed OCR visible on mobile', async ({ page }) => {
  await page.goto('/');
  const input = await PDFDocument.create();
  for (let number = 0; number < 500; number++) input.addPage([144, 144]);
  await page.locator('input[type=file]').setInputFiles({
    name: 'quinhentas-paginas.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await input.save()),
  });
  await page.getByRole('spinbutton', { name: 'Número da página' }).fill('12');
  await page.getByRole('button', { name: 'Ir', exact: true }).click();
  await expect(page.getByText('Página 12', { exact: true })).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Leitura detalhada' })).toBeInViewport();
});

test('retries an image from the list and recovers missing lines without duplicating text', async ({ page }, testInfo) => {
  await page.goto('/');
  const scans = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1000;
    canvas.height = 1000;
    const ctx = canvas.getContext('2d')!;
    const background = () => {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 1000, 1000);
    };
    background();
    ctx.fillStyle = '#135b89';
    ctx.fillRect(160, 170, 680, 660);
    const illustration = canvas.toDataURL();
    background();
    ctx.fillStyle = '#111';
    ctx.font = '50px Arial';
    ctx.fillText('PRIMEIRA linha do parágrafo.', 100, 290);
    ctx.fillText('SEGUNDA linha do parágrafo.', 100, 355);
    ctx.fillText('TERCEIRA linha já reconhecida.', 100, 420);
    return [illustration, canvas.toDataURL()];
  });
  const pdf = await PDFDocument.create();
  for (const scan of scans) {
    const image = await pdf.embedPng(scan);
    pdf.addPage([500, 500]).drawImage(image, { x: 0, y: 0, width: 500, height: 500 });
  }
  const filePath = testInfo.outputPath('trecho-e-imagem.pdf');
  await writeFile(filePath, await pdf.save());
  await page.locator('input[type=file]').setInputFiles(filePath);

  const actions = (status: string) => page.getByRole('button', { name: `${status} · ações da página 1` });
  await actions('Na fila').click();
  await page.getByRole('button', { name: 'Reprocessar página 1', exact: true }).click();
  await actions('Erro').click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Leitura detalhada da página 1' }).click();
  await actions('Erro').click({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Marcar página 1 como imagem' }).click();
  await expect(actions('Imagem')).toBeVisible();
  await page.getByLabel('Só erros').check();
  await expect(actions('Imagem')).toHaveCount(0);
  await page.getByLabel('Só erros').uncheck();
  await page.getByRole('button', { name: 'Pág. 002' }).click();

  async function readRegion(top: number, bottom: number) {
    await page.getByRole('button', { name: 'Recuperar trecho' }).click();
    const scan = page.getByAltText('Página digitalizada 2');
    await scan.scrollIntoViewIfNeeded();
    const bounds = (await scan.boundingBox())!;
    await page.mouse.move(bounds.x + bounds.width * 0.07, bounds.y + bounds.height * top);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.94, bounds.y + bounds.height * bottom, { steps: 5 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Ler só este trecho' }).click();
    await expect(page.getByText('Trecho adicionado ao texto da página.')).toBeVisible({ timeout: 30_000 });
  }
  await readRegion(0.375, 0.46);
  await readRegion(0.225, 0.46);

  await page.getByRole('button', { name: 'Exportar PDF e texto' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar .txt' }).click();
  const text = await readFile((await (await download).path())!, 'utf8');
  expect(text).toMatch(/\[Página com imagem\][\s\S]*PRIMEIRA[\s\S]*SEGUNDA[\s\S]*TERCEIRA/);
  expect(text.match(/TERCEIRA/g)).toHaveLength(1);

  await page.reload();
  await page.locator('input[type=file]').setInputFiles(filePath);
  await expect(actions('Imagem')).toBeVisible();
});

test('backs up, deletes and restores a saved review from Meus livros', async ({ page }, testInfo) => {
  await page.goto('/');
  const pdf = await PDFDocument.create();
  pdf.addPage([240, 320]);
  pdf.addPage([240, 320]);
  const file = testInfo.outputPath('livro-para-revisar.pdf');
  await writeFile(file, await pdf.save());
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(file);
  await page.getByRole('button', { name: 'Ler página', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Concluída · ações da página 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Meus livros', exact: true }).click();
  await expect(page.getByText(/1 de 2 páginas com OCR.*1 pendentes/)).toBeVisible();
  await page.getByRole('button', { name: 'Marcar revisão concluída' }).click();
  await expect(page.getByText(/Revisão concluída/)).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar revisão' }).click();
  const backup = testInfo.outputPath('revisao.leitorocr.json');
  await (await download).saveAs(backup);

  await page.reload();
  await page.getByRole('button', { name: 'Meus livros', exact: true }).click();
  await expect(page.getByText(/Revisão concluída/)).toBeVisible();
  await page.getByRole('button', { name: 'Apagar progresso', exact: true }).click();
  await expect(page.getByText(/O PDF original/)).toBeVisible();
  await page.getByRole('button', { name: 'Apagar revisões' }).click();
  await expect(page.getByText(/Nenhum livro nesta biblioteca/)).toBeVisible();

  await page.getByLabel('Arquivo de revisão').setInputFiles(backup);
  await expect(page.getByText(/1 de 2 páginas com OCR.*Revisão concluída/)).toBeVisible();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(file);
  await expect(page.getByText(/Revisão restaurada de 1 páginas/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Concluída · ações da página 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Na fila · ações da página 2' })).toBeVisible();
});

test('reconnects to the Android OCR queue and imports its pages after resuming', async ({ page }, testInfo) => {
  // The browser runner exercises the bridge contract with a persisted native-job stub.
  await page.addInitScript(() => {
    type MockJob = { documentId: string; runId: string; pages: number[]; font: string; language: string };
    type State = { job: MockJob; running: boolean; count: number };
    const key = 'test-background-state';
    Object.assign(window, {
      androidBridge: {},
      Capacitor: {
        PluginHeaders: [{ name: 'BackgroundOcr', methods: ['status', 'start', 'pause', 'append', 'clear']
          .map((name) => ({ name, rtype: 'promise' })) }],
        nativePromise: async (_plugin: string, method: string, options: { after?: number; job?: MockJob }) => {
          const current = JSON.parse(localStorage.getItem(key) ?? 'null') as State | null;
          const update = (state: State) => localStorage.setItem(key, JSON.stringify(state));
          if (method === 'append') return;
          if (method === 'start') {
            if (options?.job) update({ job: options.job, running: true, count: 1 });
            else if (current) update({ ...current, running: false, count: current.job.pages.length });
            return;
          }
          if (method === 'clear') { localStorage.removeItem(key); return; }
          if (!current) return {};
          if (method === 'pause') { update({ ...current, running: false }); return; }
          return { ...current.job, running: current.running, total: current.job.pages.length,
            results: current.job.pages.slice(options?.after ?? 0, current.count).map((number) => ({
              pageNumber: number, widthPt: 240, heightPt: 320, width: 240, height: 320,
              hocr: `<p class="ocr_par"><span class="ocr_line" title="bbox 20 50 150 65"><span class="ocrx_word" title="x_wconf 95">Página nativa ${number}</span></span></p>`,
            })) };
        },
      },
    });
  });
  const pdf = await PDFDocument.create();
  pdf.addPage([240, 320]);
  pdf.addPage([240, 320]);
  const file = testInfo.outputPath('ocr-em-segundo-plano.pdf');
  await writeFile(file, await pdf.save());
  await page.goto('/');
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(file);
  await page.getByRole('button', { name: 'Processar páginas pendentes' }).click();
  await expect(page.getByRole('button', { name: 'Concluída · ações da página 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Pausar fila' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Meus livros', exact: true }).click();
  await expect(page.getByText(/OCR em segundo plano · 1\/2 · Pausado/)).toBeVisible();
  await page.getByRole('button', { name: 'Retomar OCR em segundo plano' }).click();
  await expect(page.getByText(/2 de 2 páginas com OCR/)).toBeVisible();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(file);
  await expect(page.getByText(/Revisão restaurada de 2 páginas/)).toBeVisible();
  await page.getByRole('button', { name: 'Ordem de leitura' }).click();
  await expect(page.getByRole('textbox').filter({ visible: true }).last()).toHaveValue('Página nativa 1');
});
