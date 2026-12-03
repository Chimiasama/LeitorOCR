interface Box {
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

// Look for a gutter with text on both sides. Blocks crossing that gutter
// (such as headings) delimit sections whose columns are read independently.
export function readingOrder<T extends Box>(blocks: readonly T[]): T[] {
  const topDown = (a: T, b: T) => a.ymin - b.ymin || a.xmin - b.xmin;
  const ordered = [...blocks].sort(topDown);
  const leftEdge = Math.min(...ordered.map((block) => block.xmin));
  const rightEdge = Math.max(...ordered.map((block) => block.xmax));
  const span = rightEdge - leftEdge;

  let gutter: number | undefined;
  let bestScore = 0;
  for (let x = leftEdge + span * 0.28; x < rightEdge - span * 0.28; x += 5) {
    const left = ordered.filter((block) => block.xmax <= x - 6);
    const right = ordered.filter((block) => block.xmin >= x + 6);
    if (!left.length || !right.length) continue;
    const leftBottom = Math.max(...left.map((block) => block.ymax));
    const rightBottom = Math.max(...right.map((block) => block.ymax));
    const overlap = Math.min(leftBottom, rightBottom) - Math.max(left[0].ymin, right[0].ymin);
    if (overlap <= 0) continue;
    const crossing = ordered.length - left.length - right.length;
    const score = Math.min(left.length, right.length) * 4 - crossing
      - Math.abs(x - (leftEdge + span / 2)) / span;
    if (score > bestScore) {
      bestScore = score;
      gutter = x;
    }
  }

  if (gutter === undefined) return ordered;
  const split = gutter;
  const result: T[] = [];
  let section: T[] = [];

  function appendColumns() {
    result.push(...section.filter((block) => block.xmax <= split));
    result.push(...section.filter((block) => block.xmin >= split));
    section = [];
  }

  for (const block of ordered) {
    if (block.xmin < split && block.xmax > split) {
      appendColumns();
      result.push(block);
    } else {
      section.push(block);
    }
  }
  appendColumns();
  return result;
}
