import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/dm-sans/400.css';
import '@fontsource/dm-sans/500.css';
import '@fontsource/dm-sans/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/eb-garamond/400.css';
import '@fontsource/eb-garamond/400-italic.css';
import '@fontsource/eb-garamond/700.css';
import '@fontsource/crimson-pro/400.css';
import '@fontsource/crimson-pro/400-italic.css';
import '@fontsource/crimson-pro/700.css';
import '@fontsource/cormorant-garamond/400.css';
import '@fontsource/cormorant-garamond/400-italic.css';
import '@fontsource/cormorant-garamond/700.css';
import '@fontsource/playfair-display/400.css';
import '@fontsource/playfair-display/400-italic.css';
import '@fontsource/playfair-display/700.css';
import '@fontsource/libre-baskerville/400.css';
import '@fontsource/libre-baskerville/400-italic.css';
import '@fontsource/libre-baskerville/700.css';
import '@fontsource/zilla-slab/400.css';
import '@fontsource/zilla-slab/400-italic.css';
import '@fontsource/zilla-slab/700.css';
import '@fontsource/unifrakturmaguntia/400.css';
import '@fontsource/pirata-one/400.css';
import '@fontsource/dancing-script/400.css';
import '@fontsource/dancing-script/700.css';
import '@fontsource/courier-prime/400.css';
import '@fontsource/courier-prime/400-italic.css';
import '@fontsource/courier-prime/700.css';

import ebGaramondRegular from '@fontsource/eb-garamond/files/eb-garamond-latin-400-normal.woff?url';
import ebGaramondBold from '@fontsource/eb-garamond/files/eb-garamond-latin-700-normal.woff?url';
import ebGaramondItalic from '@fontsource/eb-garamond/files/eb-garamond-latin-400-italic.woff?url';

import crimsonProRegular from '@fontsource/crimson-pro/files/crimson-pro-latin-400-normal.woff?url';
import crimsonProBold from '@fontsource/crimson-pro/files/crimson-pro-latin-700-normal.woff?url';
import crimsonProItalic from '@fontsource/crimson-pro/files/crimson-pro-latin-400-italic.woff?url';

import cormorantRegular from '@fontsource/cormorant-garamond/files/cormorant-garamond-latin-400-normal.woff?url';
import cormorantBold from '@fontsource/cormorant-garamond/files/cormorant-garamond-latin-700-normal.woff?url';
import cormorantItalic from '@fontsource/cormorant-garamond/files/cormorant-garamond-latin-400-italic.woff?url';

import playfairRegular from '@fontsource/playfair-display/files/playfair-display-latin-400-normal.woff?url';
import playfairBold from '@fontsource/playfair-display/files/playfair-display-latin-700-normal.woff?url';
import playfairItalic from '@fontsource/playfair-display/files/playfair-display-latin-400-italic.woff?url';

import baskervilleRegular from '@fontsource/libre-baskerville/files/libre-baskerville-latin-400-normal.woff?url';
import baskervilleBold from '@fontsource/libre-baskerville/files/libre-baskerville-latin-700-normal.woff?url';
import baskervilleItalic from '@fontsource/libre-baskerville/files/libre-baskerville-latin-400-italic.woff?url';

import zillaRegular from '@fontsource/zilla-slab/files/zilla-slab-latin-400-normal.woff?url';
import zillaBold from '@fontsource/zilla-slab/files/zilla-slab-latin-700-normal.woff?url';
import zillaItalic from '@fontsource/zilla-slab/files/zilla-slab-latin-400-italic.woff?url';

import unifrakturRegular from '@fontsource/unifrakturmaguntia/files/unifrakturmaguntia-latin-400-normal.woff?url';
import pirataRegular from '@fontsource/pirata-one/files/pirata-one-latin-400-normal.woff?url';

import dancingRegular from '@fontsource/dancing-script/files/dancing-script-latin-400-normal.woff?url';
import dancingBold from '@fontsource/dancing-script/files/dancing-script-latin-700-normal.woff?url';

import plusJakartaRegular from '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-400-normal.woff?url';
import plusJakartaBold from '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-700-normal.woff?url';
import plusJakartaItalic from '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-400-italic.woff?url';

import dmSansRegular from '@fontsource/dm-sans/files/dm-sans-latin-400-normal.woff?url';
import dmSansBold from '@fontsource/dm-sans/files/dm-sans-latin-700-normal.woff?url';
import dmSansItalic from '@fontsource/dm-sans/files/dm-sans-latin-400-italic.woff?url';

import courierRegular from '@fontsource/courier-prime/files/courier-prime-latin-400-normal.woff?url';
import courierBold from '@fontsource/courier-prime/files/courier-prime-latin-700-normal.woff?url';
import courierItalic from '@fontsource/courier-prime/files/courier-prime-latin-400-italic.woff?url';

import jetbrainsRegular from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff?url';
import jetbrainsBold from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff?url';
import jetbrainsItalic from '@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-italic.woff?url';

import type { FontKey } from '../types/ocr';

export interface FontCatalogEntry {
  key: FontKey;
  label: string;
  category: 'Gótica / Blackletter' | 'Serifa Clássica' | 'Serifa Moderna' | 'Slab Serif' | 'Caligráfica' | 'Sem Serifa' | 'Monoespaçada';
  cssFamily: string;
  sampleText: string;
  description: string;
  urls: {
    regular: string;
    bold: string;
    italic: string;
  };
}

export const FONT_CATALOG: FontCatalogEntry[] = [
  {
    key: 'unifrakturmaguntia',
    label: 'UnifrakturMaguntia (Gótica Fraktur)',
    category: 'Gótica / Blackletter',
    cssFamily: '"UnifrakturMaguntia", serif',
    sampleText: 'Capítulo I · Manuscrito Gótico & Crônicas',
    description: 'Ideal para impressos medievais, gótica alemã Fraktur, textura histórica e capitulares.',
    urls: {
      regular: unifrakturRegular,
      bold: unifrakturRegular,
      italic: unifrakturRegular,
    },
  },
  {
    key: 'pirata-one',
    label: 'Pirata One (Gótica Ornamental)',
    category: 'Gótica / Blackletter',
    cssFamily: '"Pirata One", serif',
    sampleText: 'Títulos Góticos & Edições Históricas',
    description: 'Blackletter condensada de alto contraste para cabeçalhos e frontispícios antigos.',
    urls: {
      regular: pirataRegular,
      bold: pirataRegular,
      italic: pirataRegular,
    },
  },
  {
    key: 'eb-garamond',
    label: 'EB Garamond',
    category: 'Serifa Clássica',
    cssFamily: '"EB Garamond", serif',
    sampleText: 'Edição literária clássica com acentuação integral.',
    description: 'Serifa humanista clássica para livros impressos dos séculos XVI–XX e romances.',
    urls: {
      regular: ebGaramondRegular,
      bold: ebGaramondBold,
      italic: ebGaramondItalic,
    },
  },
  {
    key: 'crimson-pro',
    label: 'Crimson Pro',
    category: 'Serifa Clássica',
    cssFamily: '"Crimson Pro", serif',
    sampleText: 'Texto corrido editorial de alta legibilidade.',
    description: 'Excelente fidelidade para livros acadêmicos, dicionários e tratados longos.',
    urls: {
      regular: crimsonProRegular,
      bold: crimsonProBold,
      italic: crimsonProItalic,
    },
  },
  {
    key: 'cormorant-garamond',
    label: 'Cormorant Garamond',
    category: 'Serifa Clássica',
    cssFamily: '"Cormorant Garamond", serif',
    sampleText: 'Tipografia refinada para obras ilustradas.',
    description: 'Serifa de traços delicados para títulos clássicos, poesia e livros de arte.',
    urls: {
      regular: cormorantRegular,
      bold: cormorantBold,
      italic: cormorantItalic,
    },
  },
  {
    key: 'libre-baskerville',
    label: 'Libre Baskerville',
    category: 'Serifa Moderna',
    cssFamily: '"Libre Baskerville", serif',
    sampleText: 'Impressão transicional nítida e equilibrada.',
    description: 'Projetada para leitura confortável em livros jurídicos, históricos e ensaios.',
    urls: {
      regular: baskervilleRegular,
      bold: baskervilleBold,
      italic: baskervilleItalic,
    },
  },
  {
    key: 'playfair-display',
    label: 'Playfair Display',
    category: 'Serifa Moderna',
    cssFamily: '"Playfair Display", serif',
    sampleText: 'Cabeçalhos Didone de Alto Contraste',
    description: 'Ideal para jornais antigos, revistas, capas de capítulos e títulos solenes.',
    urls: {
      regular: playfairRegular,
      bold: playfairBold,
      italic: playfairItalic,
    },
  },
  {
    key: 'zilla-slab',
    label: 'Zilla Slab',
    category: 'Slab Serif',
    cssFamily: '"Zilla Slab", serif',
    sampleText: 'Serifa mecânica robusta para legendas e manuais.',
    description: 'Para livros técnicos, catálogos industriais e tipografia com serifas retas.',
    urls: {
      regular: zillaRegular,
      bold: zillaBold,
      italic: zillaItalic,
    },
  },
  {
    key: 'dancing-script',
    label: 'Dancing Script (Caligráfica)',
    category: 'Caligráfica',
    cssFamily: '"Dancing Script", cursive',
    sampleText: 'Anotações manuscritas, cartas e assinaturas',
    description: 'Reproduz trechos cursivos, dedicatórias, epígrafes e escrita manual fluida.',
    urls: {
      regular: dancingRegular,
      bold: dancingBold,
      italic: dancingRegular,
    },
  },
  {
    key: 'plus-jakarta-sans',
    label: 'Plus Jakarta Sans',
    category: 'Sem Serifa',
    cssFamily: '"Plus Jakarta Sans", sans-serif',
    sampleText: 'Manuais contemporâneos e diagramas limpos.',
    description: 'Geométrica e precisa para livros didáticos, gráficos modernos e notas.',
    urls: {
      regular: plusJakartaRegular,
      bold: plusJakartaBold,
      italic: plusJakartaItalic,
    },
  },
  {
    key: 'dm-sans',
    label: 'DM Sans',
    category: 'Sem Serifa',
    cssFamily: '"DM Sans", sans-serif',
    sampleText: 'Sem serifa neutra para textos técnicos.',
    description: 'Compacta e clara para tabelas, rótulos de figuras e livros modernos.',
    urls: {
      regular: dmSansRegular,
      bold: dmSansBold,
      italic: dmSansItalic,
    },
  },
  {
    key: 'courier-prime',
    label: 'Courier Prime (Datilografada)',
    category: 'Monoespaçada',
    cssFamily: '"Courier Prime", monospace',
    sampleText: 'Documentos datilografados e processos antigos.',
    description: 'Fiel a máquinas de escrever, roteiros, atas e documentos oficiais.',
    urls: {
      regular: courierRegular,
      bold: courierBold,
      italic: courierItalic,
    },
  },
  {
    key: 'jetbrains-mono',
    label: 'JetBrains Mono',
    category: 'Monoespaçada',
    cssFamily: '"JetBrains Mono", monospace',
    sampleText: 'Código fonte, índices numéricos e listagens.',
    description: 'Monoespaçada contemporânea de altíssima clareza para tabelas e códigos.',
    urls: {
      regular: jetbrainsRegular,
      bold: jetbrainsBold,
      italic: jetbrainsItalic,
    },
  },
];

export const FONT_MAP: Record<FontKey, FontCatalogEntry> = FONT_CATALOG.reduce(
  (acc, item) => {
    acc[item.key] = item;
    return acc;
  },
  {} as Record<FontKey, FontCatalogEntry>,
);

export function resolveFontKey(key: string | undefined): FontKey {
  if (key && key in FONT_MAP) {
    return key as FontKey;
  }
  return 'eb-garamond';
}
