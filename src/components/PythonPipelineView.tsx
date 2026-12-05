import React, { useState } from 'react';
import { Check, Copy, Download, Terminal } from 'lucide-react';
import { PYTHON_OCR_SCRIPT, PYTHON_REQUIREMENTS } from '../lib/pythonOcrScript';

export const PythonPipelineView: React.FC = () => {
  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [dpi, setDpi] = useState(420);
  const [lang, setLang] = useState<'por+eng' | 'por' | 'eng'>('por+eng');
  const [complexFonts, setComplexFonts] = useState(true);
  const [removeWatermark, setRemoveWatermark] = useState(false);
  const [mode, setMode] = useState<'searchable_overlay' | 'reconstruct_clean'>('searchable_overlay');
  const [batchSize, setBatchSize] = useState(20);

  const cliCommand = `python ocr_pdf_pro.py livro_digitalizado.pdf livro_pesquisavel.pdf --dpi ${dpi} --lang ${lang}${
    complexFonts ? ' --complex-fonts' : ''
  }${removeWatermark ? ' --remove-watermark' : ''} --mode ${mode} --batch-size ${batchSize}`;

  const handleCopyScript = async () => {
    await navigator.clipboard.writeText(PYTHON_OCR_SCRIPT);
    setCopiedScript(true);
    setTimeout(() => setCopiedScript(false), 1800);
  };

  const handleCopyCmd = async () => {
    await navigator.clipboard.writeText(cliCommand);
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
  };

  const downloadFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-8 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div className="space-y-1.5 max-w-2xl">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Pipeline Python (PyMuPDF + Tesseract OCR)
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            Script otimizado para processamento local em lote de PDFs digitalizados de 200 a 300+ MB, com consumo constante de memória, pré-processamento OpenCV para fontes góticas/complexas e preservação integral de imagens e posicionamento.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => downloadFile('requirements.txt', PYTHON_REQUIREMENTS)}
            className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            requirements.txt
          </button>
          <button
            type="button"
            onClick={() => downloadFile('ocr_pdf_pro.py', PYTHON_OCR_SCRIPT)}
            className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors inline-flex items-center gap-2 whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Baixar ocr_pdf_pro.py
          </button>
        </div>
      </div>

      {/* Interactive CLI Builder */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Gerador de Comando CLI e Calibração de DPI
          </h2>
          <span className="text-xs text-slate-500 font-mono tabular-nums">
            PyMuPDF (fitz) · Tesseract LSTM (--oem 1)
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Resolução (DPI)</span>
            <select
              value={dpi}
              onChange={(e) => setDpi(Number(e.target.value))}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 font-mono tabular-nums"
            >
              <option value={300}>300 DPI (Padrão Moderno)</option>
              <option value={380}>380 DPI (Alta Precisão)</option>
              <option value={420}>420 DPI (Fontes Góticas / Fraktur)</option>
              <option value={500}>500 DPI (Microtipografia / Notas)</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Idiomas Tesseract</span>
            <select
              value={lang}
              onChange={(e) => setLang(e.target.value as 'por+eng' | 'por' | 'eng')}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="por+eng">Português + Inglês (por+eng)</option>
              <option value="por">Português Brasileiro (por)</option>
              <option value="eng">Inglês (eng)</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Modo de Saída</span>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as 'searchable_overlay' | 'reconstruct_clean')}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="searchable_overlay">Camada Pesquisável (Scan Original)</option>
              <option value="reconstruct_clean">Reconstrução Limpa (Recortar Desenhos)</option>
            </select>
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">Lote / Chunk (300+ MB)</span>
            <select
              value={batchSize}
              onChange={(e) => setBatchSize(Number(e.target.value))}
              className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-900 font-mono tabular-nums"
            >
              <option value={10}>10 páginas / lote (RAM Mínima)</option>
              <option value={20}>20 páginas / lote (Recomendado)</option>
              <option value={35}>35 páginas / lote (Equilibrado)</option>
              <option value={50}>50 páginas / lote (Mais Rápido)</option>
              <option value={0}>0 (Arquivo único)</option>
            </select>
          </label>

          <div className="flex flex-col justify-end gap-2">
            <button
              type="button"
              onClick={() => setComplexFonts((v) => !v)}
              className={`h-10 px-3 text-xs font-medium rounded-lg border transition-colors text-left flex items-center justify-between ${
                complexFonts
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>Fontes Complexas</span>
              <span className="font-mono">{complexFonts ? 'Ativo' : 'Off'}</span>
            </button>
            <button
              type="button"
              onClick={() => setRemoveWatermark((v) => !v)}
              className={`h-10 px-3 text-xs font-medium rounded-lg border transition-colors text-left flex items-center justify-between ${
                removeWatermark
                  ? 'bg-blue-50 border-blue-200 text-blue-800'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <span>Remover Marca d&rsquo;água</span>
              <span className="font-mono">{removeWatermark ? 'Ativo' : 'Off'}</span>
            </button>
          </div>
        </div>

        <div className="bg-slate-900 text-slate-100 rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <Terminal className="w-4 h-4 text-slate-400 shrink-0" />
            <code className="text-xs font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">{cliCommand}</code>
          </div>
          <button
            type="button"
            onClick={handleCopyCmd}
            className="px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {copiedCmd ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedCmd ? 'Copiado' : 'Copiar'}
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-2 text-xs text-slate-600 border-t border-slate-100">
          <div className="space-y-1">
            <p className="font-semibold text-slate-900">1. Dependências do Sistema</p>
            <p className="font-mono text-slate-700 [overflow-wrap:anywhere]">
              sudo apt install tesseract-ocr tesseract-ocr-por tesseract-ocr-eng tesseract-ocr-deu-frak
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold text-slate-900">2. Instalação Python</p>
            <p className="font-mono text-slate-700 [overflow-wrap:anywhere]">
              pip install -r requirements.txt
            </p>
          </div>
          <div className="space-y-1">
            <p className="font-semibold text-slate-900">3. Lotes em Disco para 300+ MB</p>
            <p>
              Divide em chunks sem perda, executa OCR lote a lote liberando o cache do MuPDF (`store_shrink`) e mescla preservando as imagens originais.
            </p>
          </div>
        </div>
      </section>

      {/* Full Source Code Viewer */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span className="font-mono font-semibold text-slate-900">ocr_pdf_pro.py</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">{PYTHON_OCR_SCRIPT.split('\n').length} linhas</span>
          </div>
          <button
            type="button"
            onClick={handleCopyScript}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            {copiedScript ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            {copiedScript ? 'Código copiado' : 'Copiar código completo'}
          </button>
        </div>
        <pre className="p-5 overflow-x-auto text-xs font-mono leading-relaxed text-slate-800 max-h-[560px] overflow-y-auto bg-white">
          <code>{PYTHON_OCR_SCRIPT}</code>
        </pre>
      </section>
    </div>
  );
};
