import assert from 'node:assert/strict';
import test from 'node:test';
import { readingOrder } from '../src/lib/readingOrder';
import { insertBlocksInReadingOrder } from '../src/lib/mergeOcrRegion';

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
