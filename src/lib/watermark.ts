/**
 * Fades colored and neutral-gray watermarks / textured backgrounds while keeping dark ink crisp for OCR.
 * When width & height are provided, estimates local illumination via a fast downsampled morphological
 * background envelope so even grayscale watermarks behind dark text are lifted to clean white.
 */
export function attenuateWatermark(pixels: Uint8ClampedArray, width?: number, height?: number) {
  const pixelCount = pixels.length >>> 2;
  const lum = new Uint8ClampedArray(pixelCount);

  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    const lightest = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    const darkest = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    const chroma = lightest - darkest;
    // Fade colored midtones without introducing a hard threshold.
    const light = lightest + chroma * 0.65 * Math.min(1, lightest / 136);
    const gray = Math.max(0, Math.min(255, (light - 58) * (255 / (218 - 58))));
    lum[p] = gray;
    pixels[i] = pixels[i + 1] = pixels[i + 2] = gray;
  }

  if (!width || !height || width < 16 || height < 16) {
    return;
  }

  // Stage 2: Downsampled morphological background estimation (removes grayscale & diagonal watermarks)
  const block = Math.max(3, Math.min(6, Math.round(Math.max(width, height) / 480)));
  const dsW = Math.max(1, Math.ceil(width / block));
  const dsH = Math.max(1, Math.ceil(height / block));
  const ds = new Uint8Array(dsW * dsH);

  // Max-pool within each block suppresses thin dark glyph strokes, keeping surrounding paper/watermark luminance
  for (let dy = 0; dy < dsH; dy++) {
    const y0 = dy * block;
    const y1 = Math.min(height, y0 + block);
    for (let dx = 0; dx < dsW; dx++) {
      const x0 = dx * block;
      const x1 = Math.min(width, x0 + block);
      let maxVal = 0;
      for (let y = y0; y < y1; y++) {
        const rowOffset = y * width;
        for (let x = x0; x < x1; x++) {
          const v = lum[rowOffset + x];
          if (v > maxVal) maxVal = v;
        }
      }
      ds[dy * dsW + dx] = maxVal;
    }
  }

  // Separable dilation (r=3) + mild erosion (r=1) bridges wide glyph interiors & thick headings
  const dilateH = new Uint8Array(dsW * dsH);
  const dilateV = new Uint8Array(dsW * dsH);
  const bg = new Uint8Array(dsW * dsH);
  const rDil = 3;

  for (let y = 0; y < dsH; y++) {
    const row = y * dsW;
    for (let x = 0; x < dsW; x++) {
      let m = 0;
      const start = Math.max(0, x - rDil);
      const end = Math.min(dsW - 1, x + rDil);
      for (let k = start; k <= end; k++) {
        const v = ds[row + k];
        if (v > m) m = v;
      }
      dilateH[row + x] = m;
    }
  }

  for (let y = 0; y < dsH; y++) {
    const start = Math.max(0, y - rDil);
    const end = Math.min(dsH - 1, y + rDil);
    for (let x = 0; x < dsW; x++) {
      let m = 0;
      for (let k = start; k <= end; k++) {
        const v = dilateH[k * dsW + x];
        if (v > m) m = v;
      }
      dilateV[y * dsW + x] = m;
    }
  }

  // Smooth erosion (3x3 average/min blend) to avoid sharp halo steps
  for (let y = 0; y < dsH; y++) {
    for (let x = 0; x < dsW; x++) {
      let sum = 0;
      let count = 0;
      for (let ky = Math.max(0, y - 1); ky <= Math.min(dsH - 1, y + 1); ky++) {
        for (let kx = Math.max(0, x - 1); kx <= Math.min(dsW - 1, x + 1); kx++) {
          sum += dilateV[ky * dsW + kx];
          count++;
        }
      }
      bg[y * dsW + x] = Math.round(sum / count);
    }
  }

  const ratios = new Uint8Array(pixelCount);

  // Divide pixel luminance by local background envelope & lift faint watermark residue to white
  for (let y = 0; y < height; y++) {
    const fy = Math.min(dsH - 1, y / block);
    const y0 = Math.floor(fy);
    const y1 = Math.min(dsH - 1, y0 + 1);
    const ty = fy - y0;
    const rowOffset = y * width;

    for (let x = 0; x < width; x++) {
      const fx = Math.min(dsW - 1, x / block);
      const x0 = Math.floor(fx);
      const x1 = Math.min(dsW - 1, x0 + 1);
      const tx = fx - x0;

      const b00 = bg[y0 * dsW + x0];
      const b10 = bg[y0 * dsW + x1];
      const b01 = bg[y1 * dsW + x0];
      const b11 = bg[y1 * dsW + x1];
      const localBg =
        b00 * (1 - tx) * (1 - ty) +
        b10 * tx * (1 - ty) +
        b01 * (1 - tx) * ty +
        b11 * tx * ty;

      const denom = Math.max(92, localBg);
      const p = rowOffset + x;
      const ratio = Math.min(255, Math.round((lum[p] * 255) / denom));
      ratios[p] = ratio;
    }
  }

  // Detect proximity (2px Chebyshev radius) to actual dark ink strokes (ratio < 105)
  // so anti-aliased glyph edges remain crisp while gray watermark strokes lift to white.
  const nearInk = new Uint8Array(pixelCount);
  for (let y = 0; y < height; y++) {
    const yMin = Math.max(0, y - 2);
    const yMax = Math.min(height - 1, y + 2);
    const rowOffset = y * width;
    for (let x = 0; x < width; x++) {
      if (ratios[rowOffset + x] >= 105) continue;
      const xMin = Math.max(0, x - 2);
      const xMax = Math.min(width - 1, x + 2);
      for (let ky = yMin; ky <= yMax; ky++) {
        const kRow = ky * width;
        for (let kx = xMin; kx <= xMax; kx++) {
          nearInk[kRow + kx] = 1;
        }
      }
    }
  }

  for (let p = 0; p < pixelCount; p++) {
    const ratio = ratios[p];
    let cleaned: number;
    if (ratio >= 212) {
      cleaned = 255;
    } else if (!nearInk[p] && ratio >= 122) {
      // Gray watermark / stamp residue away from dark ink: lift cleanly toward white
      cleaned = Math.min(255, 224 + Math.round(((ratio - 122) / 90) * 31));
    } else {
      cleaned = Math.max(0, Math.min(255, Math.round(((ratio - 22) / 190) * 255)));
    }
    const idx = p * 4;
    pixels[idx] = pixels[idx + 1] = pixels[idx + 2] = cleaned;
  }
}
