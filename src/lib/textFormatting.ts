import type { TextBlock, TextEffect, TextEffects, TextFormatRange } from '../types/ocr';

export function blockEffects(block: TextBlock): TextEffects {
  return {
    bold: block.fontWeight === 'bold', italic: block.fontStyle === 'italic',
    underline: !!block.underline, strikethrough: !!block.strikethrough,
  };
}

function boundaries(block: TextBlock, extra: number[] = []) {
  return [...new Set([0, block.text.length, ...extra, ...(block.formats ?? []).flatMap(({ start, end }) => [start, end])])]
    .filter((offset) => Number.isInteger(offset) && offset >= 0 && offset <= block.text.length)
    .sort((a, b) => a - b);
}

function effectsAt(block: TextBlock, offset: number) {
  return (block.formats ?? []).find(({ start, end }) => start <= offset && offset < end)?.effects;
}

export function styledText(block: TextBlock, extra: number[] = []) {
  const stops = boundaries(block, extra);
  const base = blockEffects(block);
  return stops.slice(0, -1).map((start, index) => {
    const end = stops[index + 1];
    return { start, end, text: block.text.slice(start, end), effects: { ...base, ...effectsAt(block, start) } };
  });
}

export function selectionHasEffect(block: TextBlock, start: number, end: number, effect: TextEffect) {
  return styledText(block, [start, end]).filter((part) => part.start >= start && part.end <= end)
    .every((part) => part.effects[effect]);
}

export function formatSelection(block: TextBlock, start: number, end: number, effect: TextEffect): TextFormatRange[] {
  const value = !selectionHasEffect(block, start, end, effect);
  const stops = boundaries(block, [start, end]);
  return stops.slice(0, -1).flatMap((from, index) => {
    const to = stops[index + 1];
    const effects = effectsAt(block, from);
    if (from >= start && to <= end) return [{ start: from, end: to, effects: { ...effects, [effect]: value } }];
    return effects ? [{ start: from, end: to, effects }] : [];
  });
}

export function formatsAfterEdit(block: TextBlock, text: string): TextFormatRange[] | undefined {
  if (!block.formats?.length || text === block.text) return block.formats;
  let start = 0;
  while (start < text.length && start < block.text.length && text[start] === block.text[start]) start++;
  let oldEnd = block.text.length;
  let newEnd = text.length;
  while (oldEnd > start && newEnd > start && block.text[oldEnd - 1] === text[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const delta = newEnd - oldEnd;
  return block.formats.flatMap((range) => {
    if (range.end <= start) return [range];
    if (range.start >= oldEnd) return [{ ...range, start: range.start + delta, end: range.end + delta }];
    if (range.start <= start && range.end >= oldEnd) return [{ ...range, end: range.end + delta }].filter(({ start, end }) => end > start);
    const retained = [];
    if (range.start < start) retained.push({ ...range, end: start });
    if (range.end > oldEnd) retained.push({ ...range, start: newEnd, end: range.end + delta });
    return retained;
  });
}
