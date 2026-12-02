import type { TextBlock } from '../types/ocr';

/**
 * Normalizes OCR text block bounding boxes (0..1000 scale) so:
 * 1. No block extends outside page margins (12..988).
 * 2. Adjacent blocks that share horizontal territory never overlap vertically
 *    (preventing text lines or index rows from colliding or hiding each other).
 */
export function normalizeTextBlocksLayout(blocks: TextBlock[]): TextBlock[] {
  if (blocks.length === 0) return [];

  // Clone and clamp bounds strictly inside safe page margins
  const clamped = blocks.map((b) => {
    const xmin = Math.max(12, Math.min(960, Math.round(b.xmin)));
    const xmax = Math.max(xmin + 16, Math.min(988, Math.round(b.xmax)));
    const ymin = Math.max(10, Math.min(975, Math.round(b.ymin)));
    const ymax = Math.max(ymin + 12, Math.min(990, Math.round(b.ymax)));
    return { ...b, xmin, xmax, ymin, ymax };
  });

  // Sort top-to-bottom, then left-to-right
  clamped.sort((a, b) => {
    if (Math.abs(a.ymin - b.ymin) > 8) return a.ymin - b.ymin;
    return a.xmin - b.xmin;
  });

  // Resolve vertical overlaps between horizontally overlapping blocks
  for (let i = 0; i < clamped.length; i++) {
    const prev = clamped[i];
    for (let j = i + 1; j < clamped.length; j++) {
      const curr = clamped[j];
      // Early exit if curr starts well below prev
      if (curr.ymin >= prev.ymax) continue;

      // Check horizontal overlap
      const overlapX = Math.min(prev.xmax, curr.xmax) - Math.max(prev.xmin, curr.xmin);
      const minW = Math.min(prev.xmax - prev.xmin, curr.xmax - curr.xmin);
      if (overlapX > Math.max(8, minW * 0.15)) {
        // Two vertically adjacent blocks overlap! Split cleanly at midpoint or push curr down slightly
        const overlapY = prev.ymax - curr.ymin;
        if (overlapY > 0 && overlapY < 45) {
          const mid = Math.round((prev.ymax + curr.ymin) / 2);
          prev.ymax = Math.max(prev.ymin + 10, mid - 1);
          curr.ymin = Math.min(curr.ymax - 10, mid + 1);
        } else if (overlapY >= 45) {
          // Larger overlap (e.g. tight list/index items): push curr below prev if room allows
          const desiredMin = prev.ymax + 2;
          if (desiredMin < curr.ymax - 8) {
            curr.ymin = desiredMin;
          }
        }
      }
    }
  }

  return clamped;
}

/**
 * Normalizes long dot leaders or excessive spaces in index/TOC lines
 * so lines fit naturally inside their column width without spilling off the page.
 */
export function cleanIndexLeaders(text: string): string {
  return text
    .replace(/\.{6,}/g, ' ...... ')
    .replace(/_{6,}/g, ' ______ ')
    .replace(/[ \t]{4,}/g, '   ');
}
