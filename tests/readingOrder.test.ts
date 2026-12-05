import assert from 'node:assert/strict';
import test from 'node:test';
import { readingOrder } from '../src/lib/readingOrder';
import { insertBlocksInReadingOrder, applyBlockTextReread } from '../src/lib/mergeOcrRegion';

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

test('applies a block reread without changing adjacent blocks, layout or formatting', () => {
  const base = {
    role: 'body' as const, fontKey: 'eb-garamond' as const, fontWeight: 'bold' as const,
    fontStyle: 'normal' as const, alignment: 'left' as const, fontSizePt: 11,
    colorHex: '#1A1817', confidence: 90,
  };
  const left = { ...base, id: 'left', xmin: 60, xmax: 460, ymin: 240, ymax: 380, text: 'Fúria garra',
    formats: [{ start: 0, end: 5, effects: { italic: true } }] };
  const right = { ...base, id: 'right', xmin: 540, xmax: 940, ymin: 80, ymax: 380, text: 'Coluna direita' };
  const [updated, untouched] = applyBlockTextReread([left, right], left, 'Fúria voltou.');
  assert.equal(untouched, right);
  assert.equal(updated.xmin, left.xmin);
  assert.equal(updated.ymax, left.ymax);
  assert.equal(updated.fontWeight, 'bold');
  assert.deepEqual(updated.formats, left.formats);
  assert.equal(updated.text, 'Fúria voltou.');
  assert.equal(applyBlockTextReread([left], { ...left }, 'stale')[0], left);
});
