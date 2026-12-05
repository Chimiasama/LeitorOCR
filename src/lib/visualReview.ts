import type { NormalizedBox, TextBlock } from '../types/ocr';

const comparable = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim();

function overlap(a: NormalizedBox, b: NormalizedBox) {
  const width = Math.min(a.xmax - a.xmin, b.xmax - b.xmin);
  const height = Math.min(a.ymax - a.ymin, b.ymax - b.ymin);
  if (width <= 0 || height <= 0) return 0;
  const x = (Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin)) / width;
  const intersection = Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin);
  const y = intersection / Math.max(a.ymax - a.ymin, b.ymax - b.ymin);
  return x >= 0.55 && y >= 0.55 ? x * y : 0;
}

export function compareVisualLine(candidate: TextBlock, blocks: TextBlock[]) {
  const text = comparable(candidate.text);
  let match: { block: TextBlock; lineIndex?: number; text: string } | undefined;
  let best = 0;
  for (const block of blocks) {
    const lines = block.lines?.length ? block.lines : [block];
    for (const [index, line] of lines.entries()) {
      const score = overlap(candidate, line);
      if (score && comparable(line.text) === text) return { same: true, match: undefined };
      if (score <= best) continue;
      best = score;
      match = { block, lineIndex: block.lines?.length ? index : undefined, text: line.text };
    }
  }
  return { same: false, match };
}

export function locateVisualIssue(blocks: TextBlock[], quote: string): NormalizedBox | undefined {
  const phrase = comparable(quote).toLocaleLowerCase();
  if (!phrase) return;
  const contains = (text: string) => comparable(text).toLocaleLowerCase().includes(phrase);
  const matches = blocks.filter((block) => contains(block.text) || block.lines?.some((line) => contains(line.text)));
  if (matches.length !== 1) return;
  const block = matches[0];
  const exactLine = block.lines?.filter((line) => contains(line.text));
  const line = exactLine?.length === 1 ? exactLine[0] : block;
  const padY = Math.max(9, Math.min(28, (line.ymax - line.ymin) * 0.75));
  return {
    xmin: Math.max(0, block.xmin - 24), xmax: Math.min(1000, block.xmax + 24),
    ymin: Math.max(0, line.ymin - padY), ymax: Math.min(1000, line.ymax + padY),
  };
}
