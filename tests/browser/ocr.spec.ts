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
  const inlineEditor = page.getByRole('region', { name: 'Texto reconhecido da página' })
    .getByRole('textbox', { name: 'Editar bloco 1', exact: true });
  const original = await inlineEditor.inputValue();
  await inlineEditor.press('Control+a');
  await page.keyboard.insertText(`PRIMEIRO corrigido.\n${original}`);
  await expect(inlineEditor).toHaveValue(/^PRIMEIRO corrigido\./);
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
  expect(restored).toMatch(/SEGUNDO[\s\S]*PRIMEIRO corrigido\.[\s\S]*TERCEIRO/);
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
  await page.getByRole('button', { name: 'Próxima página', exact: true }).click();
  await expect(page.getByText('Página 13', { exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Ordem de leitura' }).click();
  await page.getByRole('button', { name: 'Página anterior', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Ordem de leitura — Página 12' })).toBeVisible();
  await page.getByRole('button', { name: 'Scan e texto' }).click();
  await page.getByLabel('Só erros').check();
  await expect(page.getByRole('button', { name: 'Próxima página com erro' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Página anterior com erro' })).toBeDisabled();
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
    ctx.fillText('INTERVALO fora das marcas.', 100, 535);
    ctx.fillText('QUARTA linha muito abaixo.', 100, 690);
    return [illustration, canvas.toDataURL()];
  });
  const pdf = await PDFDocument.create();
  for (const scan of [scans[0], scans[1], scans[0]]) {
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
  await expect(actions('Erro')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Na fila · ações da página 3' }).click();
  await page.getByRole('button', { name: 'Reprocessar página 3', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Erro · ações da página 3' })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Só erros').check();
  await page.getByRole('button', { name: 'Próxima página com erro' }).click();
  await expect(page.getByText('Página 3', { exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Página anterior com erro' }).click();
  await expect(page.getByText('Página 1', { exact: true })).toBeInViewport();
  await actions('Erro').click();
  await page.getByRole('button', { name: 'Marcar página 1 como imagem' }).click();
  await page.getByLabel('Só erros').uncheck();
  await expect(actions('Imagem')).toBeVisible();
  await page.getByLabel('Só erros').check();
  await expect(actions('Imagem')).toHaveCount(0);
  await page.getByLabel('Só erros').uncheck();
  await page.getByRole('button', { name: 'Pág. 002' }).click();

  async function markRegion(top: number, bottom: number, lasso = false) {
    if (lasso) await page.getByRole('button', { name: 'Circular Área' }).click();
    const scan = page.getByAltText('Página digitalizada 2');
    await scan.scrollIntoViewIfNeeded();
    const bounds = (await scan.boundingBox())!;
    const left = bounds.x + bounds.width * 0.07;
    const right = bounds.x + bounds.width * 0.94;
    const y1 = bounds.y + bounds.height * top;
    const y2 = bounds.y + bounds.height * bottom;
    await page.mouse.move(left, y1);
    await page.mouse.down();
    if (lasso) {
      await page.mouse.move(right, y1, { steps: 5 });
      await page.mouse.move(right, y2, { steps: 5 });
      await page.mouse.move(left, y2, { steps: 5 });
      await page.mouse.move(left, y1, { steps: 5 });
    } else {
      await page.mouse.move(right, y2, { steps: 5 });
    }
    await page.mouse.up();
  }
  await page.getByRole('button', { name: 'Recuperar trecho' }).click();
  await markRegion(0.375, 0.46);
  await page.getByRole('button', { name: 'Ler só este trecho' }).click();
  await expect(page.getByText('Trecho adicionado ao texto da página.')).toBeVisible();
  await page.getByRole('button', { name: 'Recuperar trecho' }).click();
  await markRegion(0.225, 0.46);
  await page.getByRole('button', { name: 'Mover página' }).click();
  await expect(page.getByText('1 trecho marcado', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Recuperar trecho' }).click();
  await markRegion(0.64, 0.73, true);
  await expect(page.getByText('2 trechos marcados', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ler 2 trechos marcados' }).click();
  await expect(page.getByText('2 trechos adicionados ao texto da página.')).toBeVisible({ timeout: 30_000 });

  await page.getByRole('button', { name: 'Exportar PDF e texto' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar .txt' }).click();
  const text = await readFile((await (await download).path())!, 'utf8');
  expect(text).toMatch(/\[Página com imagem\][\s\S]*PRIMEIRA[\s\S]*SEGUNDA[\s\S]*TERCEIRA[\s\S]*QUARTA/);
  expect(text).not.toContain('INTERVALO');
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
    type MockJob = { documentId: string; runId: string; pages: number[]; font: string; language: string; pixelLimit: number; dpi: number; copyMs: number };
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
              pageNumber: number, elapsedMs: 1500, widthPt: 240, heightPt: 320, width: 240, height: 320,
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
  const job = await page.evaluate(() => JSON.parse(localStorage.getItem('test-background-state')!).job);
  expect(job).toMatchObject({ dpi: 200, pixelLimit: 1850 });
  expect(job.copyMs).toBeGreaterThanOrEqual(0);
  await page.getByRole('button', { name: 'Pausar fila' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Meus livros', exact: true }).click();
  await expect(page.getByText(/OCR em segundo plano · 1\/2 · Pausado/)).toBeVisible();
  await page.getByRole('button', { name: 'Retomar OCR em segundo plano' }).click();
  await expect(page.getByText(/2 de 2 páginas com OCR/)).toBeVisible();
  await expect(page.getByText(/Cópia inicial: .*Média de processamento: 1.5 s por página/)).toBeVisible();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(file);
  await expect(page.getByText(/Revisão restaurada de 2 páginas/)).toBeVisible();
  await page.getByRole('button', { name: 'Ordem de leitura' }).click();
  await expect(page.getByRole('textbox').filter({ visible: true }).last()).toHaveValue('Página nativa 1');
});

test('fits the phone viewport and keeps text readable even when older OCR boxes overlap', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  const file = testInfo.outputPath('blocos-sobrepostos.pdf');
  await writeFile(file, await pdf.save());
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(file);
  await page.getByRole('button', { name: 'Pág. 001' }).waitFor();
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('leitorocr-progress');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['pages', 'books'], 'readwrite');
      const keys = tx.objectStore('books').getAllKeys();
      keys.onsuccess = () => {
        const template = {
          role: 'body', fontKey: 'eb-garamond', fontWeight: 'normal', fontStyle: 'normal',
          alignment: 'left', fontSizePt: 12, colorHex: '#1A1817', confidence: 95,
          xmin: 720, xmax: 910, ymin: 180, ymax: 196,
        };
        tx.objectStore('pages').put({ documentId: keys.result[0], page: {
          pageNumber: 1, widthPt: 400, heightPt: 600, status: 'done', detectedLanguage: 'Português',
          dominantFontFamily: 'eb-garamond', paperTintHex: '#FFFFFF', illustrations: [],
          textBlocks: [
            { ...template, id: 'first', text: 'Primeiro bloco.\n' + 'Uma linha longa de texto reconhecido. '.repeat(10) },
            { ...template, id: 'second', ymin: 184, text: 'Segundo bloco.\n' + 'UmaPalavraSemEspaço'.repeat(26) + '\nÚltima linha do bloco.' },
          ],
        } });
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }));
  await page.reload();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(file);
  const panel = page.getByLabel('Texto reconhecido da página');
  const blocks = panel.getByRole('textbox');
  await expect(blocks).toHaveCount(2);
  const assertFits = async () => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(await page.evaluate(() => window.innerWidth));
  };
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 740 });
    await assertFits();
    const [first, second] = await blocks.evaluateAll((buttons) => buttons.map((button) => {
      const rect = button.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, right: rect.right, height: button.clientHeight,
        scrollHeight: button.scrollHeight, width: button.clientWidth, scrollWidth: button.scrollWidth };
    }));
    expect(first.bottom).toBeLessThan(second.top);
    for (const block of [first, second]) {
      expect(block.scrollHeight).toBeLessThanOrEqual(block.height + 1);
      expect(block.scrollWidth).toBeLessThanOrEqual(block.width + 1);
      expect(block.right).toBeLessThanOrEqual(width);
    }
  }
  await page.setViewportSize({ width: 320, height: 740 });
  await blocks.first().click();
  await assertFits();
  await page.getByRole('button', { name: 'Ordem de leitura' }).click();
  await assertFits();
  await page.getByRole('button', { name: 'Editor de colunas' }).click();
  await assertFits();
  for (const section of ['Exportação', 'Meus livros', 'Catálogo Tipográfico', 'Script Python']) {
    await page.getByRole('button', { name: section, exact: true }).click();
    await assertFits();
  }
});
