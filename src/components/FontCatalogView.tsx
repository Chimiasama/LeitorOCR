import React, { useState } from 'react';
import { FONT_CATALOG } from '../lib/fontCatalog';
import type { FontKey } from '../types/ocr';

interface FontCatalogViewProps {
  selectedGlobalFont: FontKey | 'auto';
  onSelectGlobalFont: (font: FontKey | 'auto') => void;
}

export const FontCatalogView: React.FC<FontCatalogViewProps> = ({
  selectedGlobalFont,
  onSelectGlobalFont,
}) => {
  const [previewText, setPreviewText] = useState(
    'A tipografia gótica e clássica exige precisão ortográfica em Português (ação, coração, século) e English (forensic typography).',
  );
  const [categoryFilter, setCategoryFilter] = useState<string>('Todas');

  const categories = ['Todas', ...Array.from(new Set(FONT_CATALOG.map((f) => f.category)))];
  const visibleFonts =
    categoryFilter === 'Todas'
      ? FONT_CATALOG
      : FONT_CATALOG.filter((f) => f.category === categoryFilter);

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-8 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="space-y-1.5 max-w-2xl">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Biblioteca Tipográfica para Reconstrução OCR
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Treze famílias tipográficas embarcadas localmente para reconhecimento e reconstrução fiel de livros góticos, edições históricas, manuscritos cursivos, documentos datilografados e obras contemporâneas em Português e Inglês.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onSelectGlobalFont('auto')}
          className={`px-4 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
            selectedGlobalFont === 'auto'
              ? 'bg-blue-700 text-white border-blue-700'
              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
          }`}
        >
          {selectedGlobalFont === 'auto' ? 'Detecção Automática Ativa' : 'Restaurar Detecção Automática'}
        </button>
      </div>

      {/* Live Specimen Tester & Category Filter */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-slate-700">
            Texto de Prova para Comparação Tipográfica (PT-BR / EN)
          </span>
          <input
            type="text"
            value={previewText}
            onChange={(e) => setPreviewText(e.target.value)}
            className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            placeholder="Digite um trecho para testar nas 13 fontes embarcadas..."
          />
        </label>

        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategoryFilter(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                categoryFilter === cat
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Clean Architectural Specimen Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {visibleFonts.map((font) => {
          const isSelected = selectedGlobalFont === font.key;
          return (
            <div
              key={font.key}
              className={`bg-white border rounded-xl p-5 flex flex-col justify-between gap-4 transition-colors ${
                isSelected ? 'border-blue-700 ring-1 ring-blue-700/15' : 'border-slate-200'
              }`}
            >
              <div className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">{font.label}</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {font.category} <span aria-hidden="true">·</span> Unicode PT-BR / EN
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectGlobalFont(isSelected ? 'auto' : font.key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                      isSelected
                        ? 'bg-blue-700 text-white border-blue-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {isSelected ? 'Padrão do Documento' : 'Definir como Padrão'}
                  </button>
                </div>

                <div
                  className="p-4 rounded-lg bg-slate-50 border border-slate-100 text-slate-900 text-xl leading-snug min-h-[84px] [overflow-wrap:anywhere]"
                  style={{ fontFamily: font.cssFamily }}
                >
                  {previewText || font.sampleText}
                </div>
              </div>

              <p className="text-xs text-slate-600 leading-relaxed">{font.description}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
};
