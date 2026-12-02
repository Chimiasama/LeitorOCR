import React, { useEffect, useRef } from 'react';
import type { TextBlock } from '../types/ocr';

interface CroppedIllustrationProps {
  pageImageUrl: string;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  label: string;
  paperTintHex?: string;
  textBlocks?: TextBlock[];
}

export const CroppedIllustration: React.FC<CroppedIllustrationProps> = ({
  pageImageUrl,
  ymin,
  xmin,
  ymax,
  xmax,
  label,
  paperTintHex = '#FCFBF7',
  textBlocks = [],
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled || !canvasRef.current) return;
      const sx = Math.max(0, Math.floor((xmin / 1000) * img.naturalWidth));
      const sy = Math.max(0, Math.floor((ymin / 1000) * img.naturalHeight));
      const ex = Math.min(img.naturalWidth, Math.ceil((xmax / 1000) * img.naturalWidth));
      const ey = Math.min(img.naturalHeight, Math.ceil((ymax / 1000) * img.naturalHeight));
      const sw = Math.max(1, ex - sx);
      const sh = Math.max(1, ey - sy);

      const canvas = canvasRef.current;
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

      // Erase any overlapping scanned text block rectangles so original image text never shows behind OCR text
      ctx.fillStyle = paperTintHex || '#FCFBF7';
      for (const blk of textBlocks) {
        const bx0 = Math.floor((blk.xmin / 1000) * img.naturalWidth) - sx - 2;
        const by0 = Math.floor((blk.ymin / 1000) * img.naturalHeight) - sy - 2;
        const bx1 = Math.ceil((blk.xmax / 1000) * img.naturalWidth) - sx + 2;
        const by1 = Math.ceil((blk.ymax / 1000) * img.naturalHeight) - sy + 2;

        const ix0 = Math.max(0, bx0);
        const iy0 = Math.max(0, by0);
        const ix1 = Math.min(sw, bx1);
        const iy1 = Math.min(sh, by1);
        if (ix1 > ix0 && iy1 > iy0) {
          ctx.fillRect(ix0, iy0, ix1 - ix0, iy1 - iy0);
        }
      }
    };
    img.src = pageImageUrl;
    return () => {
      cancelled = true;
    };
  }, [pageImageUrl, ymin, xmin, ymax, xmax, paperTintHex, textBlocks]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={label}
      className="w-full h-full block object-contain"
    />
  );
};
