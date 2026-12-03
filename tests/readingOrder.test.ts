import assert from 'node:assert/strict';
import test from 'node:test';
import { readingOrder } from '../src/lib/readingOrder';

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
