import type { TextBlock } from '../types/ocr';

export function needsCropComparison(blocks: TextBlock[]) {
  return blocks.some(({ text, confidence }) => {
    const words = text.match(/\p{L}+/gu) ?? [];
    const straySymbols = /\p{L}[@#|�]+\p{L}|�|\p{L}\d+\p{L}/u.test(text);
    const fragmented = words.length >= 4 && words.filter((word) => word.length === 1).length * 2 >= words.length &&
      !/\b(?:[A-Z]\.){2,}/u.test(text);
    return (Number.isFinite(confidence) && confidence < 65) || straySymbols || fragmented;
  });
}
