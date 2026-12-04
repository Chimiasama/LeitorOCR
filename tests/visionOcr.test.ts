import test from 'node:test';
import assert from 'node:assert/strict';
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
