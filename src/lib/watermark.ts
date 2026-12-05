/** Fades colored backgrounds while keeping dark neutral ink legible for OCR. */
export function attenuateWatermark(pixels: Uint8ClampedArray) {
  for (let i = 0; i < pixels.length; i += 4) {
    const lightest = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    const darkest = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
    const chroma = lightest - darkest;
    // The lightest channel is typically brighter for dyed paper and illustrations
    // than for neutral ink. Fade colored midtones without introducing a hard threshold.
    const light = lightest + chroma * 0.65 * Math.min(1, lightest / 136);
    const gray = (light - 58) * (255 / (218 - 58));
    pixels[i] = pixels[i + 1] = pixels[i + 2] = gray;
  }
}
