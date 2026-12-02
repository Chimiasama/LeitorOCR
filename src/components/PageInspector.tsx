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
  ScanText,
  Square,
  Trash2,
  Type as TypeIcon,
  WrapText,
  Zap,
} from 'lucide-react';
import { FONT_CATALOG, FONT_MAP, resolveFontKey } from '../lib/fontCatalog';
import { cleanIndexLeaders, normalizeTextBlocksLayout } from '../lib/layoutNormalizer';
import { CroppedIllustration } from './CroppedIllustration';
import type { FontKey, IllustrationRegion, PageOcrResult, TextBlock } from '../types/ocr';

export interface NormalizedBox {
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

interface PageInspectorProps {
  page: PageOcrResult;
  globalFontOverride: FontKey | 'auto';
  onUpdateTextBlock: (pageNumber: number, blockId: string, patch: Partial<TextBlock>) => void;
  onAddTextBlock: (pageNumber: number, block: TextBlock) => void;
  onDeleteTextBlock: (pageNumber: number, blockId: string) => void;
  onReplacePageBlocks: (pageNumber: number, blocks: TextBlock[]) => void;
  onAddIllustration: (pageNumber: number, ill: IllustrationRegion) => void;
  onDeleteIllustration: (pageNumber: number, illId: string) => void;
  onOcrCropRegion: (pageNumber: number, box: NormalizedBox) => Promise<void>;
  onReprocessPage: (pageNumber: number) => void;
  onHeavyReprocessPage: (pageNumber: number) => void;
}

type PointerTool = 'inspect' | 'rect' | 'lasso';

export const PageInspector: React.FC<PageInspectorProps> = ({
  page,
  globalFontOverride,
  onUpdateTextBlock,
  onAddTextBlock,
  onDeleteTextBlock,
  onReplacePageBlocks,
  onAddIllustration,
  onDeleteIllustration,
  onOcrCropRegion,
  onReprocessPage,
  onHeavyReprocessPage,
}) => {
  const [viewMode, setViewMode] = useState<'split' | 'word-doc' | 'text-blocks'>('split');
  const [showOverlayBoxes, setShowOverlayBoxes] = useState(true);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [pointerTool, setPointerTool] = useState<PointerTool>('inspect');

  // Word-style whole-page editor & column layout state
  const [wordDraftText, setWordDraftText] = useState('');
  const [wordColumns, setWordColumns] = useState<1 | 2 | 3>(1);
  const [wordFontKey, setWordFontKey] = useState<FontKey>(resolveFontKey(page.dominantFontFamily));
  const [wordFontSizePt, setWordFontSizePt] = useState<number>(11);
  const [wordAlignment, setWordAlignment] = useState<'left' | 'center' | 'right' | 'justify'>('left');
  const [wordAppliedNotice, setWordAppliedNotice] = useState(false);

  // Sync Word editor buffer when switching pages or finishing OCR
  useEffect(() => {
    const ordered = normalizeTextBlocksLayout(page.textBlocks);
    setWordDraftText(ordered.map((b) => b.text).join('\n\n'));
    setWordFontKey(resolveFontKey(page.dominantFontFamily));
    setSelectedBlockId(null);
    setWordAppliedNotice(false);
  }, [page.pageNumber, page.status, page.dominantFontFamily]);

  // Touch / pointer selection state (normalized 0..1000)
  const scanContainerRef = useRef<HTMLDivElement | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPt, setStartPt] = useState<{ x: number; y: number } | null>(null);
  const [lassoPoints, setLassoPoints] = useState<Array<{ x: number; y: number }>>([]);
  const [drawnBox, setDrawnBox] = useState<NormalizedBox | null>(null);
  const [isReadingCrop, setIsReadingCrop] = useState(false);

  const normalizedBlocks = normalizeTextBlocksLayout(page.textBlocks);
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

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointerTool === 'inspect' || !page.previewImageUrl) return;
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
    if (!isDrawing || !startPt) return;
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
    if (!isDrawing) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
    setIsDrawing(false);
    setStartPt(null);
    if (drawnBox && (drawnBox.xmax - drawnBox.xmin < 12 || drawnBox.ymax - drawnBox.ymin < 10)) {
      setDrawnBox(null);
      setLassoPoints([]);
    }
  };

  const clearSelection = () => {
    setDrawnBox(null);
    setLassoPoints([]);
  };

  const handleRunCropOcr = async () => {
    if (!drawnBox || isReadingCrop) return;
    setIsReadingCrop(true);
    try {
      await onOcrCropRegion(page.pageNumber, drawnBox);
      clearSelection();
      setPointerTool('inspect');
    } finally {
      setIsReadingCrop(false);
    }
  };

  const handleMarkAsIllustration = () => {
    if (!drawnBox) return;
    const ill: IllustrationRegion = {
      id: `ill-manual-${Date.now()}`,
      label: 'Desenho selecionado',
      kind: 'drawing',
      ...drawnBox,
    };
    onAddIllustration(page.pageNumber, ill);
    clearSelection();
    setPointerTool('inspect');
  };

  const handleAddManualBlock = (box?: NormalizedBox) => {
    const targetBox = box ?? { ymin: 120, xmin: 80, ymax: 220, xmax: 920 };
    const newBlock: TextBlock = {
      id: `blk-manual-${Date.now()}`,
      text: 'Digite o texto corrigido aqui...',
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
    onAddTextBlock(page.pageNumber, newBlock);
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

    onReplacePageBlocks(page.pageNumber, newBlocks);
    setWordAppliedNotice(true);
    setTimeout(() => setWordAppliedNotice(false), 2500);
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Inspection Toolbar with Touch-Friendly Controls */}
      <div className="px-4 py-2.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-600">
          <span className="font-semibold text-slate-900 font-mono tabular-nums">
            Página {String(page.pageNumber).padStart(3, '0')}
          </span>
          {page.status === 'done' && (
            <>
              <span aria-hidden="true">·</span>
              <span>{page.detectedLanguage}</span>
              <span aria-hidden="true">·</span>
              <span>{FONT_MAP[resolveFontKey(page.dominantFontFamily)].label}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {page.textBlocks.length} blocos / {page.illustrations.length} ilustrações
              </span>
              {avgConfidence !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{avgConfidence}%</span>
                </>
              )}
            </>
          )}
          {page.status === 'error' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-red-700 font-medium">Erro na leitura automática</span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {viewMode === 'split' && page.previewImageUrl && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setPointerTool('inspect');
                  clearSelection();
                }}
                className={`min-h-[38px] px-3 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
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
                  clearSelection();
                }}
                className={`min-h-[38px] px-3 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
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
                  clearSelection();
                }}
                className={`min-h-[38px] px-3 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                  pointerTool === 'lasso' ? 'bg-blue-700 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Lasso className="w-3.5 h-3.5" />
                Circular Área
              </button>
            </div>
          )}

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode('split')}
              className={`min-h-[38px] px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'split' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Lado a Lado
            </button>
            <button
              type="button"
              onClick={() => {
                setWordDraftText(normalizedBlocks.map((b) => b.text).join('\n\n'));
                setWordAppliedNotice(false);
                setViewMode('word-doc');
              }}
              className={`min-h-[38px] px-3 text-xs font-medium rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                viewMode === 'word-doc' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileEdit className="w-3.5 h-3.5" />
              Editor Word & Colunas
            </button>
            <button
              type="button"
              onClick={() => setViewMode('text-blocks')}
              className={`min-h-[38px] px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'text-blocks' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Blocos
            </button>
          </div>

          {viewMode === 'split' && (
            <button
              type="button"
              onClick={() => setShowOverlayBoxes((v) => !v)}
              className="min-h-[40px] px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {showOverlayBoxes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              Marcações
            </button>
          )}

          <button
            type="button"
            onClick={() => onReprocessPage(page.pageNumber)}
            disabled={page.status === 'processing'}
            className="min-h-[40px] px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${page.status === 'processing' ? 'animate-spin' : ''}`} />
            Reprocessar
          </button>

          <button
            type="button"
            onClick={() => onHeavyReprocessPage(page.pageNumber)}
            disabled={page.status === 'processing'}
            className="min-h-[40px] px-3 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            title="Reprocessar esta página em 360 DPI com reforço de contraste e modelo máximo"
          >
            <Zap className="w-3.5 h-3.5 text-amber-700" />
            Modo Pesado (360 DPI)
          </button>
        </div>
      </div>

      {/* Touch Action Bar when user selects a region by rectangle or lasso */}
      {pointerTool !== 'inspect' && (
        <div className="px-4 py-2.5 bg-blue-50 border-b border-blue-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <p className="text-xs text-blue-900 font-medium">
            {drawnBox
              ? 'Área selecionada na digitalização original. Escolha o ajuste:'
              : pointerTool === 'lasso'
                ? 'Arraste o dedo ou mouse circulando a palavra ou desenho que deseja corrigir na página à esquerda.'
                : 'Arraste o dedo ou mouse desenhando um quadrado ao redor do trecho que deseja corrigir na página à esquerda.'}
          </p>

          {drawnBox && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isReadingCrop}
                onClick={() => void handleRunCropOcr()}
                className="min-h-[44px] px-4 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                {isReadingCrop ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanText className="w-4 h-4" />}
                Ler Texto deste Trecho
              </button>
              <button
                type="button"
                onClick={handleMarkAsIllustration}
                className="min-h-[44px] px-4 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                <ImageIcon className="w-4 h-4 text-emerald-700" />
                Marcar como Desenho
              </button>
              <button
                type="button"
                onClick={() => handleAddManualBlock(drawnBox)}
                className="min-h-[44px] px-4 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                Digitar Texto Manual
              </button>
              <button
                type="button"
                onClick={clearSelection}
                className="min-h-[44px] px-3 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancelar
              </button>
            </div>
          )}
        </div>
      )}

      {/* Main Content Area */}
      {viewMode === 'word-doc' ? (
        <div className="flex-1 overflow-y-auto p-6">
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
                Texto e colunas aplicados à página {page.pageNumber}. Alterne para &ldquo;Lado a Lado&rdquo; ou exporte o PDF para conferir o resultado.
              </div>
            )}

            {/* Word-style Formatting Toolbar */}
            <div className="flex flex-wrap items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <div className="flex items-center gap-1.5">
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
                className="h-10 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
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
        <div className="flex-1 overflow-y-auto p-6">
          <div className="max-w-3xl mx-auto bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between border-b border-slate-100 pb-3 gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Blocos Individuais Editáveis — Página {page.pageNumber}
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
                  : 'Use o Modo Pesado (360 DPI) ou adicione um bloco manualmente.'}
              </p>
            ) : (
              <div className="space-y-4">
                {normalizedBlocks.map((block) => {
                  const activeFont = FONT_MAP[resolveFontKey(globalFontOverride !== 'auto' ? globalFontOverride : block.fontKey)];
                  return (
                    <div key={block.id} className="border border-slate-200 rounded-lg p-3.5 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span>
                          {block.role} <span aria-hidden="true">·</span> {activeFont.label}
                        </span>
                        <div className="flex items-center gap-2">
                          <select
                            value={block.fontKey}
                            onChange={(e) =>
                              onUpdateTextBlock(page.pageNumber, block.id, {
                                fontKey: e.target.value as FontKey,
                              })
                            }
                            aria-label="Selecionar fonte do bloco"
                            className="h-10 px-2.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800"
                          >
                            {FONT_CATALOG.map((f) => (
                              <option key={f.key} value={f.key}>
                                {f.label}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => onDeleteTextBlock(page.pageNumber, block.id)}
                            className="h-10 px-2.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 inline-flex items-center gap-1"
                            aria-label="Excluir bloco"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <textarea
                        value={block.text}
                        onChange={(e) =>
                          onUpdateTextBlock(page.pageNumber, block.id, { text: e.target.value })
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
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start max-w-[1400px] mx-auto">
            {/* Left Canvas: ALWAYS shows Original Scanned Page (even on error!) */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-600 px-1">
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
                style={{
                  aspectRatio: String(aspectRatio),
                  touchAction: pointerTool === 'inspect' ? 'auto' : 'none',
                }}
                className={`relative w-full bg-white border border-slate-200 rounded-lg overflow-hidden shadow-xs select-none ${
                  pointerTool !== 'inspect' ? 'cursor-crosshair ring-2 ring-blue-600/30' : ''
                }`}
              >
                {page.previewImageUrl ? (
                  <img
                    src={page.previewImageUrl}
                    alt={`Página digitalizada ${page.pageNumber}`}
                    draggable={false}
                    className="w-full h-full object-contain block pointer-events-none"
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center bg-slate-50 text-xs text-slate-500">
                    {page.status === 'processing' ? 'Renderizando e analisando página...' : 'Página não renderizada'}
                  </div>
                )}

                {showOverlayBoxes && page.status === 'done' && (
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
                    {pointerTool === 'inspect' &&
                      normalizedBlocks.map((block) => {
                        const isSel = selectedBlockId === block.id;
                        return (
                          <button
                            key={block.id}
                            type="button"
                            onClick={() => setSelectedBlockId(block.id)}
                            style={{
                              top: `${block.ymin / 10}%`,
                              left: `${block.xmin / 10}%`,
                              height: `${(block.ymax - block.ymin) / 10}%`,
                              width: `${(block.xmax - block.xmin) / 10}%`,
                            }}
                            className={`pointer-events-auto absolute border transition-colors text-left ${
                              isSel
                                ? 'border-blue-700 bg-blue-600/15'
                                : 'border-blue-500/45 hover:border-blue-700 hover:bg-blue-500/5'
                            }`}
                            title={block.text.slice(0, 80)}
                          />
                        );
                      })}
                  </div>
                )}

                {(lassoPoints.length > 1 || drawnBox) && (
                  <svg
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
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

            {/* Right Canvas: Reconstructed Page OR Stubborn-Page Deep Recovery Card */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-600 px-1">
                <span className="font-medium text-slate-800 inline-flex items-center gap-1.5">
                  <TypeIcon className="w-3.5 h-3.5 text-blue-700" />
                  Reconstrução Fiel (Desenhos + Tipografia Vetorial)
                </span>
                <button
                  type="button"
                  onClick={() => handleAddManualBlock()}
                  className="text-xs font-medium text-blue-700 hover:underline inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Novo Bloco
                </button>
              </div>

              <div
                className="relative w-full border border-slate-200 rounded-lg overflow-hidden shadow-xs"
                style={{
                  aspectRatio: String(aspectRatio),
                  backgroundColor: page.paperTintHex || '#FCFBF7',
                  containerType: 'inline-size',
                }}
              >
                {page.status === 'processing' ? (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-2 p-6 text-center">
                    <RefreshCw className="w-5 h-5 text-blue-700 animate-spin" />
                    <p className="text-xs font-medium text-slate-700">
                      Extraindo texto, classificando tipografia e isolando desenhos...
                    </p>
                  </div>
                ) : page.status === 'error' ? (
                  <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-4 bg-white">
                    <div className="space-y-1.5 max-w-sm">
                      <p className="text-sm font-semibold text-red-700">
                        Leitura automática falhou nesta página
                      </p>
                      <p className="text-xs text-slate-600 leading-relaxed">
                        {page.errorMessage || 'Página teimosa ou imagem densa. Você pode insistir com 360 DPI e contraste reforçado, ou selecionar áreas manualmente à esquerda.'}
                      </p>
                    </div>
                    <div className="flex flex-col w-full max-w-xs gap-2.5">
                      <button
                        type="button"
                        onClick={() => onHeavyReprocessPage(page.pageNumber)}
                        className="min-h-[44px] px-4 text-xs font-medium text-white bg-amber-600 rounded-lg hover:bg-amber-700 transition-colors inline-flex items-center justify-center gap-2"
                      >
                        <Zap className="w-4 h-4" />
                        Insistir em 360 DPI (Modo Pesado)
                      </button>
                      <button
                        type="button"
                        onClick={() => onReprocessPage(page.pageNumber)}
                        className="min-h-[44px] px-4 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center justify-center gap-2"
                      >
                        <RefreshCw className="w-4 h-4" />
                        Tentar Novamente (Padrão)
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddManualBlock()}
                        className="min-h-[44px] px-4 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors inline-flex items-center justify-center gap-2"
                      >
                        <Plus className="w-4 h-4" />
                        Adicionar Texto Manual
                      </button>
                    </div>
                  </div>
                ) : page.status !== 'done' ? (
                  <div className="w-full h-full flex items-center justify-center p-6 text-xs text-slate-500">
                    Inicie o processamento OCR para visualizar a reconstrução tipográfica.
                  </div>
                ) : (
                  (() => {
                    const paperColor = page.paperTintHex || '#FCFBF7';
                    return (
                      <div className="absolute inset-0">
                        {page.previewImageUrl &&
                          page.illustrations.map((ill) => (
                            <div
                              key={ill.id}
                              style={{
                                top: `${ill.ymin / 10}%`,
                                left: `${ill.xmin / 10}%`,
                                height: `${(ill.ymax - ill.ymin) / 10}%`,
                                width: `${(ill.xmax - ill.xmin) / 10}%`,
                              }}
                              className="absolute overflow-hidden z-0"
                            >
                              <CroppedIllustration
                                pageImageUrl={page.previewImageUrl!}
                                ymin={ill.ymin}
                                xmin={ill.xmin}
                                ymax={ill.ymax}
                                xmax={ill.xmax}
                                label={ill.label}
                                paperTintHex={paperColor}
                                textBlocks={normalizedBlocks}
                              />
                            </div>
                          ))}

                        {normalizedBlocks.map((block) => (
                          <div
                            key={`bg-${block.id}`}
                            aria-hidden="true"
                            style={{
                              top: `${block.ymin / 10}%`,
                              left: `${block.xmin / 10}%`,
                              width: `${(block.xmax - block.xmin) / 10}%`,
                              height: `${Math.max(1.2, (block.ymax - block.ymin) / 10)}%`,
                              backgroundColor: paperColor,
                            }}
                            className="absolute z-[1] pointer-events-none"
                          />
                        ))}

                        {normalizedBlocks.map((block) => {
                          const fontKey =
                            globalFontOverride !== 'auto' ? globalFontOverride : resolveFontKey(block.fontKey);
                          const fontEntry = FONT_MAP[fontKey];
                          const isSelected = selectedBlockId === block.id;
                          const boxWidthPct = Math.max(1.6, (block.xmax - block.xmin) / 10);
                          const boxHeightPct = Math.max(1.2, (block.ymax - block.ymin) / 10);
                          const displayText = cleanIndexLeaders(block.text);

                          const rawCqwSize = Math.max(0.85, ((block.fontSizePt || 11) / (page.widthPt || 595)) * 100);
                          const estCharsPerLine = Math.max(8, Math.floor(boxWidthPct / (rawCqwSize * 0.52)));
                          const logicalLines = displayText.split('\n');
                          let estLineCount = 0;
                          for (const ln of logicalLines) {
                            estLineCount += Math.max(1, Math.ceil(ln.length / estCharsPerLine));
                          }
                          const maxCqwForHeight = (boxHeightPct / Math.max(1, estLineCount)) * 1.05;
                          const cqwSize = Math.min(rawCqwSize, Math.max(0.8, maxCqwForHeight));

                          return (
                            <div
                              key={block.id}
                              onClick={() => setSelectedBlockId(block.id)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') setSelectedBlockId(block.id);
                              }}
                              style={{
                                top: `${block.ymin / 10}%`,
                                left: `${block.xmin / 10}%`,
                                width: `${boxWidthPct}%`,
                                height: `${boxHeightPct}%`,
                                fontFamily: fontEntry.cssFamily,
                                fontWeight: block.fontWeight,
                                fontStyle: block.fontStyle,
                                textAlign: block.alignment,
                                color: block.colorHex || '#1A1817',
                                fontSize: `clamp(5px, ${cqwSize.toFixed(2)}cqw, 36px)`,
                                lineHeight: 1.15,
                                overflowWrap: 'anywhere',
                                wordBreak: 'break-word',
                              }}
                              className={`absolute z-10 cursor-pointer rounded-xs transition-colors whitespace-pre-wrap overflow-hidden px-0.5 ${
                                isSelected
                                  ? 'bg-blue-500/15 ring-2 ring-blue-700 z-20'
                                  : 'hover:bg-blue-500/10 hover:ring-1 hover:ring-blue-400/60'
                              }`}
                            >
                              {displayText}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()
                )}
              </div>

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

                      {nextBlock && (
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

                      <button
                        type="button"
                        onClick={() => {
                          onDeleteTextBlock(page.pageNumber, selectedBlock.id);
                          setSelectedBlockId(null);
                        }}
                        className="h-10 px-3 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 inline-flex items-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Excluir
                      </button>
                    </div>
                  </div>

                  {/* Word Formatting Row */}
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedBlock.fontKey}
                      onChange={(e) =>
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                          fontKey: e.target.value as FontKey,
                        })
                      }
                      className="h-11 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800"
                    >
                      {FONT_CATALOG.map((f) => (
                        <option key={f.key} value={f.key}>
                          {f.label}
                        </option>
                      ))}
                    </select>

                    <div className="flex items-center border border-slate-200 rounded-lg overflow-hidden">
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                            fontSizePt: Math.max(5, (selectedBlock.fontSizePt || 11) - 1),
                          })
                        }
                        className="w-11 h-11 flex items-center justify-center bg-slate-50 hover:bg-slate-100 text-slate-800"
                        aria-label="Diminuir fonte"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="px-2.5 text-xs font-mono tabular-nums text-slate-900">
                        {Math.round(selectedBlock.fontSizePt)} pt
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                            fontSizePt: Math.min(72, (selectedBlock.fontSizePt || 11) + 1),
                          })
                        }
                        className="w-11 h-11 flex items-center justify-center bg-slate-50 hover:bg-slate-100 text-slate-800"
                        aria-label="Aumentar fonte"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                          fontWeight: selectedBlock.fontWeight === 'bold' ? 'normal' : 'bold',
                        })
                      }
                      className={`w-11 h-11 rounded-lg border flex items-center justify-center ${
                        selectedBlock.fontWeight === 'bold'
                          ? 'bg-blue-700 text-white border-blue-700'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                      aria-label="Negrito"
                    >
                      <Bold className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                          fontStyle: selectedBlock.fontStyle === 'italic' ? 'normal' : 'italic',
                        })
                      }
                      className={`w-11 h-11 rounded-lg border flex items-center justify-center ${
                        selectedBlock.fontStyle === 'italic'
                          ? 'bg-blue-700 text-white border-blue-700'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                      aria-label="Itálico"
                    >
                      <Italic className="w-4 h-4" />
                    </button>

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

                  {/* Position & Column Width Nudge Row */}
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100 text-xs">
                    <span className="text-slate-500 font-medium">Posição e Coluna:</span>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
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
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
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
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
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
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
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
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                          xmax: Math.min(988, selectedBlock.xmax + 60),
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Alargar +
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                          xmin: 55,
                          xmax: 945,
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Largura Total
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                          xmin: 55,
                          xmax: 485,
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Coluna Esq
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTextBlock(page.pageNumber, selectedBlock.id, {
                          xmin: 515,
                          xmax: 945,
                        })
                      }
                      className="h-10 px-2.5 bg-slate-100 hover:bg-slate-200 rounded-lg"
                    >
                      Coluna Dir
                    </button>
                  </div>

                  <textarea
                    value={selectedBlock.text}
                    onChange={(e) =>
                      onUpdateTextBlock(page.pageNumber, selectedBlock.id, { text: e.target.value })
                    }
                    rows={4}
                    className="w-full p-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white"
                  />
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
                        <button
                          type="button"
                          onClick={() => onDeleteIllustration(page.pageNumber, ill.id)}
                          className="w-8 h-8 rounded-md hover:bg-red-100 text-slate-500 hover:text-red-700 flex items-center justify-center"
                          aria-label={`Remover ${ill.label}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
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
