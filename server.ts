import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY não configurada no ambiente do servidor.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const VALID_FONT_KEYS = [
  'eb-garamond',
  'crimson-pro',
  'cormorant-garamond',
  'playfair-display',
  'libre-baskerville',
  'zilla-slab',
  'unifrakturmaguntia',
  'pirata-one',
  'dancing-script',
  'plus-jakarta-sans',
  'dm-sans',
  'courier-prime',
  'jetbrains-mono',
] as const;

const OCR_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    detectedLanguage: {
      type: Type.STRING,
      description: 'Detected language: pt-BR, en, or mixed.',
    },
    dominantFontFamily: {
      type: Type.STRING,
      description: `Closest font key from: ${VALID_FONT_KEYS.join(', ')}`,
    },
    paperTintHex: {
      type: Type.STRING,
      description: 'Clean background paper hex color, e.g. #FFFFFF or #F7F2E7.',
    },
    illustrations: {
      type: Type.ARRAY,
      description: 'Non-text drawings, engravings, diagrams, photos, or ornaments [ymin, xmin, ymax, xmax] 0-1000.',
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          kind: {
            type: Type.STRING,
            description: 'drawing, engraving, diagram, photo, ornament, border, or signature',
          },
          ymin: { type: Type.INTEGER },
          xmin: { type: Type.INTEGER },
          ymax: { type: Type.INTEGER },
          xmax: { type: Type.INTEGER },
        },
        required: ['label', 'kind', 'ymin', 'xmin', 'ymax', 'xmax'],
      },
    },
    textBlocks: {
      type: Type.ARRAY,
      description: 'Readable text blocks in reading order.',
      items: {
        type: Type.OBJECT,
        properties: {
          text: { type: Type.STRING },
          role: { type: Type.STRING },
          fontKey: { type: Type.STRING },
          fontWeight: { type: Type.STRING },
          fontStyle: { type: Type.STRING },
          alignment: { type: Type.STRING },
          fontSizePt: { type: Type.NUMBER },
          colorHex: { type: Type.STRING },
          ymin: { type: Type.INTEGER },
          xmin: { type: Type.INTEGER },
          ymax: { type: Type.INTEGER },
          xmax: { type: Type.INTEGER },
          confidence: { type: Type.NUMBER },
        },
        required: [
          'text',
          'role',
          'fontKey',
          'fontWeight',
          'fontStyle',
          'alignment',
          'fontSizePt',
          'colorHex',
          'ymin',
          'xmin',
          'ymax',
          'xmax',
          'confidence',
        ],
      },
    },
  },
  required: ['detectedLanguage', 'dominantFontFamily', 'paperTintHex', 'illustrations', 'textBlocks'],
};

interface OcrRequestBody {
  imageBase64?: string;
  mimeType?: string;
  pageNumber?: number;
  languageMode?: 'auto' | 'pt-BR' | 'en';
  fontHint?: string;
  precisionMode?: 'fast' | 'balanced' | 'maximum' | 'heavy';
  pageWidthPt?: number;
  pageHeightPt?: number;
}

function isAuthError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403');
}

function isDemandOrTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('timeout') ||
    msg.includes('aborted')
  );
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timeout (${label})`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runOcrModelAttempt(
  ai: GoogleGenAI,
  model: string,
  thinkingLevel: ThinkingLevel,
  mimeType: string,
  cleanBase64: string,
  systemInstruction: string,
  pageNumber: number,
  pageWidthPt: number,
  pageHeightPt: number,
  timeoutMs: number,
) {
  return await withTimeout(
    ai.models.generateContent({
      model,
      contents: {
        parts: [
          {
            inlineData: {
              mimeType,
              data: cleanBase64,
            },
          },
          {
            text: `Extract OCR layout JSON for scanned page ${pageNumber} (${Math.round(pageWidthPt)}x${Math.round(pageHeightPt)}pt).`,
          },
        ],
      },
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: OCR_RESPONSE_SCHEMA,
        thinkingConfig: {
          thinkingLevel,
        },
      },
    }),
    timeoutMs,
    model,
  );
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '20mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/ocr-page', async (req, res) => {
    try {
      const body = req.body as OcrRequestBody;
      const {
        imageBase64,
        mimeType = 'image/jpeg',
        pageNumber = 1,
        languageMode = 'auto',
        fontHint = 'auto',
        precisionMode = 'fast',
        pageWidthPt = 595,
        pageHeightPt = 842,
      } = body;

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({ error: 'Imagem da página não fornecida.' });
        return;
      }

      if (!['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)) {
        res.status(400).json({ error: 'Formato de imagem inválido.' });
        return;
      }

      const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '');
      const ai = getGeminiClient();

      const languageInstruction =
        languageMode === 'pt-BR'
          ? 'Language: Brazilian Portuguese (pt-BR). Preserve exact accents (á, à, â, ã, é, ê, í, ó, ô, õ, ú, ç) and valid Portuguese words.'
          : languageMode === 'en'
            ? 'Language: English (en). Preserve valid English spelling.'
            : 'Language: pt-BR and/or English. Verify exact spelling and Portuguese diacritics without inventing words.';

      const fontHintInstruction =
        fontHint && fontHint !== 'auto'
          ? `Document font hint: "${fontHint}". Pay attention to gothic/blackletter ligatures (ſ/f, c/e, n/u) or historical serifs.`
          : 'Auto-classify fontKey per text block.';

      const systemInstruction = `Forensic archival OCR engine.
Rules:
1. Transcribe ONLY visible text verbatim; never invent or fabricate words. Verify Portuguese diacritics and English spelling. If the page is purely an image, drawing, cover art, or illustration with NO readable text, return "textBlocks": [] and put the artwork in "illustrations".
2. Put ONLY isolated non-text artwork (drawings, engravings, illustrations, diagrams, photos) into "illustrations" with tight [ymin, xmin, ymax, xmax] 0-1000 bounds. NEVER include full-page frames/borders, margins, or boxes that contain paragraphs, headings, or body text inside "illustrations".
3. Return "textBlocks" in reading order with tight, non-overlapping [ymin, xmin, ymax, xmax] 0-1000 bounds and accurate fontSizePt relative to ${Math.round(pageWidthPt)}x${Math.round(pageHeightPt)}pt.
4. Choose fontKey from: ${VALID_FONT_KEYS.join(', ')}.
${languageInstruction}
${fontHintInstruction}`;

      // Route to fastest stable model chain with automatic fallback on high demand / 503 / 429 / timeout
      const attemptPlan: Array<{ model: string; thinking: ThinkingLevel; timeoutMs: number }> =
        precisionMode === 'heavy'
          ? [
              { model: 'gemini-4-hydrogen', thinking: ThinkingLevel.HIGH, timeoutMs: 55000 },
              { model: 'gemini-3.1-flash-lite', thinking: ThinkingLevel.MEDIUM, timeoutMs: 38000 },
            ]
          : precisionMode === 'fast'
            ? [
                { model: 'gemini-3.1-flash-lite', thinking: ThinkingLevel.MINIMAL, timeoutMs: 20000 },
                { model: 'gemini-4-hydrogen', thinking: ThinkingLevel.LOW, timeoutMs: 24000 },
              ]
            : precisionMode === 'balanced'
              ? [
                  { model: 'gemini-4-hydrogen', thinking: ThinkingLevel.LOW, timeoutMs: 22000 },
                  { model: 'gemini-3.1-flash-lite', thinking: ThinkingLevel.MINIMAL, timeoutMs: 20000 },
                ]
              : [
                  { model: 'gemini-4-hydrogen', thinking: ThinkingLevel.MEDIUM, timeoutMs: 28000 },
                  { model: 'gemini-3.1-flash-lite', thinking: ThinkingLevel.LOW, timeoutMs: 22000 },
                ];

      let result = null;
      let lastErr: unknown = null;

      for (let i = 0; i < attemptPlan.length; i++) {
        const plan = attemptPlan[i];
        try {
          result = await runOcrModelAttempt(
            ai,
            plan.model,
            plan.thinking,
            mimeType,
            cleanBase64,
            systemInstruction,
            pageNumber,
            pageWidthPt,
            pageHeightPt,
            plan.timeoutMs,
          );
          break;
        } catch (err) {
          lastErr = err;
          if (isAuthError(err)) {
            throw err;
          }
          if (isDemandOrTransientError(err) && i < attemptPlan.length - 1) {
            // Brief jittered pause before seamlessly switching to fallback model
            await new Promise((r) => setTimeout(r, 450 + Math.floor(Math.random() * 350)));
            continue;
          }
          throw err;
        }
      }

      if (!result) {
        throw lastErr || new Error('Nenhum modelo respondeu à requisição de OCR.');
      }

      const rawText = (result.text ?? '{}').trim();
      let parsed: {
        detectedLanguage?: string;
        dominantFontFamily?: string;
        paperTintHex?: string;
        illustrations?: Array<{ label?: string; kind?: string; ymin: number; xmin: number; ymax: number; xmax: number }>;
        textBlocks?: Array<Record<string, unknown>>;
      };
      try {
        parsed = JSON.parse(rawText);
      } catch {
        res.status(502).json({ error: 'Resposta estruturada inválida retornada pelo motor de OCR.' });
        return;
      }

      // Sanitize: drop oversized page-frame/border boxes or boxes that enclose text blocks
      const cleanBlocks = (Array.isArray(parsed.textBlocks) ? parsed.textBlocks : []).filter(
        (b) => typeof b.text === 'string' && b.text.trim().length > 0,
      );
      const cleanIllustrations = (Array.isArray(parsed.illustrations) ? parsed.illustrations : []).filter((ill) => {
        const w = Math.max(0, (ill.xmax ?? 0) - (ill.xmin ?? 0));
        const h = Math.max(0, (ill.ymax ?? 0) - (ill.ymin ?? 0));
        const areaRatio = (w * h) / 1_000_000;
        if (w < 12 || h < 12) return false;
        if (ill.kind === 'border' && areaRatio > 0.45) return false;

        // Count how many text blocks lie largely inside this illustration box
        let enclosedTextCount = 0;
        for (const tb of cleanBlocks) {
          const tymin = Number(tb.ymin ?? 0);
          const txmin = Number(tb.xmin ?? 0);
          const tymax = Number(tb.ymax ?? 0);
          const txmax = Number(tb.xmax ?? 0);
          const tcx = (txmin + txmax) / 2;
          const tcy = (tymin + tymax) / 2;
          if (tcx >= ill.xmin && tcx <= ill.xmax && tcy >= ill.ymin && tcy <= ill.ymax) {
            enclosedTextCount++;
          }
        }
        // If a large box (>35% of page) encloses multiple text blocks, it's a page frame, not an isolated drawing
        if (areaRatio > 0.35 && enclosedTextCount >= 2) return false;
        return true;
      });

      res.json({
        ...parsed,
        illustrations: cleanIllustrations,
        textBlocks: cleanBlocks,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro interno ao processar OCR da página.';
      let status = 500;
      let userMessage = msg;

      if (isAuthError(err)) {
        status = 403;
        userMessage = 'Chave de API inválida ou sem permissão. Verifique a chave configurada em Settings > Secrets.';
      } else if (isDemandOrTransientError(err)) {
        status = 503;
        userMessage = 'Alta demanda temporária nos servidores de OCR. A página será reprocessada automaticamente ou tente em modo Rápido.';
      }

      res.status(status).json({ error: userMessage });
    }
  });

  app.post('/api/ocr-crop', async (req, res) => {
    try {
      const {
        imageBase64,
        mimeType = 'image/jpeg',
        languageMode = 'auto',
        fontHint = 'auto',
        cropHeightPt = 60,
      } = req.body as {
        imageBase64?: string;
        mimeType?: string;
        languageMode?: 'auto' | 'pt-BR' | 'en';
        fontHint?: string;
        cropHeightPt?: number;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({ error: 'Recorte da imagem não fornecido.' });
        return;
      }

      const cleanBase64 = imageBase64.replace(/^data:image\/[a-z]+;base64,/, '');
      const ai = getGeminiClient();

      const cropSchema = {
        type: Type.OBJECT,
        properties: {
          text: { type: Type.STRING, description: 'Exact verbatim text transcribed from this zoomed crop.' },
          fontKey: { type: Type.STRING, description: `Closest font key from: ${VALID_FONT_KEYS.join(', ')}` },
          fontWeight: { type: Type.STRING, description: 'normal or bold' },
          fontStyle: { type: Type.STRING, description: 'normal or italic' },
          alignment: { type: Type.STRING, description: 'left, center, right, or justify' },
          fontSizePt: { type: Type.NUMBER, description: 'Estimated font size in PDF points.' },
          colorHex: { type: Type.STRING, description: 'Text ink hex color, e.g. #1A1817.' },
          isIllustration: { type: Type.BOOLEAN, description: 'True if this crop is purely a drawing/artwork without text.' },
        },
        required: ['text', 'fontKey', 'fontWeight', 'fontStyle', 'alignment', 'fontSizePt', 'colorHex', 'isIllustration'],
      };

      const langPrompt =
        languageMode === 'pt-BR'
          ? 'Brazilian Portuguese (pt-BR) with exact diacritics (ç, ã, õ, á, é, í, ó, ú, â, ê, ô).'
          : languageMode === 'en'
            ? 'English (en).'
            : 'Brazilian Portuguese (pt-BR) or English (en).';

      const sysPrompt = `Zoomed forensic OCR inspector. Transcribe ONLY the exact text visible in this cropped region (${langPrompt}). Never hallucinate words. Font hint: ${fontHint}. Estimated box height in PDF points: ${Math.round(cropHeightPt)}pt. Choose fontKey from: ${VALID_FONT_KEYS.join(', ')}.`;

      let result = null;
      const models = [
        { model: 'gemini-4-hydrogen', thinking: ThinkingLevel.LOW },
        { model: 'gemini-3.1-flash-lite', thinking: ThinkingLevel.MINIMAL },
      ];

      for (let i = 0; i < models.length; i++) {
        try {
          result = await withTimeout(
            ai.models.generateContent({
              model: models[i].model,
              contents: {
                parts: [
                  { inlineData: { mimeType, data: cleanBase64 } },
                  { text: 'Transcribe this zoomed crop accurately.' },
                ],
              },
              config: {
                systemInstruction: sysPrompt,
                responseMimeType: 'application/json',
                responseSchema: cropSchema,
                thinkingConfig: { thinkingLevel: models[i].thinking },
              },
            }),
            18000,
            models[i].model,
          );
          break;
        } catch (err) {
          if (isAuthError(err) || i === models.length - 1) throw err;
        }
      }

      const raw = (result?.text ?? '{}').trim();
      res.json(JSON.parse(raw));
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Erro ao ler o trecho selecionado.';
      res.status(isAuthError(err) ? 403 : 500).json({ error: msg });
    }
  });

  if (isProd) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FolioOCR Studio server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
