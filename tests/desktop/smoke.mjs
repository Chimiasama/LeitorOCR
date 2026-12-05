import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

const temp = await mkdtemp(path.join(os.tmpdir(), 'leitorocr-desktop-'));
const pdfPath = path.join(temp, 'amostra.pdf');
const txtPath = path.join(temp, 'resultado.txt');
const profile = path.join(temp, 'profile');
const flags = process.platform === 'linux' && !process.env.DISPLAY ? ['--ozone-platform=headless'] : [];
if (process.env.LEITOROCR_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox');
const app = await electron.launch({
  executablePath: process.env.LEITOROCR_ELECTRON_EXECUTABLE,
  args: [process.env.LEITOROCR_DESKTOP_APP ?? '.', `--user-data-dir=${profile}`, ...flags],
});

try {
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 960 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const sample = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1200;
    canvas.height = 800;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#000';
    context.font = 'bold 68px sans-serif';
    context.fillText('REVISÃO DO LIVRO', 90, 240);
    context.fillText('Uma página de exemplo', 90, 340);
    return canvas.toDataURL('image/png');
  });
  const pdf = await PDFDocument.create();
  const image = await pdf.embedPng(sample);
  const pageCount = 10;
  for (let index = 0; index < pageCount; index++) {
    pdf.addPage([600, 400]).drawImage(image, { x: 0, y: 0, width: 600, height: 400 });
  }
  pdf.addPage([600, 400]).drawImage(image, { x: 0, y: 0, width: 600, height: 400 });
  await writeFile(pdfPath, await pdf.save());

  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(pdfPath);
  const engineToggle = page.getByRole('combobox', { name: /Motor de leitura/ });
  await expect(engineToggle).toHaveValue('classic');
  const diagnosticStart = page.getByRole('button', { name: 'Iniciar diagnóstico', exact: true });
  const diagnosticSummary = page.getByText(/^Diagnóstico do OCR/, { exact: false }).filter({ visible: true }).first();
  const parallel = page.getByRole('combobox', { name: 'Páginas em paralelo' });
  await expect(parallel).toHaveValue('1');
  await expect(diagnosticStart).toBeHidden();
  await diagnosticSummary.click();
  await diagnosticStart.click();
  const options = Array.from({ length: pageCount }, (_, index) => String(index + 1));
  assert.deepEqual(await parallel.getByRole('option').evaluateAll((entries) => entries.map((entry) => entry.value)), options);
  await parallel.selectOption(String(pageCount));
  await page.getByLabel('Até página', { exact: true }).fill(String(pageCount));
  await page.getByRole('button', { name: 'Processar páginas pendentes' }).focus();
  await page.keyboard.press('Shift+P');
  const field = page.getByRole('textbox', { name: 'Editar bloco 1', exact: true });
  await field.waitFor({ timeout: 45_000 });
  assert.match(await field.inputValue(), /DO LIVRO/i);
  await expect(page.getByText(/10 tentativas registradas/)).toBeVisible({ timeout: 45_000 });
  await page.getByRole('button', { name: 'Encerrar diagnóstico', exact: true }).click();
  const reportPath = path.join(temp, 'diagnostico.txt');
  await app.evaluate(({ dialog }, filename) => { dialog.showSaveDialogSync = () => filename; }, reportPath);
  await page.getByRole('button', { name: 'Exportar diagnóstico TXT', exact: true }).click();
  await expect.poll(async () => readFile(reportPath, 'utf8').catch(() => '')).toContain('Tentativas: 10 · com texto: 10');
  const report = await readFile(reportPath, 'utf8');
  assert.match(report, /Preparar imagem.*\| 10 \| \d+\.\d/);
  assert.match(report, /Reconhecer texto.*\| 10 \| \d+\.\d/);
  assert.doesNotMatch(report, /DO LIVRO|amostra\.pdf/iu);
  const attempts = report.split('\r\n').filter((line) => /^\d+ \|/.test(line))
    .map((line) => line.split(' | '));
  assert.deepEqual(attempts.map(([number, worker]) => [number, worker]).sort(),
    options.map((value) => [value, value]).sort());
  const starts = attempts.map((attempt) => Number(attempt[2]));
  const ends = attempts.map((attempt, index) => starts[index] + Number(attempt.at(-1)));
  assert.ok(Math.max(...starts) < Math.min(...ends), 'The page jobs must overlap.');
  const pageList = page.getByRole('region', { name: 'Lista de páginas' });
  assert.ok((await pageList.boundingBox()).y < (await diagnosticSummary.boundingBox()).y);
  const pageHeader = await page.getByRole('navigation', { name: 'Navegação da revisão' }).boundingBox();
  const reprocess = await page.getByRole('button', { name: 'Reprocessar', exact: true }).boundingBox();
  assert.ok(Math.abs(reprocess.y - pageHeader.y) < 8, 'Navigation and OCR actions share a row on desktop.');
  console.log(report.trim());
  await page.getByRole('button', { name: /^Bloco 1:/ }).click();
  await expect(field).toBeFocused();
  await field.fill('Revisão corrigida no aplicativo de desktop.');
  await page.getByRole('combobox', { name: 'Fonte do bloco', exact: true }).selectOption('jetbrains-mono');
  for (const name of ['Negrito', 'Itálico', 'Tachado', 'Sublinhado']) {
    const formatting = page.getByRole('button', { name, exact: true });
    await formatting.click();
    await expect(formatting).toHaveAttribute('aria-pressed', 'true');
  }
  await page.getByRole('button', { name: 'Texto sobre a página' }).click();
  const preview = page.getByTestId('page-text-preview').getByText('Revisão corrigida no aplicativo de desktop.', { exact: true });
  await expect(preview).toHaveCSS('text-decoration-line', /underline.*line-through/);
  await expect(preview).toHaveCSS('font-family', /JetBrains Mono/);
  await page.getByRole('button', { name: 'Ajustar área do bloco' }).click();
  const scan = await page.getByRole('img', { name: 'Página digitalizada 1', exact: true }).boundingBox();
  await page.mouse.move(scan.x + scan.width * 0.15, scan.y + scan.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(scan.x + scan.width * 0.6, scan.y + scan.height * 0.4, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Aplicar área ao bloco' }).click();
  assert.ok((await preview.evaluate((element) => parseFloat(element.style.width))) > 40);
  const marker = page.getByRole('button', { name: /^Bloco 1:/ });
  const blockBox = marker.locator('..');
  const beforeMove = await marker.boundingBox();
  await page.mouse.move(beforeMove.x + beforeMove.width / 2, beforeMove.y + beforeMove.height / 2);
  await page.mouse.down();
  await page.mouse.move(beforeMove.x + beforeMove.width / 2 + 20, beforeMove.y + beforeMove.height / 2 - 12, { steps: 5 });
  await page.mouse.up();
  const afterMove = await marker.boundingBox();
  assert.ok(afterMove.x > beforeMove.x + 15 && afterMove.y < beforeMove.y - 8);
  assert.ok(Math.abs(afterMove.width - beforeMove.width) < 2);
  const corner = await blockBox.locator('[data-resize-handle="se"]').boundingBox();
  await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
  await page.mouse.down();
  await page.mouse.move(corner.x + corner.width / 2 + 24, corner.y + corner.height / 2 + 16, { steps: 5 });
  await expect.poll(async () => (await marker.boundingBox()).width).toBeGreaterThan(afterMove.width + 20);
  await page.mouse.up();
  const afterResize = await marker.boundingBox();
  assert.ok(afterResize.width > afterMove.width + 20 && afterResize.height > afterMove.height + 12);
  const savedHeight = await blockBox.evaluate((element) => element.style.height);
  const column = page.getByRole('combobox', { name: 'Posição no PDF do bloco 1' });
  await column.selectOption('right');
  await expect(column).toHaveValue('right');
  await field.press('Alt+PageDown');
  await expect(page.getByRole('button', { name: 'Página anterior', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Página anterior', exact: true }).click();
  await expect(field).toHaveValue('Revisão corrigida no aplicativo de desktop.');
  await page.getByRole('button', { name: 'Exportar PDF e texto' }).click();

  // Supply the destination programmatically while exercising the normal download handler.
  await app.evaluate(({ dialog }, filename) => { dialog.showSaveDialogSync = () => filename; }, txtPath);
  await page.getByRole('button', { name: /baixar.*txt/i }).click();
  let exported = '';
  for (let attempt = 0; attempt < 40 && !exported; attempt++) {
    exported = await readFile(txtPath, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    if (!exported) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.match(exported, /Revisão corrigida no aplicativo de desktop/);
  assert.deepEqual(errors, []);

  await page.reload();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(pdfPath);
  assert.equal(await field.inputValue({ timeout: 10_000 }), 'Revisão corrigida no aplicativo de desktop.');
  await expect(column).toHaveValue('right');
  await expect.poll(() => blockBox.evaluate((element) => element.style.height)).toBe(savedHeight);
  console.log('Desktop: OCR offline, edição, colunas, navegação, exportação TXT e restauração passaram.');

  const english = 'Open the door and roll the dice.';
  const portuguese = 'Abra a porta e role os dados.';
  await field.fill(english);
  const editionButton = page.getByRole('button', { name: 'Edição em português', exact: true });
  await page.setViewportSize({ width: 1200, height: 900 });
  const navigation = await page.getByRole('navigation', { name: 'Navegação da revisão' }).boundingBox();
  const translationAction = await editionButton.boundingBox();
  assert.ok(Math.abs(navigation.y - translationAction.y) < 12, 'O botão de tradução deve ficar junto à navegação.');
  await page.setViewportSize({ width: 1440, height: 960 });
  await editionButton.click();
  await expect(field).toHaveValue('');
  await page.getByRole('button', { name: 'Traduzir página', exact: true }).click();
  await Promise.race([
    expect(field).toHaveValue(/porta/i, { timeout: 90_000 }),
    page.getByText(/^O processamento parou\./).waitFor({ timeout: 0 }).then(async () => {
      throw new Error(await page.getByText(/^O processamento parou\./).textContent());
    }),
  ]);
  await field.fill(portuguese);
  const baseFontStyle = await field.evaluate((element) => getComputedStyle(element).fontStyle);
  await field.evaluate((element) => element.setSelectionRange(0, 4));
  await page.getByRole('button', { name: 'Itálico', exact: true }).click();
  const translatedSpans = field.locator('xpath=preceding-sibling::div').locator('span');
  await expect(translatedSpans.first()).toHaveCSS('font-style', baseFontStyle === 'italic' ? 'normal' : 'italic');
  await expect(translatedSpans.last()).toHaveCSS('font-style', baseFontStyle);
  await app.evaluate(({ dialog }, filename) => { dialog.showSaveDialogSync = () => filename; }, path.join(temp, 'traducao.txt'));
  await page.getByRole('button', { name: 'Exportar TXT em português' }).click();
  await expect.poll(async () => readFile(path.join(temp, 'traducao.txt'), 'utf8').catch(() => '')).toContain(portuguese);
  const translatedPdf = path.join(temp, 'traducao.pdf');
  await app.evaluate(({ dialog }, filename) => { dialog.showSaveDialogSync = () => filename; }, translatedPdf);
  await page.getByRole('button', { name: 'Exportar PDF das páginas traduzidas' }).click();
  await expect.poll(async () => {
    try {
      return (await PDFDocument.load(await readFile(translatedPdf))).getPageCount();
    } catch {
      return 0;
    }
  }).toBe(1);
  await page.getByRole('button', { name: 'Voltar ao OCR original' }).click();
  await expect(field).toHaveValue(english);

  await page.reload();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(pdfPath);
  await editionButton.click();
  await expect(field).toHaveValue(portuguese);
  await expect(page.getByRole('button', { name: 'Traduzir página', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Voltar ao OCR original' }).click();
  await field.fill('Open the wooden door and roll the dice.');
  await editionButton.click();
  await expect(field).toHaveValue(portuguese);
  await expect(page.getByText('O inglês mudou após a tradução.')).toBeVisible();
  await page.getByRole('button', { name: 'Voltar ao OCR original' }).click();
  await page.getByRole('button', { name: 'Imagem', exact: true }).click();
  await expect(page.getByText('Página marcada como imagem.')).toBeVisible();
  await page.getByText('Configurações de leitura', { exact: true }).click();
  await page.locator('select').filter({ has: page.locator('option[value="600"]') }).selectOption('600');
  await diagnosticSummary.click();
  await diagnosticStart.click();
  await page.getByRole('button', { name: 'Leitura detalhada', exact: true }).click();
  await expect(page.getByText(/1 tentativas registradas/)).toBeVisible({ timeout: 90_000 });
  const highDpiReport = path.join(temp, 'dpi600.txt');
  await app.evaluate(({ dialog }, filename) => { dialog.showSaveDialogSync = () => filename; }, highDpiReport);
  await page.getByRole('button', { name: 'Exportar diagnóstico TXT' }).click();
  await expect.poll(async () => readFile(highDpiReport, 'utf8').catch(() => '')).toContain('sim | 600 | 600.0 | 5000x3334 | ok');
  await page.getByRole('button', { name: 'Pág. 011', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Recuperar trecho', exact: true })).toBeEnabled();
  await page.keyboard.press('Shift+Q');
  await expect(page.getByRole('button', { name: 'Mover página', exact: true })).toBeVisible();
  const pendingScan = await page.getByRole('img', { name: 'Página digitalizada 11', exact: true }).boundingBox();
  await page.mouse.move(pendingScan.x + pendingScan.width * 0.2, pendingScan.y + pendingScan.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(pendingScan.x + pendingScan.width * 0.5, pendingScan.y + pendingScan.height * 0.4, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Marcar desenho', exact: true }).click();
  await expect(page.getByText('Ilustrações preservadas nesta página (1)')).toBeVisible();
  await expect.poll(() => page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('leitorocr-progress');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      const read = database.transaction('pages').objectStore('pages').getAll();
      read.onerror = () => reject(read.error);
      read.onsuccess = () => {
        database.close();
        resolve(read.result.some(({ page }) => page.pageNumber === 11 && page.illustrations.length === 1));
      };
    };
  }))).toBe(true);
  await page.reload();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(pdfPath);
  await page.getByRole('button', { name: 'Pág. 011', exact: true }).click();
  await expect(page.getByText('Ilustrações preservadas nesta página (1)')).toBeVisible();
  await page.keyboard.press('Shift+R');
  await expect(field).toHaveValue(/DO LIVRO/i, { timeout: 45_000 });
  await page.keyboard.press('Control+z');
  await expect(page.getByText('Inicie o OCR para ver o texto da página.')).toBeVisible();
  await expect(page.getByText('Ilustrações preservadas nesta página (1)')).toBeVisible();

  await page.getByRole('button', { name: 'Pág. 001', exact: true }).click();
  await field.focus();
  const bold = page.getByRole('button', { name: 'Negrito', exact: true });
  const initialBold = await bold.getAttribute('aria-pressed');
  for (let index = 0; index < 6; index++) await bold.click();
  const undo = page.getByRole('button', { name: 'Desfazer edição', exact: true });
  for (let index = 0; index < 5; index++) await page.keyboard.press('Control+z');
  await expect(undo).toBeDisabled();
  await expect(bold).toHaveAttribute('aria-pressed', initialBold === 'true' ? 'false' : 'true');
  await field.focus();
  await field.press('Control+End');
  await page.keyboard.type('x');
  await expect(field).toHaveValue(/x$/);
  await field.press('Control+z');
  await expect(field).not.toHaveValue(/x$/);
  await expect(undo).toBeEnabled();
  const original = await field.inputValue();
  const fields = page.getByRole('textbox', { name: /^Editar bloco \d+$/ });
  const blockCount = await fields.count();
  await field.focus();
  await page.getByRole('button', { name: 'Excluir caixa selecionada', exact: true }).click();
  await expect(fields).toHaveCount(blockCount - 1);
  await undo.click();
  await expect(field).toHaveValue(original);

  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('vision:settings');
    ipcMain.handle('vision:settings', () => ({ folder: 'modelo-local-testado', cpu: true }));
    globalThis.visualCalls = [];
    ipcMain.removeHandler('vision:recognize');
    ipcMain.handle('vision:recognize', (_event, _image, crop, _language, review) => {
      globalThis.visualCalls.push({ crop, review });
      return JSON.stringify([{ bbox_2d: [100, 40, 900, 180], text: 'Linha encontrada pela leitura visual.' }]);
    });
    ipcMain.removeHandler('vision:analyze');
    ipcMain.handle('vision:analyze', (_event, task) => {
      if (task === 'triage') return JSON.stringify({ mark: true, reason: 'Possível linha duplicada.', quote: 'DO LIVRO' });
      if (task === 'translate') return JSON.stringify({ text: 'Tradução do motor de IA.' });
      return JSON.stringify({ text: 'Tradução conferida.', reason: 'Sentido do original corrigido.' });
    });
  });
  await page.reload();
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(pdfPath);
  await page.getByRole('button', { name: 'Buscar e revisar problemas com IA' }).click();
  await expect(page.getByText(/marcadas pela IA/)).toBeVisible();
  await page.getByLabel('Só revisão por IA', { exact: true }).check();
  await page.getByRole('button', { name: 'Pág. 002', exact: true }).click();
  await page.getByText('Revisão visual · Conferir sugestões', { exact: true }).click();
  await expect(page.getByText(/Possível linha duplicada/)).toBeVisible();
  await page.getByLabel('Só revisão por IA', { exact: true }).uncheck();
  assert.ok(await app.evaluate(() => globalThis.visualCalls.some(({ crop, review }) => crop && review)));
  await expect(page.getByText('Linha encontrada pela leitura visual.')).toBeVisible();
  await page.getByRole('button', { name: 'Revisão IA', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revisão IA', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Revisão IA', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Revisão IA', exact: true })).toHaveAttribute('aria-pressed', 'true');

  await field.focus();
  await field.evaluate((element) => element.setSelectionRange(0, 3));
  const initialText = await field.inputValue();
  await page.getByRole('button', { name: 'Itálico', exact: true }).click();
  await expect(field).toHaveValue(initialText);
  const mirror = field.locator('xpath=preceding-sibling::div');
  await expect(mirror.locator('span').first()).toHaveText(initialText.slice(0, 3));
  await expect(mirror.locator('span').first()).toHaveCSS('font-style', 'italic');
  await expect(mirror.locator('span').last()).toHaveCSS('font-style', 'normal');

  await app.evaluate(({ ipcMain }, text) => {
    ipcMain.removeHandler('vision:recognize');
    ipcMain.handle('vision:recognize', () => JSON.stringify([{ bbox_2d: [100, 40, 900, 180], text }]));
  }, `${initialText} corrigido`);
  await page.getByRole('button', { name: 'Ler este bloco c/ IA', exact: true }).click();
  const reread = page.getByRole('region', { name: 'Sugestão da releitura do bloco' });
  await expect(reread).toContainText(`${initialText} corrigido`);
  await expect(field).toHaveValue(initialText);
  await reread.getByRole('button', { name: 'Aplicar ao bloco', exact: true }).click();
  await expect(field).toHaveValue(`${initialText} corrigido`);
  await expect(mirror.locator('span').first()).toHaveCSS('font-style', 'italic');
  await undo.click();
  await expect(field).toHaveValue(initialText);
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('vision:recognize');
    ipcMain.handle('vision:recognize', () => JSON.stringify([{ bbox_2d: [100, 40, 900, 180], text: 'Linha encontrada pela leitura visual.' }]));
  });

  const selectionScan = page.getByRole('img', { name: 'Página digitalizada 2', exact: true });
  await page.getByRole('button', { name: 'Recuperar trecho', exact: true }).click();
  await selectionScan.scrollIntoViewIfNeeded();
  const area = await selectionScan.boundingBox();
  await page.mouse.move(area.x + area.width * 0.2, area.y + area.height * 0.1);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * 0.55, area.y + area.height * 0.2, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Ler seleção com IA', exact: true }).click();
  await expect(page.getByText('Abra Conferir sugestões para revisar as linhas encontradas.')).toBeVisible();
  await expect(field).toHaveValue(initialText);

  await app.evaluate(({ ipcMain }) => {
    const images = [];
    globalThis.watermarkImages = images;
    ipcMain.removeHandler('vision:recognize');
    ipcMain.handle('vision:recognize', (_event, image, crop, _language, review) => {
      if (!crop || !review) throw new Error('O modo deve usar a leitura detalhada do recorte.');
      images.push(image);
      const text = images.length === 1 ? 'Leitura pela imagem original.' : 'Leitura com o fundo atenuado.';
      return JSON.stringify([{ bbox_2d: [100, 40, 900, 180], text }]);
    });
  });
  await page.getByRole('button', { name: 'Recuperar trecho', exact: true }).click();
  await selectionScan.scrollIntoViewIfNeeded();
  const watermarkArea = await selectionScan.boundingBox();
  await page.mouse.move(watermarkArea.x + watermarkArea.width * 0.15, watermarkArea.y + watermarkArea.height * 0.26);
  await page.mouse.down();
  await page.mouse.move(watermarkArea.x + watermarkArea.width * 0.58, watermarkArea.y + watermarkArea.height * 0.33, { steps: 6 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Texto sobre imagem', exact: true }).click();
  await expect(page.getByText('Abra Conferir sugestões para revisar as linhas encontradas.')).toBeVisible();
  assert.ok(await app.evaluate(() => globalThis.watermarkImages.length === 2 &&
    globalThis.watermarkImages[0] !== globalThis.watermarkImages[1]));
  const visualSuggestions = page.getByText('Revisão visual · Conferir sugestões', { exact: true });
  if (!await visualSuggestions.locator('..').evaluate((details) => details.hasAttribute('open'))) {
    await visualSuggestions.click();
  }
  const variants = page.getByRole('listitem').filter({ hasText: 'Leitura com o fundo atenuado.' });
  await expect(variants).toContainText('Leitura pela imagem original.');
  await expect(variants.getByRole('button', { name: 'Usar leitura original' })).toBeVisible();
  await expect(field).toHaveValue(initialText);
  await variants.getByRole('button', { name: 'Descartar', exact: true }).click();

  await editionButton.click();
  await page.getByRole('combobox', { name: 'Motor da tradução' }).selectOption('ai');
  await page.getByRole('button', { name: 'Traduzir página', exact: true }).click();
  await expect(field).toHaveValue('Tradução do motor de IA.');
  await page.getByRole('button', { name: 'Revisar tradução da página com IA', exact: true }).click();
  await page.getByText(/^Sugestões da IA nesta página/).click();
  await expect(field).toHaveValue('Tradução do motor de IA.');
  await page.getByRole('button', { name: 'Aplicar sugestão', exact: true }).first().click();
  await expect(field).toHaveValue('Tradução conferida.');
  await field.focus();
  await page.getByRole('button', { name: 'Excluir caixa selecionada', exact: true }).click();
  await page.getByRole('button', { name: 'Voltar ao OCR original' }).click();
  await expect(field).not.toHaveValue('Tradução conferida.');
  await editionButton.click();
  await expect(page.getByRole('button', { name: 'Traduzir página', exact: true })).toBeDisabled();
  assert.deepEqual(errors, []);
  console.log('Desktop: tradução offline, edição independente, exportação e restauração passaram.');
} finally {
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
