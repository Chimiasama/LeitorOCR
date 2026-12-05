import type { NormalizedBox, TextBlock } from '../types/ocr';
import { readingOrder } from './readingOrder';

export function pageCoordinates(box: NormalizedBox, region: NormalizedBox): NormalizedBox {
  const width = (region.xmax - region.xmin) / 1000;
  const height = (region.ymax - region.ymin) / 1000;
  return {
    xmin: region.xmin + box.xmin * width,
    xmax: region.xmin + box.xmax * width,
    ymin: region.ymin + box.ymin * height,
    ymax: region.ymin + box.ymax * height,
  };
}

function sameLine(a: NormalizedBox, b: NormalizedBox) {
  const x = Math.min(a.xmax, b.xmax) - Math.max(a.xmin, b.xmin);
  const y = Math.min(a.ymax, b.ymax) - Math.max(a.ymin, b.ymin);
  return x > 0.65 * Math.min(a.xmax - a.xmin, b.xmax - b.xmin) &&
    y > 0.6 * Math.min(a.ymax - a.ymin, b.ymax - b.ymin);
}

export function mergeOcrRegion(
  existing: TextBlock[],
  recognized: TextBlock[],
  region: NormalizedBox,
  id: string,
): TextBlock[] {
  const additions: TextBlock[] = recognized.flatMap((block, index) => {
    const lines = (block.lines ?? [{ ...block, text: block.text }])
      .map((line) => ({ ...line, ...pageCoordinates(line, region) }))
      .filter((line) => !existing.some((previous) => previous.lines?.length
        ? previous.lines.some((oldLine) => sameLine(oldLine, line))
        : previous.text.includes(line.text) && sameLine(previous, line)));
    if (!lines.length) return [];
    return [{
      ...block,
      id: `${id}-${index}`,
      lines,
      text: lines.map((line) => line.text).join(' '),
      xmin: Math.min(...lines.map((line) => line.xmin)),
      xmax: Math.max(...lines.map((line) => line.xmax)),
      ymin: Math.min(...lines.map((line) => line.ymin)),
      ymax: Math.max(...lines.map((line) => line.ymax)),
    }];
  });

  return insertBlocksInReadingOrder(existing, additions);
}

export function insertBlocksInReadingOrder<T extends NormalizedBox>(existing: T[], additions: T[]): T[] {
  const result = [...existing];
  const order = readingOrder([...existing, ...additions]);
  for (const [index, block] of order.entries()) {
    if (!additions.includes(block)) continue;
    const successor = order.slice(index + 1).find((candidate) => result.includes(candidate));
    if (successor) result.splice(result.indexOf(successor), 0, block);
    else result.push(block);
  }
  return result;
}

export function replaceBlockWithOcr(
  existing: TextBlock[],
  targetBlockId: string,
  recognized: TextBlock[],
  region: NormalizedBox,
  idPrefix: string,
): TextBlock[] {
  const mapped: TextBlock[] = recognized.map((block, index) => {
    const lines = block.lines?.map((line) => ({ ...line, ...pageCoordinates(line, region) }));
    const coords = pageCoordinates(block, region);
    return {
      ...block,
      id: index === 0 ? targetBlockId : `${idPrefix}-${index}`,
      ...coords,
      lines,
    };
  });
  if (!mapped.length) return existing;
  const remaining = existing.filter((b) => b.id !== targetBlockId);
  return insertBlocksInReadingOrder(remaining, mapped);
}
