import React, { useEffect, useRef } from 'react';

interface CroppedIllustrationProps {
  pageImageUrl: string;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
  label: string;
}

export const CroppedIllustration: React.FC<CroppedIllustrationProps> = ({
  pageImageUrl,
  ymin,
  xmin,
  ymax,
  xmax,
  label,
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
    };
    img.src = pageImageUrl;
    return () => {
      cancelled = true;
    };
  }, [pageImageUrl, ymin, xmin, ymax, xmax]);

  return (
    <canvas
      ref={canvasRef}
      aria-label={label}
      className="block h-auto max-w-full object-contain"
    />
  );
};
