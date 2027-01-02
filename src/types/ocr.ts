export type FontKey =
  | 'eb-garamond'
  | 'crimson-pro'
  | 'cormorant-garamond'
  | 'playfair-display'
  | 'libre-baskerville'
  | 'zilla-slab'
  | 'unifrakturmaguntia'
  | 'pirata-one'
  | 'dancing-script'
  | 'plus-jakarta-sans'
  | 'dm-sans'
  | 'courier-prime'
  | 'jetbrains-mono';

export type LanguageMode = 'auto' | 'pt-BR' | 'en';
export type PrecisionMode = 'fast' | 'balanced' | 'maximum' | 'heavy';
export type ExportMode = 'reconstructed' | 'searchable-overlay' | 'preserve-scan';

export interface IllustrationRegion {
  id: string;
  label: string;
  kind: 'drawing' | 'engraving' | 'diagram' | 'photo' | 'ornament' | 'border' | 'signature' | string;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export type TextEffect = 'bold' | 'italic' | 'underline' | 'strikethrough';
export type TextEffects = Record<TextEffect, boolean>;
export interface TextFormatRange { start: number; end: number; effects: Partial<TextEffects> }

export interface TextBlock {
  id: string;
  text: string;
  formats?: TextFormatRange[];
  lines?: Array<{ text: string; xmin: number; xmax: number; ymin: number; ymax: number }>;
  role: 'title' | 'heading' | 'body' | 'caption' | 'footnote' | 'header' | 'quote' | 'dropcap' | string;
  fontKey: FontKey;
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  underline?: boolean;
  strikethrough?: boolean;
  sourceBox?: NormalizedBox;
  alignment: 'left' | 'center' | 'right' | 'justify';
  fontSizePt: number;
  colorHex: string;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  confidence: number;
}

export interface NormalizedBox { xmin: number; xmax: number; ymin: number; ymax: number }

export interface OcrSelection {
  box: NormalizedBox;
  polygon?: ReadonlyArray<{ x: number; y: number }>;
}

export type VisualCandidate = TextBlock & {
  comparison?: { source: 'both' | 'original' | 'filtered'; originalText?: string; engine?: 'tesseract' };
};

export type VisualReview = { state: 'marked' | 'ready' | 'error'; candidates?: VisualCandidate[]; error?: string; reason?: string };

export interface PageOcrResult {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  detectedLanguage: string;
  dominantFontFamily: FontKey;
  paperTintHex: string;
  illustrations: IllustrationRegion[];
  textBlocks: TextBlock[];
  previewImageUrl?: string;
  status: 'pending' | 'processing' | 'done' | 'error' | 'image';
  errorMessage?: string;
  nativeRunId?: string;
  ocrEngine?: 'vision' | 'classic';
  imageTextLayer?: boolean;
  visualReview?: VisualReview;
  aiTriageHash?: string;
  excluded?: boolean;
}

export interface PdfDocumentMeta {
  fileName: string;
  fileSizeBytes: number;
  totalPages: number;
}
