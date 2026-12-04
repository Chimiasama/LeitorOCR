import type { LanguageMode, PrecisionMode } from '../types/ocr';

export interface OcrTimings {
  queueMs?: number;
  setupMs?: number;
  recognitionMs?: number;
  layoutMs?: number;
}

export interface OcrSample extends OcrTimings {
  page: number;
  engine: 'visual' | 'tesseract';
  worker: number;
  startOffsetMs: number;
  language: LanguageMode;
  mode: PrecisionMode;
  enhanced: boolean;
  requestedDpi: number;
  pixels?: [number, number];
  effectiveDpi?: number;
  preparationMs?: number;
  totalMs: number;
  status: 'ok' | 'blank' | 'render-error' | 'ocr-error' | 'no-text' | 'image';
}

const metrics = [
  ['preparationMs', 'Preparar imagem (PDF, contraste e JPEG)'],
  ['queueMs', 'Espera do motor'],
  ['setupMs', 'Configurar motor (inclui inicialização quando necessária)'],
  ['recognitionMs', 'Reconhecer texto (inclui decodificação da imagem)'],
  ['layoutMs', 'Organizar blocos'],
  ['totalMs', 'Total por página'],
] as const;

export function formatOcrDiagnostics(
  samples: readonly OcrSample[],
  environment: { version: string; platform: string; logicalProcessors: number; pageCount: number; fileSizeBytes: number },
): string {
  const lines = [
    'LeitorOCR — diagnóstico de desempenho do OCR',
    `Versão: ${environment.version}`,
    `Plataforma: ${environment.platform}`,
    `Processadores lógicos disponíveis: ${environment.logicalProcessors}`,
    `PDF: ${environment.pageCount} páginas · ${environment.fileSizeBytes} bytes`,
    `Tentativas: ${samples.length} · com texto: ${samples.filter((sample) => sample.status === 'ok').length} · em branco: ${samples.filter((sample) => sample.status === 'blank').length}`,
    '',
    'Resumo de tempo (ms). Cada etapa inclui apenas as tentativas que chegaram a ela.',
    'Etapa | amostras | média | mediana | p90',
  ];
  for (const [key, label] of metrics) {
    const times = samples.flatMap((sample) => sample[key] ?? []).sort((a, b) => a - b);
    if (!times.length) continue;
    const percentile = (fraction: number) => times[Math.ceil(fraction * times.length) - 1];
    const mean = times.reduce((sum, value) => sum + value, 0) / times.length;
    const middle = Math.floor(times.length / 2);
    const median = times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
    lines.push(`${label} | ${times.length} | ${mean.toFixed(1)} | ${median.toFixed(1)} | ${percentile(0.9).toFixed(1)}`);
  }
  lines.push('', 'Tentativas em ordem de início. Início e duração em ms.',
    'página | motor nº | início da tentativa | motor | idioma | modo | contraste | DPI de leitura | DPI efetivo | pixels | estado | preparo | espera | motor | OCR | blocos | total');
  for (const sample of [...samples].sort((a, b) => a.startOffsetMs - b.startOffsetMs)) {
    lines.push([
      sample.page, sample.worker, sample.startOffsetMs.toFixed(1), sample.engine, sample.language, sample.mode, sample.enhanced ? 'sim' : 'não', sample.requestedDpi,
      sample.effectiveDpi?.toFixed(1), sample.pixels?.join('x'), sample.status,
      ...metrics.map(([key]) => sample[key]?.toFixed(1)),
    ].map((value) => value ?? '—').join(' | '));
  }
  return lines.join('\r\n') + '\r\n';
}
