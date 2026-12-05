interface Box {
  xmin: number;
  xmax: number;
  ymin: number;
  ymax: number;
}

// Recursively look for vertical gutters with text on both sides (handles 2, 3+ columns and sidebars).
// Blocks crossing a gutter (such as headings or banners) delimit sections whose columns are read independently.
export function readingOrder<T extends Box>(blocks: readonly T[]): T[] {
  if (blocks.length <= 1) return [...blocks];
  const topDown = (a: T, b: T) => a.ymin - b.ymin || a.xmin - b.xmin;
  const ordered = [...blocks].sort(topDown);
  const leftEdge = Math.min(...ordered.map((block) => block.xmin));
  const rightEdge = Math.max(...ordered.map((block) => block.xmax));
  const span = rightEdge - leftEdge;
  if (span <= 20) return ordered;

  let gutter: number | undefined;
  let bestScore = 0;
  // Scan slightly wider range [0.18, 0.82] so 3-column layouts (cut near ~33% or ~66%) are discovered reliably
  const minX = leftEdge + Math.max(24, span * 0.18);
  const maxX = rightEdge - Math.max(24, span * 0.18);
  for (let x = minX; x < maxX; x += 5) {
    const left = ordered.filter((block) => block.xmax <= x - 6);
    const right = ordered.filter((block) => block.xmin >= x + 6);
    if (!left.length || !right.length) continue;
    const leftTop = Math.min(...left.map((block) => block.ymin));
    const rightTop = Math.min(...right.map((block) => block.ymin));
    const leftBottom = Math.max(...left.map((block) => block.ymax));
    const rightBottom = Math.max(...right.map((block) => block.ymax));
    const overlap = Math.min(leftBottom, rightBottom) - Math.max(leftTop, rightTop);
    if (overlap <= 0) continue;
    const crossing = ordered.length - left.length - right.length;
    const score = Math.min(left.length, right.length) * 4 - crossing
      - Math.abs(x - (leftEdge + span / 2)) / span * 0.25;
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
    if (!section.length) return;
    const leftCol = section.filter((block) => block.xmax <= split);
    const rightCol = section.filter((block) => block.xmin >= split);
    result.push(...readingOrder(leftCol));
    result.push(...readingOrder(rightCol));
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
