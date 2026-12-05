import test from 'node:test';
import assert from 'node:assert/strict';
import { needsCropComparison } from '../src/lib/cropQuality';
import { attenuateWatermark } from '../src/lib/watermark';
import { compareWatermarkReadings } from '../src/lib/visualReview';
import { parseVisionOutput } from '../src/lib/visionOcr';

const parse = (output: string) => parseVisionOutput(output, 800, 'eb-garamond');

test('visual OCR keeps the returned reading order and normalized boxes', () => {
  const result = parse('JSON\n{"kind":"text","blocks":[{"bbox":[500,10,950,70],"text":"Lobos no Rebanho"},{"bbox":[200,100,850,170],"text":"O lobo corre."}]}');
  assert.equal(result.kind, 'text');
  assert.deepEqual(result.blocks.map((block) => [block.text, block.xmin, block.ymin]), [
    ['Lobos no Rebanho', 500, 10], ['O lobo corre.', 200, 100],
  ]);
});

test('visual OCR distinguishes artwork with a folio from an empty page', () => {
  const image = parse('{"kind":"image","blocks":[{"bbox":[900,940,960,970],"text":"42"}]}');
  assert.equal(image.kind, 'image');
  assert.equal(image.blocks[0].text, '42');
  assert.deepEqual(parse('{"kind":"blank","blocks":[]}'), { kind: 'blank', blocks: [] });
  assert.equal(parse('{"kind":"image","blocks":[{"bbox":[30,40,600,80],"text":"Título visível"}]}').kind, 'text');
});

test('visual OCR surfaces incomplete results and invalid coordinates for review', () => {
  assert.throws(() => parse('{"kind":"text","blocks":['), /incompleta/);
  assert.throws(() => parse('{"kind":"text","blocks":[{"bbox":[10,10,1100,100],"text":"abc"}]}'), /inválida/);
  assert.throws(() => parse('{"kind":"text","blocks":[]}'), /não localizou/);
});

test('visual OCR accepts Qwen bounding-box arrays and empty image transcriptions', () => {
  const result = parse('```json\n[{"bbox_2d":[10,20,400,120],"text":"Lobos no Rebanho"}]\n```');
  assert.equal(result.blocks[0].text, 'Lobos no Rebanho');
  assert.deepEqual(parse('[]'), { kind: 'image', blocks: [] });
  assert.equal(parse('[{"bbox_2d":[900,930,970,980],"text":"42"}]').kind, 'image');
});

test('review matches individual lines without overwriting a neighboring column', async () => {
  const { compareVisualLine } = await import('../src/lib/visualReview');
  const result = parse('[{"bbox_2d":[22,40,440,60],"text":"Linha corrigida"}]');
  const candidate = result.blocks[0];
  const right = { ...candidate, xmin: 550, xmax: 940 };
  assert.equal(compareVisualLine(candidate, [right]).match, undefined);
  const paragraph = {
    ...candidate, text: 'Linha anterior Linha errada', ymin: 15,
    lines: [
      { ...candidate, text: 'Linha anterior', ymin: 15, ymax: 35 },
      { ...candidate, text: 'Linha errada' },
    ],
  };
  assert.equal(compareVisualLine(candidate, [paragraph]).match?.lineIndex, 1);
  assert.equal(compareVisualLine(candidate, [candidate]).same, true);
});


test('watermark comparison pairs only overlapping lines and preserves conflicting readings', () => {
  const original = parse('[{"bbox_2d":[100,50,450,95],"text":"Garau"},{"bbox_2d":[550,50,950,95],"text":"Só no original"}]').blocks;
  const filtered = parse('[{"bbox_2d":[100,52,450,94],"text":"Garou"},{"bbox_2d":[100,120,450,165],"text":"Linha recuperada"}]').blocks;
  const candidates = compareWatermarkReadings(original, filtered);
  const conflict = candidates.find(({ text }) => text === 'Garou');
  assert.deepEqual(conflict?.comparison, { source: 'filtered', originalText: 'Garau' });
  assert.equal(candidates.find(({ text }) => text === 'Só no original')?.comparison?.source, 'original');
  assert.equal(candidates.find(({ text }) => text === 'Linha recuperada')?.comparison?.source, 'filtered');
  assert.equal(compareWatermarkReadings(filtered, filtered)[0].comparison?.source, 'both');
});

test('watermark processing brightens warm backgrounds and retains dark neutral ink', () => {
  const pixels = new Uint8ClampedArray([150, 110, 105, 255, 70, 69, 67, 255, 235, 233, 229, 255]);
  attenuateWatermark(pixels);
  assert.ok(pixels[0] > 175);
  assert.ok(pixels[4] < 55);
  assert.equal(pixels[8], 255);
  assert.equal(pixels[3], 255);
});

test('watermark processing removes neutral-gray watermarks while preserving dark glyph strokes', () => {
  const width = 48;
  const height = 48;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inWatermark = x >= 10 && x <= 38 && y >= 10 && y <= 38;
      const isInk = x >= 20 && x <= 23 && y >= 16 && y <= 32;
      const val = isInk ? 24 : inWatermark ? 148 : 250;
      pixels[idx] = val;
      pixels[idx + 1] = val;
      pixels[idx + 2] = val;
      pixels[idx + 3] = 255;
    }
  }
  attenuateWatermark(pixels, width, height);
  const watermarkOnlyIdx = (14 * width + 14) * 4;
  const inkStrokeIdx = (24 * width + 21) * 4;
  assert.ok(pixels[watermarkOnlyIdx] >= 225, `Expected watermark pixel lifted, got ${pixels[watermarkOnlyIdx]}`);
  assert.ok(pixels[inkStrokeIdx] <= 70, `Expected dark ink retained, got ${pixels[inkStrokeIdx]}`);
});

test('watermark comparison pairs slightly shifted lines without duplicating suggestions', () => {
  const original = parse('[{"bbox_2d":[100,50,450,95],"text":"A sombra cai"}]').blocks;
  const filtered = parse('[{"bbox_2d":[135,54,485,96],"text":"A sombra cai."}]').blocks;
  const candidates = compareWatermarkReadings(original, filtered);
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].comparison, { source: 'filtered', originalText: 'A sombra cai' });
});

test('crop quality triggers a comparison for corrupted or low-confidence nonempty OCR', () => {
  const [block] = parse('[{"bbox_2d":[100,50,450,95],"text":"Garou e Fúria"}]').blocks;
  assert.equal(needsCropComparison([{ ...block, confidence: 92 }]), false);
  assert.equal(needsCropComparison([{ ...block, confidence: 62 }]), true);
  assert.equal(needsCropComparison([{ ...block, confidence: 92, text: 'C jdh T Yu' }]), true);
  assert.equal(needsCropComparison([{ ...block, confidence: 92, text: 'r#ns na floresta' }]), true);
});
