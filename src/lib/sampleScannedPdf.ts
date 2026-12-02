import { PDFDocument } from 'pdf-lib';

/**
 * Creates a genuine image-only scanned PDF (zero text layer, pure rasterized scan)
 * featuring Gothic headings, Portuguese & English paragraphs, and a botanical/geometric line drawing.
 * Ideal for immediately verifying OCR, font recognition, and drawing preservation.
 */
export async function generateSampleScannedPdf(): Promise<File> {
  const pdfDoc = await PDFDocument.create();

  // Ensure webfonts are loaded before drawing to canvas
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }

  // Page 1: Gothic title + botanical illustration + Portuguese literary text
  const page1Canvas = document.createElement('canvas');
  page1Canvas.width = 1240;
  page1Canvas.height = 1754;
  const ctx1 = page1Canvas.getContext('2d')!;

  // Aged archival paper background with subtle grain
  ctx1.fillStyle = '#F6F1E4';
  ctx1.fillRect(0, 0, page1Canvas.width, page1Canvas.height);

  // Subtle scan border frame
  ctx1.strokeStyle = '#3B342B';
  ctx1.lineWidth = 3;
  ctx1.strokeRect(72, 72, 1096, 1610);

  // Gothic Blackletter Title
  ctx1.fillStyle = '#1E1A16';
  ctx1.font = '56px "UnifrakturMaguntia", serif';
  ctx1.textAlign = 'center';
  ctx1.fillText('Tratado de Botânica & Tipografia', 620, 185);

  ctx1.fillStyle = '#6E1E1E';
  ctx1.font = 'italic 28px "EB Garamond", serif';
  ctx1.fillText('Edição Ilustrada Bilíngue — Folha I', 620, 238);

  // Hand-drawn botanical engraving illustration in center
  ctx1.save();
  ctx1.translate(620, 520);
  ctx1.strokeStyle = '#231F1B';
  ctx1.lineWidth = 2.5;
  ctx1.strokeRect(-260, -210, 520, 420);

  // Stem & leaves engraving
  ctx1.beginPath();
  ctx1.moveTo(0, 175);
  ctx1.bezierCurveTo(-18, 60, 14, -50, 0, -165);
  ctx1.stroke();

  const leaves = [
    { y: 70, dir: -1, len: 135, angle: -0.45 },
    { y: 15, dir: 1, len: 145, angle: 0.42 },
    { y: -45, dir: -1, len: 120, angle: -0.5 },
    { y: -95, dir: 1, len: 105, angle: 0.48 },
  ];
  for (const leaf of leaves) {
    ctx1.save();
    ctx1.translate(0, leaf.y);
    ctx1.rotate(leaf.angle);
    ctx1.beginPath();
    ctx1.moveTo(0, 0);
    ctx1.quadraticCurveTo(leaf.dir * leaf.len * 0.55, -36, leaf.dir * leaf.len, 0);
    ctx1.quadraticCurveTo(leaf.dir * leaf.len * 0.55, 36, 0, 0);
    ctx1.stroke();
    ctx1.beginPath();
    ctx1.moveTo(0, 0);
    ctx1.lineTo(leaf.dir * leaf.len * 0.85, 0);
    ctx1.stroke();
    ctx1.restore();
  }

  // Blossom petals at top
  for (let i = 0; i < 8; i++) {
    ctx1.save();
    ctx1.translate(0, -165);
    ctx1.rotate((i * Math.PI) / 4);
    ctx1.beginPath();
    ctx1.ellipse(0, -26, 11, 22, 0, 0, Math.PI * 2);
    ctx1.stroke();
    ctx1.restore();
  }
  ctx1.restore();

  // Caption below illustration
  ctx1.fillStyle = '#3B342B';
  ctx1.font = 'italic 22px "EB Garamond", serif';
  ctx1.textAlign = 'center';
  ctx1.fillText('Figura 1.1 — Espécime herbáceo desenhado a bico de pena.', 620, 775);

  // Portuguese body text
  ctx1.fillStyle = '#1E1A16';
  ctx1.font = '30px "EB Garamond", serif';
  ctx1.textAlign = 'left';
  const ptLines = [
    'A preservação de livros raros e manuscritos exige atenção rigorosa à',
    'acentuação da língua portuguesa, diferenciando com clareza vogais',
    'nasais, cedilhas e ligaduras antigas. Quando uma obra contém gravuras',
    'e desenhos originais, o processo de digitalização deve isolar cada',
    'ilustração sem deformar seus traços nem confundir ornamentos com letras.',
    '',
    'In addition, bilingual archival editions frequently alternate between',
    'Portuguese commentary and English technical notes, demanding exact',
    'orthographic verification and faithful typographic reconstruction.',
  ];
  ptLines.forEach((line, idx) => {
    ctx1.fillText(line, 130, 880 + idx * 52);
  });

  // Footer
  ctx1.font = '22px "Courier Prime", monospace';
  ctx1.textAlign = 'center';
  ctx1.fillText('Página 1 · Acervo Tipográfico Histórico', 620, 1620);

  // Page 2: Technical English + Architectural Diagram + Script Quote
  const page2Canvas = document.createElement('canvas');
  page2Canvas.width = 1240;
  page2Canvas.height = 1754;
  const ctx2 = page2Canvas.getContext('2d')!;

  ctx2.fillStyle = '#FAF8F3';
  ctx2.fillRect(0, 0, page2Canvas.width, page2Canvas.height);

  ctx2.fillStyle = '#14171A';
  ctx2.font = 'bold 42px "Playfair Display", serif';
  ctx2.textAlign = 'left';
  ctx2.fillText('Chapter II: Optical Layout Reconstruction', 120, 170);

  ctx2.font = '29px "Crimson Pro", serif';
  const enLines = [
    'Large archival volumes spanning hundreds of megabytes require memory-safe',
    'streaming pipelines. By isolating non-text engravings from typographic blocks,',
    'modern OCR engines restore full-text searchability while keeping every original',
    'sketch, margin ornament, and geometric diagram intact.',
  ];
  enLines.forEach((line, idx) => {
    ctx2.fillText(line, 120, 260 + idx * 48);
  });

  // Geometric / architectural compass diagram
  ctx2.save();
  ctx2.translate(620, 740);
  ctx2.strokeStyle = '#1E293B';
  ctx2.lineWidth = 2.5;
  ctx2.beginPath();
  ctx2.arc(0, 0, 190, 0, Math.PI * 2);
  ctx2.stroke();
  ctx2.beginPath();
  ctx2.rect(-134, -134, 268, 268);
  ctx2.stroke();
  ctx2.beginPath();
  ctx2.moveTo(-210, 0);
  ctx2.lineTo(210, 0);
  ctx2.moveTo(0, -210);
  ctx2.lineTo(0, 210);
  ctx2.stroke();
  ctx2.restore();

  ctx2.fillStyle = '#334155';
  ctx2.font = 'italic 22px "Crimson Pro", serif';
  ctx2.textAlign = 'center';
  ctx2.fillText('Diagram 2.4 — Golden ratio proportional grid for book margins.', 620, 990);

  ctx2.fillStyle = '#1E293B';
  ctx2.font = '38px "Dancing Script", cursive';
  ctx2.fillText('“A letra impressa permanece quando o papel é preservado com fidelidade.”', 620, 1140);

  // Convert both canvases to pure image-only PDF pages
  for (const canvas of [page1Canvas, page2Canvas]) {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const jpg = await pdfDoc.embedJpg(bytes);
      const p = pdfDoc.addPage([595.28, 841.89]); // A4 in pt
      p.drawImage(jpg, { x: 0, y: 0, width: 595.28, height: 841.89 });
    }
    canvas.width = 0;
    canvas.height = 0;
  }

  const pdfBytes = await pdfDoc.save();
  const safeBytes = new Uint8Array(pdfBytes);
  return new File([safeBytes], 'amostra_tratado_gotico_ilustrado.pdf', {
    type: 'application/pdf',
  });
}
