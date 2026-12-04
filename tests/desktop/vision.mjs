import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';

const model = process.env.LEITOROCR_VISION_MODEL;
if (!model) throw new Error('Defina LEITOROCR_VISION_MODEL com a pasta do modelo de teste.');
const temp = await mkdtemp(path.join(os.tmpdir(), 'leitorocr-vision-test-'));
const flags = process.platform === 'linux' && !process.env.DISPLAY ? ['--ozone-platform=headless'] : [];
if (process.env.LEITOROCR_TEST_NO_SANDBOX === '1') flags.push('--no-sandbox');
const app = await electron.launch({
  executablePath: process.env.LEITOROCR_ELECTRON_EXECUTABLE,
  args: [process.env.LEITOROCR_DESKTOP_APP ?? '.', `--user-data-dir=${path.join(temp, 'profile')}`, ...flags],
});

try {
  const page = await app.firstWindow();
  const fixture = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 850;
    canvas.height = 540;
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#111';
    context.font = 'bold 48px sans-serif';
    context.fillText('LEITOR OCR', 70, 120);
    context.font = '36px sans-serif';
    context.fillText('O lobo corre pela floresta.', 70, 200);
    const text = canvas.toDataURL('image/jpeg', 0.92);

    context.fillStyle = '#12274a';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = '#ffe688';
    context.beginPath();
    context.arc(450, 240, 95, 0, 2 * Math.PI);
    context.fill();
    context.fillStyle = '#253f55';
    context.beginPath();
    context.moveTo(0, 540);
    context.lineTo(260, 270);
    context.lineTo(510, 540);
    context.fill();
    return [text, canvas.toDataURL('image/jpeg', 0.92)];
  });

  const source = path.join(temp, 'leitura-visual.pdf');
  const pdf = await PDFDocument.create();
  for (const bitmap of fixture) {
    const embedded = await pdf.embedJpg(bitmap);
    pdf.addPage([320, 204]).drawImage(embedded, { width: 320, height: 204 });
  }
  await writeFile(source, await pdf.save());
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
  }, model);
  const engine = page.getByRole('combobox', { name: /Motor de leitura/ });
  await expect(engine).toHaveValue('classic');
  await page.getByText('Configurar IA visual', { exact: true }).click();
  await page.getByRole('button', { name: 'Escolher pasta do modelo' }).click();
  await expect(page.getByText(model, { exact: true })).toBeVisible();
  const cpu = page.getByRole('checkbox', { name: 'Usar apenas o processador' });
  await cpu.click();
  await expect(cpu).toBeChecked();
  await engine.selectOption('vision');
  await page.locator('input[type=file][accept*="pdf"]').setInputFiles(source);
  await page.getByRole('button', { name: 'Processar páginas pendentes' }).click();
  await expect(page.getByRole('button', { name: /Concluída · ações da página 1/ })).toBeVisible({ timeout: 240_000 });
  const text = await page.getByRole('region', { name: 'Texto reconhecido da página' }).getByRole('textbox').evaluateAll(
    (fields) => fields.map((field) => field.value).join(' '),
  );
  assert.match(text, /lobo corre pela floresta/i);
  const pageTwo = page.getByRole('button', { name: /ações da página 2$/ });
  await expect(pageTwo).toHaveAccessibleName(/^(Imagem|Concluída|Erro) ·/, { timeout: 240_000 });
  if (!/^Imagem/u.test((await pageTwo.innerText()).trim())) {
    await page.getByRole('button', { name: 'Pág. 002', exact: true }).click();
    const review = page.getByRole('region', { name: 'Texto reconhecido da página' });
    const transcription = await review.getByRole('textbox').evaluateAll((fields) => fields.map((field) => field.value));
    throw new Error(`A página ilustrada não foi classificada como imagem: ${JSON.stringify(transcription)} ${await review.innerText()}`);
  }
  await page.getByRole('button', { name: 'Exportar PDF e texto' }).click();
  const output = path.join(temp, 'pesquisavel.pdf');
  await app.evaluate(({ dialog }, filename) => { dialog.showSaveDialogSync = () => filename; }, output);
  await page.getByRole('button', { name: 'Baixar PDF pesquisável', exact: true }).click();
  await expect.poll(async () => {
    try {
      return (await PDFDocument.load(await readFile(output))).getPageCount();
    } catch {
      return 0;
    }
  }).toBe(2);
  await page.getByRole('button', { name: 'Estúdio OCR', exact: true }).click();
  await engine.selectOption('classic');
  await page.getByRole('button', { name: 'Pág. 001', exact: true }).click();
  const editableTitle = page.getByRole('textbox', { name: 'Editar bloco 1', exact: true });
  await editableTitle.fill('LEITOR ERRADO');
  await page.getByRole('button', { name: /Concluída · ações da página 1/ }).click();
  await page.getByRole('button', { name: 'Marcar para revisão visual', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar marcadas com IA (1)', exact: true }).click();
  await expect(page.getByText('Revisão visual · Conferir sugestões', { exact: true })).toBeVisible({ timeout: 240_000 });
  await expect(editableTitle).toHaveValue('LEITOR ERRADO');
  await page.getByText('Revisão visual · Conferir sugestões', { exact: true }).click();
  const suggestion = page.locator('li').filter({ hasText: 'LEITOR OCR' }).filter({ hasText: 'LEITOR ERRADO' });
  await suggestion.getByRole('button', { name: 'Aplicar correção', exact: true }).click();
  await expect(editableTitle).toHaveValue('LEITOR OCR');
  console.log('Vision OCR: local model recognized Portuguese, kept the artwork page, and exported a two-page searchable PDF.');
} finally {
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
