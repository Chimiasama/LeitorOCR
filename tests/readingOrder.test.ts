import assert from 'node:assert/strict';
import test from 'node:test';
import { readingOrder } from '../src/lib/readingOrder';
import { insertBlocksInReadingOrder, replaceBlockWithOcr } from '../src/lib/mergeOcrRegion';

const block = (id: string, xmin: number, xmax: number, ymin: number, ymax: number) =>
  ({ id, xmin, xmax, ymin, ymax });

test('reads the full left column before text below an illustration in the right column', () => {
  const blocks = [
    block('right-below-image', 550, 920, 400, 620),
    block('left-lower', 80, 450, 530, 800),
    block('heading', 90, 910, 50, 110),
    block('left-upper', 80, 430, 170, 350),
    block('full-width-note', 90, 910, 850, 910),
  ];
  assert.deepEqual(readingOrder(blocks).map(({ id }) => id), [
    'heading', 'left-upper', 'left-lower', 'right-below-image', 'full-width-note',
  ]);
});

test('keeps ordinary staggered paragraphs in vertical order', () => {
  const upper = block('upper', 80, 750, 70, 290);
  const lower = block('lower', 200, 870, 300, 600);
  assert.deepEqual(readingOrder([lower, upper]), [upper, lower]);
});

test('inserts a missing paragraph in its column and preserves edited blocks', () => {
  const first = { ...block('first', 65, 450, 100, 210), text: 'Texto corrigido à mão' };
  const third = { ...block('third', 65, 450, 420, 530), text: 'Terceiro parágrafo' };
  const right = { ...block('right', 530, 940, 130, 590), text: 'Outra coluna' };
  const missing = { ...block('second', 65, 450, 250, 380), text: 'Segundo parágrafo' };
  const existing = [first, third, right];
  const inserted = insertBlocksInReadingOrder(existing, [missing]);
  assert.deepEqual(inserted, [first, missing, third, right]);
  assert.equal(inserted[0], first);
  assert.deepEqual(existing, [first, third, right]);
});

test('orders three independent columns beneath a full-width heading', () => {
  const blocks = [
    block('col3-b', 690, 950, 380, 600),
    block('col2-a', 370, 630, 180, 320),
    block('title', 50, 950, 50, 120),
    block('col1-b', 50, 310, 380, 600),
    block('col3-a', 690, 950, 180, 320),
    block('col1-a', 50, 310, 180, 320),
    block('col2-b', 370, 630, 380, 600),
  ];
  assert.deepEqual(readingOrder(blocks).map(({ id }) => id), [
    'title', 'col1-a', 'col1-b', 'col2-a', 'col2-b', 'col3-a', 'col3-b',
  ]);
});

test('replaces only the targeted block with mapped OCR results in reading order', () => {
  const base = {
    role: 'body' as const, fontKey: 'eb-garamond' as const, fontWeight: 'normal' as const,
    fontStyle: 'normal' as const, alignment: 'left' as const, fontSizePt: 11,
    colorHex: '#1A1817', confidence: 90,
  };
  const b1 = { ...base, id: 'b1', xmin: 60, xmax: 460, ymin: 80, ymax: 200, text: 'Primeiro bloco' };
  const b2 = { ...base, id: 'b2', xmin: 60, xmax: 460, ymin: 240, ymax: 380, text: 't\nhe' };
  const b3 = { ...base, id: 'b3', xmin: 540, xmax: 940, ymin: 80, ymax: 380, text: 'Coluna direita' };
  const updated = replaceBlockWithOcr(
    [b1, b2, b3],
    'b2',
    [{ ...base, id: 'ocr-0', xmin: 0, xmax: 1000, ymin: 0, ymax: 1000, text: 'the' }],
    { xmin: 52, xmax: 468, ymin: 234, ymax: 386 },
    'retry',
  );
  assert.deepEqual(updated.map((b) => [b.id, b.text]), [
    ['b1', 'Primeiro bloco'],
    ['b2', 'the'],
    ['b3', 'Coluna direita'],
  ]);
});
