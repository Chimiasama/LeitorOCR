import React, { useEffect, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bold,
  Columns2,
  Eye,
  EyeOff,
  FileEdit,
  Image as ImageIcon,
  Italic,
  Lasso,
  Loader2,
  Merge,
  Minus,
  MousePointer,
  Plus,
  RefreshCw,
  RotateCcw,
  ScanText,
  Square,
  Sparkles,
  Strikethrough,
  Underline,
  Undo2,
  Trash2,
  Type as TypeIcon,
  WrapText,
  Zap,
} from 'lucide-react';
import { FONT_CATALOG, FONT_MAP, resolveFontKey } from '../lib/fontCatalog';
import { blockEffects, formatSelection, selectionHasEffect, styledText } from '../lib/textFormatting';
import { CroppedIllustration } from './CroppedIllustration';
import type { FontKey, IllustrationRegion, NormalizedBox, OcrSelection, PageOcrResult, TextBlock, TextEffect } from '../types/ocr';

export type InspectorView = 'split' | 'word-doc' | 'text-blocks';

interface CropReadResult {
  added: number;
  duplicates: number;
  suggested?: number;
  failed: { selection: OcrSelection; message: string }[];
}

interface PageInspectorProps {
  headerAction?: React.ReactNode;
  translation?: {
    toolbar: React.ReactNode;
    sources: Record<string, string>;
    changed: ReadonlySet<string>;
    onAcceptSource: (id: string) => void;
  };
  viewMode: InspectorView;
  setViewMode: (view: InspectorView) => void;
  previousPage?: number;
  nextPage?: number;
  errorsOnly: boolean;
  onSelectPage: (pageNumber: number) => void;
  page: PageOcrResult;
  queueBusy: boolean;
  globalFontOverride: FontKey | 'auto';
  onUpdateTextBlock: (pageNumber: number, blockId: string, patch: Partial<TextBlock>, typing?: boolean) => void;
  onEndTextEdit?: () => void;
  undoCount?: number;
  onUndo?: () => void;
  onStartPendingOcr?: () => void;
  onAddTextBlock?: (pageNumber: number, block: TextBlock) => void;
  onDeleteTextBlock?: (pageNumber: number, blockId: string) => void;
  onReplacePageBlocks: (pageNumber: number, blocks: TextBlock[]) => void;
  onMarkImagePage?: (pageNumber: number) => void;
  onAddIllustration?: (pageNumber: number, ill: IllustrationRegion) => void;
  onDeleteIllustration?: (pageNumber: number, illId: string) => void;
  onToggleReview?: () => void;
  onReadVisualRegions?: (pageNumber: number, selections: OcrSelection[], textOverImage?: boolean) => Promise<CropReadResult>;
  onReviewPageWithAi?: (pageNumber: number, removeWatermark?: boolean) => Promise<void>;
  onReprocessBlock?: (pageNumber: number, blockId: string, options: { engine: 'tesseract' | 'vision'; removeWatermark?: boolean }) => Promise<{ base: TextBlock; text: string }>;
  onApplyBlockReread?: (pageNumber: number, block: TextBlock, text: string) => boolean;
  aiAvailable?: boolean;
  onOcrCropRegions?: (pageNumber: number, selections: OcrSelection[], removeWatermark?: boolean) => Promise<CropReadResult>;
  onReprocessPage?: (pageNumber: number) => void;
  onHeavyReprocessPage?: (pageNumber: number) => void;
  onToggleExcludePage?: (pageNumber: number) => void;
}

type PointerTool = 'inspect' | 'rect' | 'lasso';

function boxStyle({ xmin, xmax, ymin, ymax }: NormalizedBox): React.CSSProperties {
  return { left: `${xmin / 10}%`, top: `${ymin / 10}%`, width: `${(xmax - xmin) / 10}%`, height: `${(ymax - ymin) / 10}%` };
}

const resizeHandles = [
  ['nw', 'canto superior esquerdo', 'left-0 top-0 cursor-nwse-resize'],
  ['n', 'borda superior', 'left-1/2 top-0 cursor-ns-resize'],
  ['ne', 'canto superior direito', 'left-full top-0 cursor-nesw-resize'],
  ['e', 'borda direita', 'left-full top-1/2 cursor-ew-resize'],
  ['se', 'canto inferior direito', 'left-full top-full cursor-nwse-resize'],
  ['s', 'borda inferior', 'left-1/2 top-full cursor-ns-resize'],
  ['sw', 'canto inferior esquerdo', 'left-0 top-full cursor-nesw-resize'],
  ['w', 'borda esquerda', 'left-0 top-1/2 cursor-ew-resize'],
] as const;

type BoxHandle = 'move' | (typeof resizeHandles)[number][0];

function dragBox(box: NormalizedBox, handle: BoxHandle, dx: number, dy: number): NormalizedBox {
  const { xmin, xmax, ymin, ymax } = box;
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  if (handle === 'move') {
    const x = clamp(dx, -xmin, 1000 - xmax);
    const y = clamp(dy, -ymin, 1000 - ymax);
    return { xmin: xmin + x, xmax: xmax + x, ymin: ymin + y, ymax: ymax + y };
  }
  const width = Math.min(10, xmax - xmin);
  const height = Math.min(10, ymax - ymin);
  return {
    xmin: handle.includes('w') ? clamp(xmin + dx, 0, xmax - width) : xmin,
    xmax: handle.includes('e') ? clamp(xmax + dx, xmin + width, 1000) : xmax,
    ymin: handle.includes('n') ? clamp(ymin + dy, 0, ymax - height) : ymin,
    ymax: handle.includes('s') ? clamp(ymax + dy, ymin + height, 1000) : ymax,
  };
}

function renderStyledText(block: TextBlock) {
  return styledText(block).map(({ start, text, effects }) => <span key={start} style={{
    fontWeight: effects.bold ? 'bold' : 'normal',
    fontStyle: effects.italic ? 'italic' : 'normal',
    textDecoration: [effects.underline && 'underline', effects.strikethrough && 'line-through'].filter(Boolean).join(' '),
  }}>{text}</span>);
}

export const PageInspector: React.FC<PageInspectorProps> = ({
  page,
  headerAction,
  translation,
  viewMode,
  setViewMode,
  previousPage,
  nextPage,
  errorsOnly,
  onSelectPage,
  queueBusy,
  globalFontOverride,
  onUpdateTextBlock,
  onEndTextEdit,
  undoCount = 0,
  onUndo,
  onStartPendingOcr,
  onAddTextBlock,
  onDeleteTextBlock,
  onReplacePageBlocks,
  onMarkImagePage,
  onAddIllustration,
  onDeleteIllustration,
  onOcrCropRegions,
  onReadVisualRegions,
  onReviewPageWithAi,
  onReprocessBlock,
  onApplyBlockReread,
  aiAvailable = false,
  onToggleReview,
  onReprocessPage,
  onHeavyReprocessPage,
  onToggleExcludePage,
}) => {
  const [showOverlayBoxes, setShowOverlayBoxes] = useState(true);
  const [showPageText, setShowPageText] = useState(false);
  const blockDrag = useRef<{
    block: TextBlock; handle: BoxHandle; pointerId: number; x: number; y: number; width: number; height: number;
  } | null>(null);
  const [draftBox, setDraftBox] = useState<{ id: string; box: NormalizedBox } | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [pointerTool, setPointerTool] = useState<PointerTool>('inspect');

  // Word-style whole-page editor & column layout state
  const [wordDraftText, setWordDraftText] = useState('');
  const appliedWordDraft = useRef('');
  const [wordColumns, setWordColumns] = useState<1 | 2 | 3>(1);
  const [wordFontKey, setWordFontKey] = useState<FontKey>(resolveFontKey(page.dominantFontFamily));
  const [wordFontSizePt, setWordFontSizePt] = useState<number>(11);
  const [wordAlignment, setWordAlignment] = useState<'left' | 'center' | 'right' | 'justify'>('left');
  const [wordAppliedNotice, setWordAppliedNotice] = useState(false);

  // Sync Word editor buffer when switching pages or finishing OCR
  useEffect(() => {
    const ordered = page.textBlocks;
    appliedWordDraft.current = ordered.map((b) => b.text).join('\n\n');
    setWordDraftText(appliedWordDraft.current);
    setWordFontKey(resolveFontKey(page.dominantFontFamily));
    setSelectedBlockId(null);
    setWordAppliedNotice(false);
  }, [page.pageNumber, page.status, page.dominantFontFamily]);

  // Touch / pointer selection state (normalized 0..1000)
  const scanContainerRef = useRef<HTMLDivElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [lassoPoints, setLassoPoints] = useState<Array<{ x: number; y: number }>>([]);
  const [selections, setSelections] = useState<OcrSelection[]>([]);
  const [drawnBox, setDrawnBox] = useState<NormalizedBox | null>(null);
  const [cropNotice, setCropNotice] = useState<{ message: string; error: boolean } | null>(null);
  const [textSelection, setTextSelection] = useState<{ id: string; start: number; end: number }>();
  const selectionFor = (block: TextBlock) => textSelection?.id === block.id && textSelection.end > textSelection.start &&
    textSelection.end <= block.text.length ? textSelection : undefined;
  const rememberSelection = (id: string, field: HTMLTextAreaElement) => {
    setTextSelection({ id, start: field.selectionStart, end: field.selectionEnd });
  };
  const toggleEffect = (block: TextBlock, effect: TextEffect) => {
    const field = document.getElementById(`ocr-editor-${block.id}`);
    if (field instanceof HTMLTextAreaElement && field.selectionEnd > field.selectionStart) {
      const { selectionStart, selectionEnd } = field;
      rememberSelection(block.id, field);
      onUpdateTextBlock(page.pageNumber, block.id, { formats: formatSelection(block, selectionStart, selectionEnd, effect) });
      return;
    }
    const enabled = !blockEffects(block)[effect];
    const patch: Partial<TextBlock> = effect === 'bold' ? { fontWeight: enabled ? 'bold' : 'normal' }
      : effect === 'italic' ? { fontStyle: enabled ? 'italic' : 'normal' } : { [effect]: enabled };
    const formats = block.formats?.flatMap((range) => {
      const effects = { ...range.effects };
      delete effects[effect];
      return Object.keys(effects).length ? [{ ...range, effects }] : [];
    });
    onUpdateTextBlock(page.pageNumber, block.id, { ...patch, formats });
  };

  const [isReadingCrop, setIsReadingCrop] = useState(false);
  const [blockReread, setBlockReread] = useState<{ base: TextBlock; text: string }>();
  const [isReprocessingBlock, setIsReprocessingBlock] = useState(false);

  const normalizedBlocks = page.textBlocks;
  const moveBlock = (index: number, direction: -1 | 1) => {
    const neighbor = index + direction;
    if (neighbor < 0 || neighbor >= page.textBlocks.length) return;
    const reordered = [...page.textBlocks];
    [reordered[index], reordered[neighbor]] = [reordered[neighbor], reordered[index]];
    onReplacePageBlocks(page.pageNumber, reordered);
  };
  const resizeBlock = (block: TextBlock, { xmin, xmax, ymin, ymax }: NormalizedBox) => {
    const scaleX = (xmax - xmin) / Math.max(1, block.xmax - block.xmin);
    const scaleY = (ymax - ymin) / Math.max(1, block.ymax - block.ymin);
    const lines = block.lines?.map((line) => ({
      ...line,
      xmin: xmin + (line.xmin - block.xmin) * scaleX,
      xmax: xmin + (line.xmax - block.xmin) * scaleX,
      ymin: ymin + (line.ymin - block.ymin) * scaleY,
      ymax: ymin + (line.ymax - block.ymin) * scaleY,
    }));
    const sourceBox = block.sourceBox ?? { xmin: block.xmin, xmax: block.xmax, ymin: block.ymin, ymax: block.ymax };
    onUpdateTextBlock(page.pageNumber, block.id, { xmin, xmax, ymin, ymax, lines, sourceBox });
  };
  const placeBlockInColumn = (block: TextBlock, xmin: number, xmax: number) => {
    resizeBlock(block, { ...block, xmin, xmax });
  };
  const selectedBlockIndex = normalizedBlocks.findIndex((b) => b.id === selectedBlockId);
  const selectedBlock = selectedBlockIndex >= 0 ? normalizedBlocks[selectedBlockIndex] : null;
  const nextBlock =
    selectedBlockIndex >= 0 && selectedBlockIndex + 1 < normalizedBlocks.length
      ? normalizedBlocks[selectedBlockIndex + 1]
      : null;

  const avgConfidence =
    page.textBlocks.length > 0
      ? Math.round(
          page.textBlocks.reduce((sum, b) => sum + (b.confidence || 95), 0) / page.textBlocks.length,
        )
      : null;

  const aspectRatio = page.widthPt > 0 && page.heightPt > 0 ? page.widthPt / page.heightPt : 0.707;

  const getNormalizedPoint = (e: React.PointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
    const el = scanContainerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1000, ((e.clientX - rect.left) / rect.width) * 1000));
    const y = Math.max(0, Math.min(1000, ((e.clientY - rect.top) / rect.height) * 1000));
    return { x, y };
  };

  const startBlockDrag = (event: React.PointerEvent<HTMLElement>, block: TextBlock, handle: BoxHandle) => {
    if (event.pointerType !== 'mouse' || event.button !== 0 || !event.isPrimary || queueBusy) return;
    const bounds = scanContainerRef.current?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    blockDrag.current = {
      block, handle, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      width: bounds.width, height: bounds.height,
    };
    setSelectedBlockId(block.id);
  };

  const readBlockDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = blockDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return null;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!draftBox && Math.hypot(dx, dy) < 3) return null;
    return { id: drag.block.id, box: dragBox(drag.block, drag.handle, dx * 1000 / drag.width, dy * 1000 / drag.height) };
  };

  const displayedBox = (block: TextBlock) => draftBox?.id === block.id ? draftBox.box : block;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || pointerTool === 'inspect' || !page.previewImageUrl || queueBusy || isReadingCrop || isDrawing) return;
    const pt = getNormalizedPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDrawing(true);
    setStartPt(pt);
    setDrawnBox(null);
    if (pointerTool === 'lasso') {
      setLassoPoints([pt]);
    } else {
      setLassoPoints([]);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (blockDrag.current?.pointerId === e.pointerId) {
      const next = readBlockDrag(e);
      if (next) setDraftBox(next);
      return;
    }
    if (!e.isPrimary || !isDrawing || !startPt) return;
    const pt = getNormalizedPoint(e);
    if (!pt) return;

    if (pointerTool === 'lasso') {
      setLassoPoints((prev) => {
        const next = [...prev, pt];
        let xmin = 1000;
        let ymin = 1000;
        let xmax = 0;
        let ymax = 0;
        for (const p of next) {
          if (p.x < xmin) xmin = p.x;
          if (p.y < ymin) ymin = p.y;
          if (p.x > xmax) xmax = p.x;
          if (p.y > ymax) ymax = p.y;
        }
        setDrawnBox({
          xmin: Math.round(xmin),
          ymin: Math.round(ymin),
          xmax: Math.round(xmax),
          ymax: Math.round(ymax),
        });
        return next;
      });
    } else {
      setDrawnBox({
        xmin: Math.round(Math.min(startPt.x, pt.x)),
        ymin: Math.round(Math.min(startPt.y, pt.y)),
        xmax: Math.round(Math.max(startPt.x, pt.x)),
        ymax: Math.round(Math.max(startPt.y, pt.y)),
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = blockDrag.current;
    if (drag?.pointerId === e.pointerId) {
      const next = e.type === 'pointerup' && readBlockDrag(e);
      blockDrag.current = null;
      setDraftBox(null);
      const current = normalizedBlocks.find(({ id }) => id === drag.block.id);
      if (next && current && !queueBusy) resizeBlock(current, next.box);
      return;
    }
    if (!e.isPrimary || !isDrawing) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
    setIsDrawing(false);
    setStartPt(null);
    if (e.type !== 'pointercancel' && drawnBox && drawnBox.xmax - drawnBox.xmin >= 12 &&
        drawnBox.ymax - drawnBox.ymin >= 10 && (pointerTool !== 'lasso' || lassoPoints.length >= 3)) {
      setSelections((previous) => [...previous, {
        box: drawnBox,
        polygon: pointerTool === 'lasso' ? lassoPoints : undefined,
      }]);
      setCropNotice(null);
    }
    setDrawnBox(null);
    setLassoPoints([]);
  };

  const clearSelection = () => {
    setSelections([]);
    setDrawnBox(null);
    setLassoPoints([]);
    setCropNotice(null);
  };

  const handleRunCropOcr = async (withAi = false, removeWatermarkOrTextOverImage = false) => {
    const read = withAi ? onReadVisualRegions : onOcrCropRegions;
    if (!selections.length || queueBusy || isReadingCrop || !read) return;
    setCropNotice(null);
    setIsReadingCrop(true);
    try {
      const { added, duplicates, failed, suggested } = await read(page.pageNumber, selections, removeWatermarkOrTextOverImage);
      setSelections(failed.map(({ selection }) => selection));
      if (!failed.length) setPointerTool('inspect');
      const messages = [
        suggested ? 'Leitura incerta. Abra Conferir sugestões para comparar os resultados.' : '',
        withAi && added ? 'Abra Conferir sugestões para revisar as linhas encontradas.' : added === 1 ? 'Trecho adicionado ao texto da página.' : added > 1 ? `${added} trechos adicionados ao texto da página.` : '',
        duplicates ? (duplicates === 1 ? 'Um trecho já estava no texto.' : `${duplicates} trechos já estavam no texto.`) : '',
        failed.length === 1 ? failed[0].message : failed.length > 1 ? `${failed.length} trechos ficaram marcados para tentar novamente.` : '',
      ];
      setCropNotice({ message: messages.filter(Boolean).join(' '), error: failed.length > 0 });
    } catch (error) {
      setCropNotice({ message: error instanceof Error ? error.message : 'Falha ao ler os trechos.', error: true });
    } finally {
      setIsReadingCrop(false);
    }
  };

  const handleRunSingleBlockOcr = async (blockId: string, engine: 'tesseract' | 'vision', removeWatermark = false) => {
    if (!onReprocessBlock || queueBusy || isReadingCrop || isReprocessingBlock) return;
    setCropNotice(null);
    setIsReprocessingBlock(true);
    try {
      const proposal = await onReprocessBlock(page.pageNumber, blockId, { engine, removeWatermark });
      if (!proposal.text || proposal.text === proposal.base.text) {
        setBlockReread(undefined);
        setCropNotice({ message: 'A releitura não encontrou mudança no texto.', error: false });
      } else {
        setBlockReread(proposal);
      }
    } catch (error) {
      setCropNotice({ message: error instanceof Error ? error.message : 'Falha ao reler o bloco.', error: true });
    } finally {
      setIsReprocessingBlock(false);
    }
  };

  const handleRunPageAiReview = async () => {
    if (!onReviewPageWithAi || queueBusy || isReadingCrop) return;
    setCropNotice(null);
    setIsReadingCrop(true);
    try {
      await onReviewPageWithAi(page.pageNumber, false);
      setCropNotice({
        message: 'Leitura visual desta página concluída. Abra "Revisão visual · Conferir sugestões" acima para aplicar.',
        error: false,
      });
    } catch (error) {
      setCropNotice({ message: error instanceof Error ? error.message : 'Falha na leitura visual da página.', error: true });
    } finally {
      setIsReadingCrop(false);
    }
  };

  const selectColumnPreset = (box: NormalizedBox) => {
    if (queueBusy || isDrawing || isReadingCrop) return;
    setViewMode('split');
    setSelections((previous) => [...previous, { box }]);
    setCropNotice(null);
  };

  const handleMarkAsIllustration = () => {
    if (selections.length !== 1) return;
    const ill: IllustrationRegion = {
      id: `ill-manual-${Date.now()}`,
      label: 'Desenho selecionado',
      kind: 'drawing',
      ...selections[0].box,
    };
    onAddIllustration?.(page.pageNumber, ill);
    clearSelection();
    setPointerTool('inspect');
  };

  const handleAddManualBlock = (box?: NormalizedBox) => {
    const targetBox = box ?? { ymin: 120, xmin: 80, ymax: 220, xmax: 920 };
    const newBlock: TextBlock = {
      id: `blk-manual-${Date.now()}`,
      text: '',
      role: 'body',
      fontKey: resolveFontKey(page.dominantFontFamily),
      fontWeight: 'normal',
      fontStyle: 'normal',
      alignment: 'left',
      fontSizePt: 11,
      colorHex: '#1A1817',
      ...targetBox,
      confidence: 100,
    };
    onAddTextBlock?.(page.pageNumber, newBlock);
    setSelectedBlockId(newBlock.id);
    clearSelection();
    setPointerTool('inspect');
  };

  const handleMergeWithNext = () => {
    if (!selectedBlock || !nextBlock) return;
    const mergedText = `${selectedBlock.text.trimEnd()} ${nextBlock.text.trimStart()}`;
    const mergedBox: TextBlock = {
      ...selectedBlock,
      text: mergedText,
      lines: undefined,
      formats: [...styledText(selectedBlock).flatMap(({ start, end, effects }) => {
        const trimmedEnd = Math.min(end, selectedBlock.text.trimEnd().length);
        return start < trimmedEnd ? [{ start, end: trimmedEnd, effects }] : [];
      }), ...styledText(nextBlock).flatMap(({ start, end, effects }) => {
        const trimmedStart = nextBlock.text.length - nextBlock.text.trimStart().length;
        const shift = selectedBlock.text.trimEnd().length + 1 - trimmedStart;
        return end > trimmedStart ? [{ start: Math.max(start, trimmedStart) + shift, end: end + shift, effects }] : [];
      })],
      xmin: Math.min(selectedBlock.xmin, nextBlock.xmin),
      xmax: Math.max(selectedBlock.xmax, nextBlock.xmax),
      ymin: Math.min(selectedBlock.ymin, nextBlock.ymin),
      ymax: Math.max(selectedBlock.ymax, nextBlock.ymax),
    };
    const updated = page.textBlocks
      .filter((b) => b.id !== nextBlock.id)
      .map((b) => (b.id === selectedBlock.id ? mergedBox : b));
    onReplacePageBlocks(page.pageNumber, updated);
  };

  const handleApplyWordColumnLayout = () => {
    const paragraphs = wordDraftText
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);

    if (paragraphs.length === 0) {
      onReplacePageBlocks(page.pageNumber, []);
      setWordAppliedNotice(true);
      return;
    }

    const colMarginX = 55;
    const colGap = 32;
    const usableW = 1000 - colMarginX * 2;
    const colW = Math.floor((usableW - colGap * (wordColumns - 1)) / wordColumns);
    const topY = 65;
    const bottomY = 935;
    const usableH = bottomY - topY;

    const perCol = Math.ceil(paragraphs.length / wordColumns);
    const newBlocks: TextBlock[] = [];

    for (let col = 0; col < wordColumns; col++) {
      const slice = paragraphs.slice(col * perCol, (col + 1) * perCol);
      if (slice.length === 0) continue;

      const xmin = colMarginX + col * (colW + colGap);
      const xmax = xmin + colW;
      const totalChars = slice.reduce((sum, s) => sum + Math.max(40, s.length), 0);
      let cursorY = topY;

      slice.forEach((para, idx) => {
        const share = Math.max(40, para.length) / totalChars;
        const blockH = Math.max(38, Math.round(usableH * share) - 8);
        const ymin = cursorY;
        const ymax = idx === slice.length - 1 ? Math.min(bottomY, Math.max(ymin + 38, cursorY + blockH)) : Math.min(bottomY - 20, ymin + blockH);

        newBlocks.push({
          id: `blk-word-${Date.now()}-${col}-${idx}`,
          text: para,
          role: 'body',
          fontKey: wordFontKey,
          fontWeight: 'normal',
          fontStyle: 'normal',
          alignment: wordAlignment,
          fontSizePt: wordFontSizePt,
          colorHex: '#1A1817',
          ymin,
          xmin,
          ymax,
          xmax,
          confidence: 100,
        });

        cursorY = ymax + 10;
      });
    }

    appliedWordDraft.current = wordDraftText;
    onReplacePageBlocks(page.pageNumber, newBlocks);
    setWordAppliedNotice(true);
    setTimeout(() => setWordAppliedNotice(false), 2500);
  };

  const navigate = (pageNumber?: number) => {
    if (pageNumber === undefined || isDrawing || isReadingCrop) return;
    const draftChanged = wordDraftText !== appliedWordDraft.current;
    if (draftChanged && !window.confirm('O texto do editor ainda não foi aplicado. Trocar de página mesmo assim?')) return;
    if (selections.length && !window.confirm('Há trechos marcados que ainda não foram lidos. Trocar de página mesmo assim?')) return;
    onSelectPage(pageNumber);
  };

  const shortcutsBlocked = queueBusy || isDrawing || isReadingCrop || !!draftBox;
  const undo = () => {
    if (!onUndo || !undoCount || shortcutsBlocked) return;
    if (wordDraftText !== appliedWordDraft.current || selections.length) {
      if (!window.confirm('Há alterações ou marcações em andamento. Desfazer a última edição salva?')) return;
    }
    onUndo();
  };

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || shortcutsBlocked || blockDrag.current) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
      if (event.altKey || event.metaKey) return;

      const key = event.key.toLowerCase();
      if (event.ctrlKey && !event.shiftKey && key === 'z' && undoCount) {
        event.preventDefault();
        undo();
      } else if (!event.ctrlKey && event.shiftKey) {
        if (key === 'q' && page.previewImageUrl) {
          event.preventDefault();
          setViewMode('split');
          setPointerTool(pointerTool === 'rect' ? 'inspect' : 'rect');
        } else if (key === 'r' && onReprocessPage) {
          event.preventDefault();
          onReprocessPage(page.pageNumber);
        } else if (key === 'p' && onStartPendingOcr) {
          event.preventDefault();
          onStartPendingOcr();
        }
      }
    };

    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  });

  return (
    <div className="flex min-h-0 min-w-0 w-full flex-col lg:h-full" onKeyDown={(event) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'PageUp' || event.key === 'PageDown') {
        event.preventDefault();
        navigate(event.key === 'PageUp' ? previousPage : nextPage);
      }
    }}>
      <div className="sticky top-0 z-20 shrink-0 border-b border-slate-200 bg-white px-3 py-1.5 shadow-sm">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1.5">
          <nav aria-label="Navegação da revisão" className="flex items-center gap-1">
            <button type="button" onClick={() => navigate(previousPage)}
              disabled={previousPage === undefined || isDrawing || isReadingCrop}
              title="Voltar" aria-label={errorsOnly ? 'Página anterior com erro' : 'Página anterior'}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-medium disabled:opacity-40">
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="min-w-0 text-center lg:px-2" aria-live="polite">
              <p className="text-sm font-semibold text-slate-900">Página {page.pageNumber}</p>
              {errorsOnly && <p className="text-xs text-blue-700">Só erros</p>}
              <p className="max-w-32 truncate text-[10px] leading-tight text-slate-600">
                {page.excluded ? 'Excluída do PDF'
                  : page.status === 'done' ? `${page.textBlocks.length} blocos${translation || page.ocrEngine === 'vision' || avgConfidence === null ? '' : ` · ${avgConfidence}% de confiança`}`
                  : page.status === 'processing' ? 'Reconhecendo texto…'
                  : page.status === 'error' ? 'Falha na leitura' : page.status === 'image' ? 'Página com imagem' : 'Aguardando OCR'}
              </p>
            </div>
            <button type="button" onClick={() => navigate(nextPage)}
              disabled={nextPage === undefined || isDrawing || isReadingCrop}
              title="Avançar" aria-label={errorsOnly ? 'Próxima página com erro' : 'Próxima página'}
              className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-medium disabled:opacity-40">
              <ArrowRight className="h-4 w-4" />
            </button>
          </nav>
          {headerAction}
          {selectedBlockId && onDeleteTextBlock && <button type="button" disabled={queueBusy} aria-label="Excluir caixa selecionada" title="Excluir caixa selecionada"
            onClick={() => { onDeleteTextBlock(page.pageNumber, selectedBlockId); setSelectedBlockId(null); }}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-red-200 px-3 text-xs text-red-700 disabled:opacity-50">
            <Trash2 className="h-3.5 w-3.5" />
          </button>}
          {!translation && <>
              <button type="button" disabled={queueBusy || !page.previewImageUrl}
                onClick={() => { setViewMode('split'); setPointerTool(pointerTool === 'inspect' || viewMode !== 'split' ? 'rect' : 'inspect'); }}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium disabled:opacity-50">
                <ScanText className="h-3.5 w-3.5" /> {viewMode === 'split' && pointerTool !== 'inspect' ? 'Mover página' : 'Recuperar trecho'}
              </button>
              {onMarkImagePage && <button type="button"
                disabled={queueBusy || isDrawing || selections.length > 1 || (!selections.length && page.status === 'image')}
                onClick={() => {
                  if (selections.length === 1) handleMarkAsIllustration();
                  else onMarkImagePage(page.pageNumber);
                }}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium disabled:opacity-50">
                <ImageIcon className="h-3.5 w-3.5" /> {selections.length ? 'Marcar desenho' : 'Imagem'}
              </button>}
              {onToggleReview && <button type="button" disabled={queueBusy} onClick={onToggleReview}
                aria-pressed={!!page.visualReview}
                title={page.visualReview ? 'Remover marca de revisão visual' : 'Marcar para revisão visual'}
                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-medium aria-pressed:bg-blue-100 disabled:opacity-50">
                <Sparkles className="h-3.5 w-3.5" /> Revisão IA
              </button>}
              <button type="button" disabled={queueBusy} onClick={() => onReprocessPage?.(page.pageNumber)}
                aria-label={page.status === 'pending' ? 'Ler página' : 'Reprocessar'} title={page.status === 'pending' ? 'Ler página' : 'Reprocessar'}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-xs font-medium disabled:opacity-50">
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
              <button type="button" disabled={queueBusy} onClick={() => onHeavyReprocessPage?.(page.pageNumber)}
                aria-label="Leitura detalhada" title="Leitura detalhada (contraste reforçado e mínimo de 360 DPI)"
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-blue-700 px-3 text-xs font-medium text-white disabled:opacity-50">
                <Zap className="h-3.5 w-3.5" />
              </button>
              {onToggleExcludePage && <button type="button" disabled={queueBusy} onClick={() => onToggleExcludePage(page.pageNumber)}
                aria-pressed={!!page.excluded}
                aria-label={page.excluded ? 'Restaurar página' : 'Excluir página'}
                title={page.excluded ? 'Restaurar página no PDF' : 'Excluir página do PDF'}
                className={`inline-flex min-h-9 items-center gap-1 rounded-lg border px-2 text-xs font-medium disabled:opacity-50 ${
                  page.excluded
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                    : 'border-slate-200 text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700'
                }`}>
                {page.excluded ? <RotateCcw className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
              </button>}
          </>}
          {onUndo && <button type="button" onClick={undo} disabled={!undoCount || shortcutsBlocked}
            aria-label="Desfazer edição" aria-keyshortcuts="Control+Z" title="Desfazer edição (Ctrl+Z)"
            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-slate-200 px-2 text-xs font-medium disabled:opacity-40">
            <Undo2 className="h-3.5 w-3.5" />
          </button>}
          <details className="relative text-xs">
            <summary className="cursor-pointer rounded-lg border border-slate-200 px-2 py-2.5 font-medium">Atalhos</summary>
            <div className="absolute left-0 z-30 mt-1 w-56 space-y-1 rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
              <p><kbd>Ctrl+Z</kbd> · Desfazer edição</p>
              <p><kbd>Shift+Q</kbd> · Selecionar área retangular</p>
              {!translation && <>
                <p><kbd>Shift+R</kbd> · Ler ou reprocessar a página</p>
                <p><kbd>Shift+P</kbd> · Processar pendentes ou retomar OCR</p>
              </>}
              <p><kbd>Alt+Page Up/Down</kbd> · Trocar de página</p>
            </div>
          </details>
        </div>
        {translation?.toolbar}
      </div>
      {cropNotice && <p role={cropNotice.error ? 'alert' : 'status'} className="px-4 py-2 text-xs">{cropNotice.message}</p>}
      {page.excluded && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-900">
          <span>Página excluída — não entrará no PDF nem no texto exportado.</span>
          {onToggleExcludePage && (
            <button
              type="button"
              disabled={queueBusy}
              onClick={() => onToggleExcludePage(page.pageNumber)}
              className="inline-flex min-h-8 items-center gap-1 rounded border border-amber-300 bg-white px-2.5 font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              <RotateCcw className="h-3 w-3" /> Restaurar página
            </button>
          )}
        </div>
      )}
      <div className="shrink-0 border-b border-slate-200 bg-white px-3 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {(!translation || pointerTool !== 'inspect') && viewMode === 'split' && page.previewImageUrl && (
            <div className="flex max-w-full flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => {
                  setPointerTool('inspect');
                }}
                className={`min-h-8 px-2 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  pointerTool === 'inspect' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <MousePointer className="w-3.5 h-3.5" />
                Inspecionar
              </button>
              <button
                type="button"
                onClick={() => {
                  setPointerTool('rect');
                }}
                className={`min-h-8 px-2 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  pointerTool === 'rect' ? 'bg-blue-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Square className="w-3.5 h-3.5" />
                Caixa por Toque
              </button>
              <button
                type="button"
                onClick={() => {
                  setPointerTool('lasso');
                }}
                className={`min-h-8 px-2 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  pointerTool === 'lasso' ? 'bg-blue-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Lasso className="w-3.5 h-3.5" />
                Circular Área
              </button>
            </div>
          )}

          {!translation && <div className="flex max-w-full flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`min-h-8 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'split' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Scan e texto
            </button>
            <button
              type="button"
              onClick={() => {
                appliedWordDraft.current = normalizedBlocks.map((b) => b.text).join('\n\n');
                setWordDraftText(appliedWordDraft.current);
                setWordAppliedNotice(false);
                setViewMode('word-doc');
              }}
              className={`min-h-8 px-2 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                viewMode === 'word-doc' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileEdit className="w-3.5 h-3.5" />
              Editor de colunas
            </button>
            <button
              type="button"
              onClick={() => setViewMode('text-blocks')}
              className={`min-h-8 px-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'text-blocks' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Ordem de leitura
            </button>
          </div>}

          {viewMode === 'split' && (
            <button
              type="button"
              onClick={() => setShowOverlayBoxes((v) => !v)}
              className="min-h-9 px-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {showOverlayBoxes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              Marcações
            </button>
          )}

          {viewMode === 'split' && page.previewImageUrl && normalizedBlocks.length > 0 && (
            <button type="button" aria-pressed={showPageText} onClick={() => setShowPageText((value) => !value)}
              className="min-h-9 rounded-lg border border-slate-200 px-2 text-xs font-medium aria-pressed:bg-blue-100">
              Texto sobre a página
            </button>
          )}
          {viewMode === 'split' && page.previewImageUrl && selectedBlock && (
            <button type="button" disabled={queueBusy} onClick={() => {
              clearSelection();
              setShowPageText(true);
              setPointerTool('rect');
            }} className="min-h-9 rounded-lg border border-slate-200 px-2 text-xs font-medium disabled:opacity-50 whitespace-nowrap shrink-0">
              Ajustar área do bloco
            </button>
          )}
          {!translation && onReviewPageWithAi && (
            <button type="button" disabled={queueBusy || isReadingCrop} onClick={() => void handleRunPageAiReview()}
              title="Executa a IA visual apenas nesta página, sem varrer o livro inteiro"
              className="min-h-9 rounded-lg border border-blue-300 bg-blue-50 px-2.5 text-xs font-medium text-blue-900 hover:bg-blue-100 disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
              <Sparkles className="w-3.5 h-3.5" />
              IA só nesta página
            </button>
          )}
        </div>
      </div>

      {/* Touch Action Bar when user selects a region by rectangle or lasso */}
      {viewMode === 'split' && (pointerTool !== 'inspect' || selections.length > 0) && (
        <div className="px-4 py-2.5 bg-blue-50 border-b border-blue-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-blue-900 font-medium">
              {selections.length ? `${selections.length} ${selections.length === 1 ? 'trecho marcado' : 'trechos marcados'}`
                : 'Desenhe um retângulo/laço ou escolha uma coluna:'}
            </p>
            {page.previewImageUrl && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" disabled={queueBusy || isReadingCrop || isDrawing}
                  onClick={() => selectColumnPreset({ xmin: 35, xmax: 505, ymin: 40, ymax: 960 })}
                  className="min-h-8 rounded-md border border-blue-200 bg-white px-2 text-xs font-medium text-blue-900 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap">
                  Marcar col. esquerda
                </button>
                <button type="button" disabled={queueBusy || isReadingCrop || isDrawing}
                  onClick={() => selectColumnPreset({ xmin: 495, xmax: 965, ymin: 40, ymax: 960 })}
                  className="min-h-8 rounded-md border border-blue-200 bg-white px-2 text-xs font-medium text-blue-900 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap">
                  Marcar col. direita
                </button>
              </div>
            )}
          </div>

          {selections.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {selections.length === 1 && selectedBlock && (
                <button type="button" disabled={queueBusy || isDrawing} onClick={() => {
                  resizeBlock(selectedBlock, selections[0].box);
                  clearSelection();
                  setShowPageText(true);
                  setPointerTool('inspect');
                }} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium whitespace-nowrap">
                  Aplicar área ao bloco
                </button>
              )}
              {onOcrCropRegions && <button
                type="button"
                disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={() => void handleRunCropOcr()}
                className="min-h-[44px] px-4 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                {isReadingCrop ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanText className="w-4 h-4" />}
                {selections.length === 1 ? 'Ler só este trecho' : `Ler ${selections.length} trechos marcados`}
              </button>}
              {onOcrCropRegions && <button
                type="button"
                disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={() => void handleRunCropOcr(false, true)}
                title="Remove marcas d'água cinzas/coloridas e lê a seleção com Tesseract"
                className="min-h-[44px] px-3 text-xs font-medium text-blue-900 bg-white border border-blue-300 rounded-lg hover:bg-blue-100 disabled:opacity-60 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Zap className="w-4 h-4 text-blue-700" />
                Ler s/ marca d&rsquo;água
              </button>}
              {onReadVisualRegions && <button type="button" disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={() => void handleRunCropOcr(true)}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-300 bg-white px-3 text-xs font-medium text-blue-800 disabled:opacity-50 whitespace-nowrap">
                <Sparkles className="size-4" /> Ler seleção com IA
              </button>}
              {onReadVisualRegions && <button type="button" disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={() => void handleRunCropOcr(true, true)}
                title="Comparar a leitura por IA com e sem atenuação do fundo"
                className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-300 bg-white px-3 text-xs font-medium text-blue-800 disabled:opacity-50 whitespace-nowrap">
                <ImageIcon className="size-4" /> Texto sobre imagem
              </button>}
              {selections.length === 1 && onAddTextBlock && <>
              <button
                type="button"
                disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={handleMarkAsIllustration}
                className="min-h-[44px] px-4 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                <ImageIcon className="w-4 h-4 text-emerald-700" />
                Marcar como Desenho
              </button>
              <button
                type="button"
                disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={() => handleAddManualBlock(selections[0].box)}
                className="min-h-[44px] px-4 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Digitar Texto Manual
              </button>
              </>}
              <button type="button" disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={() => setSelections((previous) => previous.slice(0, -1))}
                className="min-h-11 px-3 text-xs font-medium text-slate-700 whitespace-nowrap">
                Remover última marcação
              </button>
              <button
                type="button"
                disabled={queueBusy || isReadingCrop || isDrawing}
                onClick={clearSelection}
                className="min-h-[44px] px-3 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
              >
                Limpar marcações
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Content Area */}
      {viewMode === 'word-doc' ? (
        <div className="min-w-0 flex-1 p-3 sm:p-6 lg:overflow-y-auto">
          <div className="max-w-4xl mx-auto bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Editor Estilo Word & Organização por Colunas — Página {page.pageNumber}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Edite linhas, junte palavras separadas, separe parágrafos com linha em branco e distribua em 1, 2 ou 3 colunas no PDF final.
                </p>
              </div>
              <button
                type="button"
                onClick={handleApplyWordColumnLayout}
                className="min-h-[44px] px-5 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap"
              >
                Aplicar ao PDF da Página
              </button>
            </div>

            {wordAppliedNotice && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                Texto e colunas aplicados à página {page.pageNumber}. Alterne para &ldquo;Scan e texto&rdquo; para conferir o texto ou exporte o PDF para conferir o posicionamento.
              </div>
            )}

            {/* Word-style Formatting Toolbar */}
            <div className="flex flex-wrap items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Columns2 className="w-4 h-4 text-slate-600" />
                <span className="text-xs font-medium text-slate-700">Colunas:</span>
                {([1, 2, 3] as const).map((cols) => (
                  <button
                    key={cols}
                    type="button"
                    onClick={() => setWordColumns(cols)}
                    className={`min-h-[38px] px-3 text-xs font-medium rounded-md border transition-colors ${
                      wordColumns === cols
                        ? 'bg-blue-700 text-white border-blue-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {cols} {cols === 1 ? 'Coluna' : 'Colunas'}
                  </button>
                ))}
              </div>

              <select
                value={wordFontKey}
                onChange={(e) => setWordFontKey(e.target.value as FontKey)}
                className="h-10 max-w-full px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
              >
                {FONT_CATALOG.map((f) => (
                  <option key={f.key} value={f.key}>
                    {f.label}
                  </option>
                ))}
              </select>

              <div className="flex items-center border border-slate-200 rounded-lg bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => setWordFontSizePt((s) => Math.max(6, s - 1))}
                  className="w-10 h-10 flex items-center justify-center hover:bg-slate-100"
                  aria-label="Diminuir tamanho"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="px-2.5 text-xs font-mono tabular-nums">{wordFontSizePt} pt</span>
                <button
                  type="button"
                  onClick={() => setWordFontSizePt((s) => Math.min(36, s + 1))}
                  className="w-10 h-10 flex items-center justify-center hover:bg-slate-100"
                  aria-label="Aumentar tamanho"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center border border-slate-200 rounded-lg bg-white overflow-hidden">
                {(
                  [
                    ['left', AlignLeft, 'Esquerda'],
                    ['center', AlignCenter, 'Centro'],
                    ['right', AlignRight, 'Direita'],
                    ['justify', AlignJustify, 'Justificar'],
                  ] as const
                ).map(([align, Icon, label]) => (
                  <button
                    key={align}
                    type="button"
                    onClick={() => setWordAlignment(align)}
                    aria-label={label}
                    className={`w-10 h-10 flex items-center justify-center transition-colors ${
                      wordAlignment === align ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                  </button>
                ))}
              </div>
            </div>

            <textarea
              value={wordDraftText}
              onChange={(e) => setWordDraftText(e.target.value)}
              rows={18}
              style={{
                fontFamily: FONT_MAP[wordFontKey].cssFamily,
                textAlign: wordAlignment,
              }}
              className="w-full p-5 text-base leading-relaxed bg-white border border-slate-200 rounded-xl text-slate-900 focus:border-blue-700"
              placeholder="Edite o texto completo da página aqui..."
            />
          </div>
        </div>
      ) : viewMode === 'text-blocks' ? (
        <div className="min-w-0 flex-1 p-3 sm:p-6 lg:overflow-y-auto">
          <div className="max-w-3xl mx-auto bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between border-b border-slate-100 pb-3 gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Ordem de leitura — Página {page.pageNumber}
              </h3>
              <button
                type="button"
                onClick={() => handleAddManualBlock()}
                className="min-h-[40px] px-3 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 inline-flex items-center gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                Novo Bloco de Texto
              </button>
            </div>

            {normalizedBlocks.length === 0 ? (
              <p className="text-sm text-slate-500 py-8 text-center">
                {page.status === 'done'
                  ? 'Nenhum bloco de texto detectado nesta página.'
                  : 'Use a leitura detalhada ou adicione um bloco manualmente.'}
              </p>
            ) : (
              <div className="space-y-4">
                {normalizedBlocks.map((block, index) => {
                  const activeFont = FONT_MAP[resolveFontKey(globalFontOverride !== 'auto' ? globalFontOverride : block.fontKey)];
                  return (
                    <div key={block.id} className="border border-slate-200 rounded-lg p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span>
                          {index + 1}. {block.role} <span aria-hidden="true">·</span> {activeFont.label}
                        </span>
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <button type="button" disabled={index === 0 || queueBusy}
                            aria-label={`Subir bloco ${index + 1}`} onClick={() => moveBlock(index, -1)}
                            className="h-10 rounded border px-3 disabled:opacity-40">↑</button>
                          <button type="button" disabled={index === normalizedBlocks.length - 1 || queueBusy}
                            aria-label={`Descer bloco ${index + 1}`} onClick={() => moveBlock(index, 1)}
                            className="h-10 rounded border px-3 disabled:opacity-40">↓</button>
                          <select
                            value={block.fontKey}
                            onChange={(e) =>
                              onUpdateTextBlock(page.pageNumber, block.id, {
                                fontKey: e.target.value as FontKey,
                              })
                            }
                            aria-label="Selecionar fonte do bloco"
                            className="h-10 max-w-full px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
                          >
                            {FONT_CATALOG.map((f) => (
                              <option key={f.key} value={f.key}>
                                {f.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={queueBusy || !onDeleteTextBlock}
                            onClick={() => onDeleteTextBlock?.(page.pageNumber, block.id)}
                            className="h-10 px-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 inline-flex items-center gap-1"
                            aria-label="Excluir bloco"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <textarea
                        value={block.text}
                        onBlur={onEndTextEdit}
                        onChange={(e) =>
                          onUpdateTextBlock(page.pageNumber, block.id, { text: e.target.value }, true)
                        }
                        rows={Math.max(2, block.text.split('\n').length)}
                        style={{
                          fontFamily: activeFont.cssFamily,
                          fontWeight: block.fontWeight,
                          fontStyle: block.fontStyle,
                        }}
                        className="w-full p-2.5 text-base leading-relaxed bg-slate-50/50 border border-slate-200 rounded-md text-slate-900 focus:bg-white"
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="min-w-0 flex-1 p-3 sm:p-5 lg:min-h-0 lg:overflow-hidden">
          <div className="mx-auto grid max-w-[1800px] min-w-0 grid-cols-1 gap-5 lg:h-full lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)]">
            <div className="min-w-0 space-y-2 lg:overflow-y-auto lg:pr-2" data-review-pane="scan">
              <div className="flex flex-wrap items-center justify-between gap-1 px-1 text-xs text-slate-600">
                <span className="font-medium text-slate-800 inline-flex items-center gap-1.5">
                  <ImageIcon className="w-3.5 h-3.5 text-slate-500" />
                  Digitalização Original
                </span>
                <span className="font-mono tabular-nums">
                  {Math.round(page.widthPt)} × {Math.round(page.heightPt)} pt
                </span>
              </div>

              <div
                ref={scanContainerRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onLostPointerCapture={(event) => {
                  if (blockDrag.current?.pointerId !== event.pointerId) return;
                  blockDrag.current = null;
                  setDraftBox(null);
                }}
                style={{
                  aspectRatio: String(aspectRatio),
                  touchAction: pointerTool === 'inspect' ? 'auto' : 'none',
                }}
                className={`relative w-full [container-type:inline-size] bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs select-none ${
                  pointerTool !== 'inspect' ? 'cursor-crosshair ring-2 ring-blue-600/30' : ''
                }`}
              >
                {page.previewImageUrl ? (
                  <img
                    src={page.previewImageUrl}
                    alt={`Página digitalizada ${page.pageNumber}`}
                    draggable={false}
                    className={`w-full h-full object-contain block pointer-events-none transition-opacity ${page.excluded ? 'opacity-40 grayscale' : ''}`}
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-slate-50 text-xs text-slate-500">
                    {page.status === 'processing' ? 'Renderizando e analisando página...' : 'Página não renderizada'}
                  </div>
                )}

                {showPageText && page.status === 'done' && (
                  <div aria-hidden="true" data-testid="page-text-preview" className="pointer-events-none absolute inset-0">
                    {normalizedBlocks.map((block) => {
                      const mask = block.sourceBox ?? (draftBox?.id === block.id ? block : undefined);
                      return mask && <div key={block.id} className="absolute bg-white" style={boxStyle(mask)} />;
                    })}
                    {normalizedBlocks.filter((block) => block.text.trim()).map((block) => (
                      <div key={block.id} className="absolute bg-white" style={boxStyle(displayedBox(block))} />
                    ))}
                    {normalizedBlocks.map((block) => (
                      <div key={block.id} className="absolute overflow-hidden whitespace-pre-wrap [overflow-wrap:anywhere]"
                        style={{
                          ...boxStyle(displayedBox(block)),
                          fontFamily: FONT_MAP[globalFontOverride === 'auto' ? resolveFontKey(block.fontKey) : globalFontOverride].cssFamily,
                          fontSize: `${100 * block.fontSizePt / Math.max(1, page.widthPt)}cqw`,
                          lineHeight: 1.18,
                          fontWeight: block.fontWeight,
                          fontStyle: block.fontStyle,
                          textAlign: block.alignment,
                          color: block.colorHex,
                          textDecoration: block.formats?.length ? undefined : [block.underline && 'underline', block.strikethrough && 'line-through'].filter(Boolean).join(' '),
                        }}>
                        {block.formats?.length ? renderStyledText(block) : block.text}
                      </div>
                    ))}
                  </div>
                )}

                {showOverlayBoxes && (page.status === 'done' || page.illustrations.length > 0) && (
                  <div className="absolute inset-0 pointer-events-none">
                    {page.illustrations.map((ill) => (
                      <div
                        key={ill.id}
                        style={{
                          top: `${ill.ymin / 10}%`,
                          left: `${ill.xmin / 10}%`,
                          height: `${(ill.ymax - ill.ymin) / 10}%`,
                          width: `${(ill.xmax - ill.xmin) / 10}%`,
                        }}
                        className="absolute border border-dashed border-emerald-600 bg-emerald-500/5"
                      >
                        <span className="bg-emerald-700 text-white text-[10px] px-1 py-0.5 leading-none inline-block">
                          {ill.kind}
                        </span>
                      </div>
                    ))}
                    {pointerTool === 'inspect' && page.status === 'done' &&
                      normalizedBlocks.map((block, index) => {
                        const isSel = selectedBlockId === block.id;
                        return (
                          <div key={block.id} className={`absolute ${isSel ? 'z-10' : ''}`}
                            data-block-box={block.id} style={boxStyle(displayedBox(block))}>
                            <button
                              type="button"
                              onPointerDown={(event) => startBlockDrag(event, block, 'move')}
                              onClick={() => {
                                setSelectedBlockId(block.id);
                                if (window.matchMedia('(min-width: 1024px)').matches) {
                                  document.getElementById(`ocr-editor-${block.id}`)?.focus();
                                }
                              }}
                              className={`pointer-events-auto absolute inset-0 border transition-colors text-left ${queueBusy ? '' : 'cursor-move'} ${
                                showPageText ? (isSel ? 'border-blue-700' : 'border-transparent hover:border-blue-600') : isSel
                                  ? 'border-blue-700 bg-blue-600/15'
                                  : 'border-blue-500/45 hover:border-blue-700 hover:bg-blue-500/5'
                              }`}
                              aria-label={`Bloco ${index + 1}: ${block.text.slice(0, 80)}`}
                            >
                              {!showPageText && <span className="absolute left-0 top-0 rounded-br bg-blue-700 px-1 text-xs text-white">{index + 1}</span>}
                            </button>
                            {isSel && !queueBusy && resizeHandles.map(([handle, label, position]) => (
                              <span key={handle} data-resize-handle={handle}
                                title={`Redimensionar pelo ${label}`}
                                onPointerDown={(event) => startBlockDrag(event, block, handle)}
                                className={`pointer-events-auto absolute z-10 grid size-3 -translate-x-1/2 -translate-y-1/2 place-items-center [@media(pointer:coarse)]:hidden ${position}`}>
                                <span className="size-2 rounded-sm border border-blue-700 bg-white shadow-sm" />
                              </span>
                            ))}
                          </div>
                        );
                      })}
                  </div>
                )}

                {(selections.length > 0 || lassoPoints.length > 1 || drawnBox) && (
                  <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    {selections.map(({ box, polygon }, index) => (
                      <g key={index} fill="rgba(29, 78, 216, 0.15)" stroke="#1D4ED8" strokeWidth="4">
                        {polygon ? <polygon points={polygon.map(({ x, y }) => `${x},${y}`).join(' ')} />
                          : <rect x={box.xmin} y={box.ymin} width={box.xmax - box.xmin} height={box.ymax - box.ymin} />}
                      </g>
                    ))}
                    {lassoPoints.length > 1 && (
                      <polyline
                        fill="rgba(29, 78, 216, 0.08)"
                        stroke="#1D4ED8"
                        strokeWidth="4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={lassoPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                      />
                    )}
                    {drawnBox && (
                      <rect
                        x={drawnBox.xmin}
                        y={drawnBox.ymin}
                        width={Math.max(1, drawnBox.xmax - drawnBox.xmin)}
                        height={Math.max(1, drawnBox.ymax - drawnBox.ymin)}
                        fill="rgba(29, 78, 216, 0.12)"
                        stroke="#1D4ED8"
                        strokeWidth="4"
                        strokeDasharray={pointerTool === 'lasso' ? '10 6' : undefined}
                      />
                    )}
                  </svg>
                )}
              </div>
            </div>

            <div className="min-w-0 space-y-2 lg:overflow-y-auto lg:px-2" data-review-pane="text">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1 lg:sticky lg:top-0 lg:z-10 lg:bg-slate-50">
                <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-800">
                  <TypeIcon className="h-4 w-4 text-blue-700" />
                  {translation ? 'Texto em português' : 'Texto reconhecido'}
                </h3>
                {!translation && <button type="button" onClick={() => handleAddManualBlock()}
                  className="inline-flex min-h-10 items-center gap-1 text-xs font-medium text-blue-700 hover:underline">
                  <Plus className="h-4 w-4" /> Novo bloco
                </button>}
                <p className="hidden w-full pb-1 text-xs text-slate-600 lg:block">
                  Clique num bloco para editar. Arraste pelo centro para mover ou pelas alças para redimensionar.
                </p>
              </div>

              <section aria-label={translation ? 'Tradução da página' : 'Texto reconhecido da página'}
                className="min-w-0 space-y-4 rounded-lg border border-slate-200 p-3 shadow-xs sm:p-5"
                style={{ backgroundColor: page.paperTintHex || '#FCFBF7' }}>
                {page.status === 'processing' ? (
                  <p role="status" className="flex items-center gap-2 text-sm text-slate-700">
                    <RefreshCw className="h-4 w-4 animate-spin text-blue-700" /> Reconhecendo texto no dispositivo…
                  </p>
                ) : page.status === 'error' ? (
                  <p className="break-words text-sm text-red-700">
                    {page.errorMessage || 'Tente a leitura detalhada ou selecione um trecho do scan.'}
                  </p>
                ) : page.status === 'image' ? (
                  <p className="text-sm text-slate-600">{page.imageTextLayer ? `Página com imagem · numeração lida: ${page.textBlocks.map(({ text }) => text).join(' ')}` : 'Página marcada como imagem.'}</p>
                ) : page.status === 'pending' ? (
                  <p className="text-sm text-slate-600">Inicie o OCR para ver o texto da página.</p>
                ) : normalizedBlocks.length === 0 ? (
                  <p className="text-sm text-slate-600">Nenhum texto reconhecido nesta página.</p>
                ) : (
                  normalizedBlocks.map((block, index) => {
                    const key = globalFontOverride !== 'auto' ? globalFontOverride : resolveFontKey(block.fontKey);
                    const fieldLayout = 'w-full min-w-0 whitespace-pre-wrap px-2 py-1.5 leading-relaxed [overflow-wrap:anywhere]';
                    return (
                      <div key={block.id} className="min-w-0">
                        {translation && <details className="mb-1 rounded bg-slate-100 p-2 text-xs">
                          <summary className="cursor-pointer">Inglês · bloco {index + 1}</summary>
                          <p className="mt-1 whitespace-pre-wrap break-words">{translation.sources[block.id]}</p>
                        </details>}
                        {translation?.changed.has(block.id) && <p className="mb-1 flex flex-wrap items-center gap-2 text-xs text-amber-800">
                          O inglês mudou após a tradução.
                          <button type="button" className="rounded border px-2 py-1"
                            onClick={() => translation.onAcceptSource(block.id)}>Marcar como conferido</button>
                        </p>}
                        <div className="mb-1 hidden flex-wrap items-center justify-between gap-1 text-xs text-slate-600 lg:flex">
                          <span>Bloco {index + 1}</span>
                          <div className="flex flex-wrap items-center gap-1">
                            <select aria-label={`Posição no PDF do bloco ${index + 1}`}
                              className="max-w-full rounded border bg-white px-1 py-1"
                              disabled={queueBusy}
                              value={block.xmin === 55 && block.xmax === 485 ? 'left'
                                : block.xmin === 515 && block.xmax === 945 ? 'right'
                                : block.xmin === 55 && block.xmax === 945 ? 'full' : ''}
                              onChange={(event) => {
                                const positions = { left: [55, 485], right: [515, 945], full: [55, 945] } as const;
                                const position = positions[event.target.value as keyof typeof positions];
                                if (position) placeBlockInColumn(block, position[0], position[1]);
                              }}>
                              <option value="" disabled>Posição no PDF</option>
                              <option value="left">Coluna esquerda</option>
                              <option value="right">Coluna direita</option>
                              <option value="full">Largura inteira</option>
                            </select>
                            <button type="button" disabled={queueBusy || index === 0}
                              aria-label={`Subir bloco ${index + 1}`}
                              onClick={() => moveBlock(index, -1)}
                              className="rounded px-2 py-1 hover:bg-blue-50 disabled:opacity-40">Subir</button>
                            <button type="button" disabled={queueBusy || index === normalizedBlocks.length - 1}
                              aria-label={`Descer bloco ${index + 1}`}
                              onClick={() => moveBlock(index, 1)}
                              className="rounded px-2 py-1 hover:bg-blue-50 disabled:opacity-40">Descer</button>
                          </div>
                        </div>
                        {selectedBlockId === block.id && (
                          <div className="mb-1 flex flex-wrap items-center gap-1.5">
                            <select aria-label="Fonte do bloco" value={resolveFontKey(block.fontKey)}
                              onChange={(event) => onUpdateTextBlock(page.pageNumber, block.id, { fontKey: event.target.value as FontKey })}
                              className="min-h-9 max-w-full rounded border border-slate-200 bg-white px-2 text-xs">
                              {FONT_CATALOG.map((font) => <option key={font.key} value={font.key}>{font.label}</option>)}
                            </select>
                            <label className="flex items-center gap-1 text-xs">
                              <input aria-label="Tamanho da fonte" type="number" min={5} max={72}
                                key={block.fontSizePt}
                                defaultValue={Math.round(block.fontSizePt)}
                                onKeyDown={(event) => {
                                  if (event.key === 'Enter') event.currentTarget.blur();
                                }}
                                onBlur={(event) => {
                                  const value = event.currentTarget.valueAsNumber;
                                  if (Number.isFinite(value)) {
                                    const size = Math.min(72, Math.max(5, value));
                                    if (size !== Math.round(block.fontSizePt)) onUpdateTextBlock(page.pageNumber, block.id, { fontSizePt: size });
                                    event.currentTarget.value = String(size);
                                  } else event.currentTarget.value = String(Math.round(block.fontSizePt));
                                }}
                                className="h-9 w-16 rounded border border-slate-200 bg-white px-2" /> pt
                            </label>
                            {([
                              ['Negrito', Bold, 'bold'], ['Itálico', Italic, 'italic'],
                              ['Tachado', Strikethrough, 'strikethrough'], ['Sublinhado', Underline, 'underline'],
                            ] as const).map(([label, Icon, effect]) => {
                              const selection = selectionFor(block);
                              const active = selection ? selectionHasEffect(block, selection.start, selection.end, effect) : blockEffects(block)[effect];
                              return <button key={label} type="button" aria-label={label} aria-pressed={active}
                                title={selection ? `${label} na seleção` : `${label} no bloco`}
                                disabled={queueBusy}
                                onClick={() => toggleEffect(block, effect)}
                                className="inline-flex h-9 w-9 items-center justify-center rounded border border-slate-200 bg-white aria-pressed:border-blue-700 aria-pressed:bg-blue-700 aria-pressed:text-white">
                                <Icon className="h-4 w-4" />
                              </button>;
                            })}
                          </div>
                        )}
                        <div className={`relative min-w-0 rounded border ${selectedBlockId === block.id
                            ? 'border-blue-500' : 'border-slate-200'}`}
                          style={{
                            fontFamily: FONT_MAP[key].cssFamily,
                            fontSize: `clamp(1rem, ${Math.max(1, (block.fontSizePt || 11) / 12)}rem, 2rem)`,
                            fontWeight: block.fontWeight,
                            fontStyle: block.fontStyle,
                            textDecoration: block.formats?.length ? undefined : [block.underline && 'underline', block.strikethrough && 'line-through'].filter(Boolean).join(' '),
                            textAlign: block.alignment,
                            color: block.colorHex || '#1A1817',
                          }}>
                          <div aria-hidden="true" className={`pointer-events-none ${block.formats?.length ? '' : 'invisible'} ${fieldLayout}`}>
                            {block.formats?.length ? renderStyledText(block) : block.text}{' '}
                          </div>
                          <textarea id={`ocr-editor-${block.id}`} aria-label={`Editar bloco ${index + 1}`}
                            value={block.text}
                            rows={1}
                            style={block.formats?.length ? { color: 'transparent', caretColor: block.colorHex || '#1A1817' } :
                              { textDecoration: [block.underline && 'underline', block.strikethrough && 'line-through'].filter(Boolean).join(' ') }}
                            placeholder="Digite ou cole texto"
                            onFocus={(event) => { setSelectedBlockId(block.id); rememberSelection(block.id, event.currentTarget); }}
                            onSelect={(event) => rememberSelection(block.id, event.currentTarget)}
                            onBlur={onEndTextEdit}
                            onChange={(event) => {
                              rememberSelection(block.id, event.currentTarget);
                              onUpdateTextBlock(page.pageNumber, block.id, { text: event.target.value }, true);
                            }}
                            className={`absolute inset-0 block h-full resize-none rounded bg-transparent ${fieldLayout}`}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
                {page.previewImageUrl && page.illustrations.map((illustration) => (
                  <CroppedIllustration key={illustration.id}
                    pageImageUrl={page.previewImageUrl!}
                    {...illustration} />
                ))}
              </section>

              {/* Word-Style Block Formatting, Merge, Line-Join & Position/Column Controls */}
              {selectedBlock && (
                <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      Editor do Bloco ({selectedBlock.role})
                    </span>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                            text: selectedBlock.text.replace(/\s*\n\s*/g, ' '),
                          })
                        }
                        className="h-10 px-3 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1.5"
                        title="Juntar linhas quebradas como 't' / 'he' em uma única linha"
                      >
                        <WrapText className="w-3.5 h-3.5" />
                        Linha Única
                      </button>

                      {!translation && nextBlock && (
                        <button
                          type="button"
                          onClick={handleMergeWithNext}
                          className="h-10 px-3 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 hover:bg-blue-100 rounded-lg inline-flex items-center gap-1.5"
                          title="Une este bloco com o próximo bloco abaixo"
                        >
                          <Merge className="w-3.5 h-3.5" />
                          Unir c/ Próximo
                        </button>
                      )}

                      {onDeleteTextBlock && <button
                        type="button" disabled={queueBusy}
                        onClick={() => {
                          onDeleteTextBlock?.(page.pageNumber, selectedBlock.id);
                          setSelectedBlockId(null);
                        }}
                        className="h-10 px-3 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 inline-flex items-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Excluir
                      </button>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center border border-slate-200 rounded-lg overflow-hidden">
                      {(
                        [
                          ['left', AlignLeft],
                          ['center', AlignCenter],
                          ['right', AlignRight],
                          ['justify', AlignJustify],
                        ] as const
                      ).map(([align, Icon]) => (
                        <button
                          key={align}
                          type="button"
                          onClick={() =>
                            onUpdateTextBlock(page.pageNumber, selectedBlock.id, { alignment: align })
                          }
                          className={`w-10 h-11 flex items-center justify-center ${
                            selectedBlock.alignment === align
                              ? 'bg-blue-50 text-blue-700'
                              : 'bg-white text-slate-600 hover:bg-slate-50'
                          }`}
                          aria-label={`Alinhar ${align}`}
                        >
                          <Icon className="w-4 h-4" />
                        </button>
                      ))}
                    </div>
                  </div>

                  {!translation && onReprocessBlock && page.previewImageUrl && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
                      <span className="text-slate-600 font-medium">Re-ler só este bloco:</span>
                      <button
                        type="button"
                        disabled={queueBusy || isReadingCrop || isReprocessingBlock}
                        onClick={() => void handleRunSingleBlockOcr(selectedBlock.id, 'tesseract', false)}
                        className="h-10 px-3 bg-slate-100 hover:bg-slate-200 text-slate-800 font-medium rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                      >
                        {isReprocessingBlock ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ScanText className="w-3.5 h-3.5" />}
                        Tesseract
                      </button>
                      <button
                        type="button"
                        disabled={queueBusy || isReadingCrop || isReprocessingBlock}
                        onClick={() => void handleRunSingleBlockOcr(selectedBlock.id, 'tesseract', true)}
                        title="Remove marcas d'água antes de reler este bloco com Tesseract"
                        className="h-10 px-3 bg-blue-50 border border-blue-200 hover:bg-blue-100 text-blue-900 font-medium rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                      >
                        <Zap className="w-3.5 h-3.5 text-blue-700" />
                        Tesseract s/ marca d&rsquo;água
                      </button>
                      {aiAvailable && (
                        <>
                          <button
                            type="button"
                            disabled={queueBusy || isReadingCrop || isReprocessingBlock}
                            onClick={() => void handleRunSingleBlockOcr(selectedBlock.id, 'vision', false)}
                            className="h-10 px-3 bg-blue-700 hover:bg-blue-800 text-white font-medium rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            Ler este bloco c/ IA
                          </button>
                          <button
                            type="button"
                            disabled={queueBusy || isReadingCrop || isReprocessingBlock}
                            onClick={() => void handleRunSingleBlockOcr(selectedBlock.id, 'vision', true)}
                            title="Lê este bloco com a IA visual removendo marca d'água"
                            className="h-10 px-3 bg-white border border-blue-300 hover:bg-blue-50 text-blue-900 font-medium rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap"
                          >
                            <ImageIcon className="w-3.5 h-3.5 text-blue-700" />
                            Bloco IA s/ marca d&rsquo;água
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {blockReread?.base.id === selectedBlock.id && onApplyBlockReread && (
                    <section aria-label="Sugestão da releitura do bloco" className="space-y-2 rounded border border-blue-200 bg-blue-50 p-2 text-xs">
                      <p className="font-semibold">Sugestão da releitura</p>
                      <p className="whitespace-pre-wrap break-words"><b>Atual</b> {selectedBlock.text}</p>
                      <p className="whitespace-pre-wrap break-words"><b>Sugestão</b> {blockReread.text}</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={queueBusy || selectedBlock !== blockReread.base}
                          className="min-h-9 rounded border bg-white px-2 disabled:opacity-50"
                          onClick={() => {
                            if (onApplyBlockReread(page.pageNumber, blockReread.base, blockReread.text)) setBlockReread(undefined);
                          }}>Aplicar ao bloco</button>
                        <button type="button" className="min-h-9 rounded border bg-white px-2"
                          onClick={() => setBlockReread(undefined)}>Descartar sugestão</button>
                      </div>
                      {selectedBlock !== blockReread.base && <p>O bloco mudou. Faça uma nova releitura para aplicar.</p>}
                    </section>
                  )}

                  {/* Position & Column Width Nudge Row */}
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100 text-xs">
                    <span className="text-slate-500 font-medium">Posição no PDF:</span>
                    <button
                      type="button"
                      onClick={() =>
                        resizeBlock(selectedBlock, {
                          ...selectedBlock,
                          ymin: Math.max(10, selectedBlock.ymin - 15),
                          ymax: Math.max(30, selectedBlock.ymax - 15),
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1"
                    >
                      <ArrowUp className="w-3.5 h-3.5" /> Subir
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        resizeBlock(selectedBlock, {
                          ...selectedBlock,
                          ymin: Math.min(960, selectedBlock.ymin + 15),
                          ymax: Math.min(990, selectedBlock.ymax + 15),
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1"
                    >
                      <ArrowDown className="w-3.5 h-3.5" /> Descer
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        resizeBlock(selectedBlock, {
                          ...selectedBlock,
                          xmin: Math.max(12, selectedBlock.xmin - 20),
                          xmax: Math.max(40, selectedBlock.xmax - 20),
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" /> Esq
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        resizeBlock(selectedBlock, {
                          ...selectedBlock,
                          xmin: Math.min(950, selectedBlock.xmin + 20),
                          xmax: Math.min(988, selectedBlock.xmax + 20),
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg inline-flex items-center gap-1"
                    >
                      Dir <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        resizeBlock(selectedBlock, { ...selectedBlock, xmax: Math.min(1000, selectedBlock.xmax + 60) })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Alargar +
                    </button>
                    <button type="button" disabled={selectedBlock.xmax - selectedBlock.xmin <= 10}
                      onClick={() => resizeBlock(selectedBlock, { ...selectedBlock, xmax: Math.max(selectedBlock.xmin + 10, selectedBlock.xmax - 60) })}
                      className="h-10 rounded-lg bg-slate-100 px-2.5 hover:bg-slate-200 disabled:opacity-40">
                      Estreitar
                    </button>
                    <button type="button" disabled={selectedBlock.ymax >= 1000}
                      onClick={() => resizeBlock(selectedBlock, { ...selectedBlock, ymax: Math.min(1000, selectedBlock.ymax + 30) })}
                      className="h-10 rounded-lg bg-slate-100 px-2.5 hover:bg-slate-200 disabled:opacity-40">
                      Aumentar altura
                    </button>
                    <button type="button" disabled={selectedBlock.ymax - selectedBlock.ymin <= 10}
                      onClick={() => resizeBlock(selectedBlock, { ...selectedBlock, ymax: Math.max(selectedBlock.ymin + 10, selectedBlock.ymax - 30) })}
                      className="h-10 rounded-lg bg-slate-100 px-2.5 hover:bg-slate-200 disabled:opacity-40">
                      Diminuir altura
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        placeBlockInColumn(selectedBlock, 55, 945)
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Largura Total
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        placeBlockInColumn(selectedBlock, 55, 485)
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Coluna Esq
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        placeBlockInColumn(selectedBlock, 515, 945)
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Coluna Dir
                    </button>
                  </div>

                </div>
              )}

              {/* Preserved Illustrations Strip with easy touch removal */}
              {page.illustrations.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-slate-800">
                    Ilustrações preservadas nesta página ({page.illustrations.length})
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {page.illustrations.map((ill) => (
                      <div
                        key={ill.id}
                        className="inline-flex items-center gap-2 pl-3 pr-1.5 py-1.5 border border-slate-200 rounded-lg bg-slate-50 text-xs text-slate-700"
                      >
                        <span className="truncate max-w-[160px]">{ill.label}</span>
                        {!translation && <button
                          type="button"
                          onClick={() => onDeleteIllustration?.(page.pageNumber, ill.id)}
                          className="w-8 h-8 rounded-md hover:bg-red-100 text-slate-500 hover:text-red-700 flex items-center justify-center"
                          aria-label={`Remover ${ill.label}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
