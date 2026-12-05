#!/usr/bin/env python3
"""
FolioOCR Pro — Pipeline Python em Lotes (PyMuPDF + Tesseract OCR) para PDFs de 300+ MB
=======================================================================================
Estratégia em 3 estágios para manter RAM baixa e preservar 100% da qualidade das imagens:
  1. Split sem perda: divide o PDF original em lotes menores (ex.: 20 páginas/lote) via
     insert_pdf() em nível de objeto PDF, sem decodificar nem recomprimir imagens originais.
  2. OCR isolado por lote: processa um lote por vez com descarte imediato de pixmaps/arrays,
     fitz.TOOLS.store_shrink(100) e escrita atômica por chunk (suporta --resume).
  3. Merge sem perda: une os chunks já pesquisáveis com insert_pdf() + garbage=4,
     preservando os fluxos originais de imagem e deduplicando fontes compartilhadas.
"""

import argparse
import gc
import hashlib
import io
import os
import shutil
import tempfile
from dataclasses import dataclass
from typing import List, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np
import pytesseract
from PIL import Image
from pytesseract import Output


@dataclass
class OcrConfig:
    input_pdf: str
    output_pdf: str
    dpi: int = 380
    languages: str = "por+eng"
    complex_fonts: bool = False
    psm: int = 3
    min_confidence: int = 25
    mode: str = "searchable_overlay"  # "searchable_overlay" ou "reconstruct_clean"
    deskew: bool = True
    remove_watermark: bool = False
    batch_size: int = 20  # 0 = desativa divisão em lotes
    work_dir: str = ""
    keep_chunks: bool = False
    resume: bool = True


def estimate_skew_angle(gray: np.ndarray) -> float:
    """Estima pequeno ângulo de inclinação (-5° a +5°) da digitalização para alinhar linhas de texto."""
    inv = cv2.bitwise_not(gray)
    thresh = cv2.threshold(inv, 0, 255, cv2.THRESH_BINARY | cv2.THRESH_OTSU)[1]
    coords = np.column_stack(np.where(thresh > 0))
    if len(coords) < 500:
        return 0.0
    rect = cv2.minAreaRect(coords)
    angle = rect[-1]
    if angle < -45:
        angle = -(90 + angle)
    else:
        angle = -angle
    if abs(angle) > 5.0 or abs(angle) < 0.15:
        return 0.0
    return float(angle)


def suppress_watermark_background(rgb_image: np.ndarray) -> np.ndarray:
    """
    Atenua marcas d'água coloridas ou cinzas e texturas de fundo usando envelope morfológico
    local (fechamento + divisão de iluminação), mantendo os traços escuros do texto nítidos.
    """
    rgb_f = rgb_image.astype(np.float32)
    lightest = np.max(rgb_f, axis=2)
    darkest = np.min(rgb_f, axis=2)
    chroma = lightest - darkest
    lifted = lightest + chroma * 0.65 * np.minimum(1.0, lightest / 136.0)
    gray = np.clip((lifted - 58.0) * (255.0 / 160.0), 0, 255).astype(np.uint8)

    ksize = max(15, min(41, (max(gray.shape[:2]) // 70) | 1))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ksize, ksize))
    background = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, kernel)
    background = np.maximum(background, 92).astype(np.uint8)
    normalized = cv2.divide(gray, background, scale=255)
    dark_mask = (normalized < 105).astype(np.uint8)
    near_ink = cv2.dilate(dark_mask, np.ones((5, 5), np.uint8)) > 0
    watermark_zone = (~near_ink) & (normalized >= 122)
    normalized = np.where((normalized >= 212) | watermark_zone, 255, normalized).astype(np.uint8)
    return normalized


def preprocess_for_complex_fonts(
    rgb_image: np.ndarray, complex_fonts: bool, apply_deskew: bool, remove_watermark: bool = False
) -> Tuple[np.ndarray, float]:
    """
    Pré-processamento fotométrico calibrado para maximizar a acurácia do Tesseract em:
      - Fontes góticas / Fraktur / Blackletter
      - Impressões históricas com tinta desbotada ou papel amarelado
      - Diacríticos do português (ç, ã, õ, á, ê, ó)
      - Textos sobre marcas d'água ou carimbos claros (--remove-watermark)
    """
    gray = (
        suppress_watermark_background(rgb_image)
        if remove_watermark
        else cv2.cvtColor(rgb_image, cv2.COLOR_RGB2GRAY)
    )

    skew_angle = 0.0
    if apply_deskew:
        skew_angle = estimate_skew_angle(gray)
        if skew_angle != 0.0:
            h, w = gray.shape[:2]
            center = (w // 2, h // 2)
            m = cv2.getRotationMatrix2D(center, skew_angle, 1.0)
            gray = cv2.warpAffine(
                gray, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE
            )

    clahe = cv2.createCLAHE(clipLimit=2.2 if complex_fonts else 1.6, tileGridSize=(8, 8))
    enhanced = clahe.apply(gray)

    if complex_fonts:
        denoised = cv2.fastNlMeansDenoising(
            enhanced, h=7, templateWindowSize=7, searchWindowSize=21
        )
        gaussian = cv2.GaussianBlur(denoised, (0, 0), sigmaX=1.2)
        sharpened = cv2.addWeighted(denoised, 1.45, gaussian, -0.45, 0)
        binary = cv2.adaptiveThreshold(
            sharpened,
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY,
            31,
            11,
        )
        return binary, skew_angle

    denoised = cv2.medianBlur(enhanced, 3) if np.std(enhanced) < 42 else enhanced
    _, otsu = cv2.threshold(denoised, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return otsu, skew_angle


def detect_non_text_drawing_boxes(
    rgb_image: np.ndarray,
    text_boxes_px: List[Tuple[int, int, int, int]],
) -> List[Tuple[int, int, int, int]]:
    """
    Identifica regiões visuais (desenhos, gravuras, diagramas, ornamentos) que não se sobrepõem
    a blocos de texto OCR, permitindo preservá-las intactas no modo reconstruct_clean.
    """
    h, w = rgb_image.shape[:2]
    gray = cv2.cvtColor(rgb_image, cv2.COLOR_RGB2GRAY)
    mask = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 25, 10
    )

    for tx, ty, tw, th in text_boxes_px:
        pad = 6
        x0 = max(0, tx - pad)
        y0 = max(0, ty - pad)
        x1 = min(w, tx + tw + pad)
        y1 = min(h, ty + th + pad)
        mask[y0:y1, x0:x1] = 0

    kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (28, 28))
    closed = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)

    drawing_boxes: List[Tuple[int, int, int, int]] = []
    min_area = (w * h) * 0.008
    for cnt in contours:
        x, y, bw, bh = cv2.boundingRect(cnt)
        if bw * bh >= min_area and bw > 45 and bh > 45:
            drawing_boxes.append((x, y, bw, bh))
    return drawing_boxes


def split_pdf_into_batches(
    input_pdf: str, work_dir: str, batch_size: int
) -> Tuple[List[str], int]:
    """
    Estágio 1 (Split sem perda): divide um PDF gigante em lotes menores copiando apenas
    referências de páginas e fluxos de imagem originais, sem decodificar/recomprimir pixels.
    """
    os.makedirs(work_dir, exist_ok=True)
    src_doc = fitz.open(input_pdf)
    total_pages = len(src_doc)
    effective_batch = batch_size if batch_size > 0 else total_pages

    chunk_inputs: List[str] = []
    batch_num = 1
    for start in range(0, total_pages, effective_batch):
        end = min(start + effective_batch - 1, total_pages - 1)
        chunk_path = os.path.join(work_dir, f"batch_{batch_num:04d}_in.pdf")

        if not (os.path.exists(chunk_path) and os.path.getsize(chunk_path) > 0):
            chunk_doc = fitz.open()
            chunk_doc.insert_pdf(
                src_doc, from_page=start, to_page=end, links=True, annots=True
            )
            tmp_chunk = f"{chunk_path}.tmp"
            chunk_doc.save(tmp_chunk, garbage=2, deflate=True)
            chunk_doc.close()
            os.replace(tmp_chunk, chunk_path)
            fitz.TOOLS.store_shrink(100)

        chunk_inputs.append(chunk_path)
        print(
            f"  [Split] Lote {batch_num}: páginas {start + 1}–{end + 1} -> {os.path.basename(chunk_path)}"
        )
        batch_num += 1

    src_doc.close()
    fitz.TOOLS.store_shrink(100)
    gc.collect()
    return chunk_inputs, total_pages


def process_batch_chunk(
    batch_in_pdf: str,
    batch_out_pdf: str,
    cfg: OcrConfig,
    effective_dpi: int,
    lang_string: str,
    tess_config: str,
    batch_index: int,
    total_batches: int,
) -> None:
    """
    Estágio 2 (OCR isolado por lote): abre apenas o chunk atual na memória, renderiza
    uma página por vez para OCR, insere camada vetorial de texto e fecha tudo ao final.
    """
    if cfg.resume and os.path.exists(batch_out_pdf) and os.path.getsize(batch_out_pdf) > 0:
        print(
            f"[Lote {batch_index}/{total_batches}] Reaproveitando lote já concluído: {os.path.basename(batch_out_pdf)}"
        )
        return

    src_doc = fitz.open(batch_in_pdf)
    out_doc = fitz.open() if cfg.mode == "reconstruct_clean" else src_doc
    zoom = effective_dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    for page_idx in range(len(src_doc)):
        src_page = src_doc[page_idx]
        page_rect = src_page.rect

        # Renderiza apenas para leitura OCR em memória temporária; o scan original do PDF não é reencodado
        pix = src_page.get_pixmap(matrix=matrix, alpha=False)
        rgb = np.frombuffer(pix.samples, dtype=np.uint8).reshape(
            pix.height, pix.width, 3
        ).copy()
        img_h, img_w = rgb.shape[:2]
        pix = None

        processed_img, _ = preprocess_for_complex_fonts(
            rgb, cfg.complex_fonts, cfg.deskew, cfg.remove_watermark
        )
        pil_img = Image.fromarray(processed_img)

        data = pytesseract.image_to_data(
            pil_img,
            lang=lang_string,
            config=tess_config,
            output_type=Output.DICT,
        )

        scale_x = page_rect.width / float(img_w)
        scale_y = page_rect.height / float(img_h)

        if cfg.mode == "reconstruct_clean":
            target_page = out_doc.new_page(
                width=page_rect.width, height=page_rect.height
            )
            target_page.draw_rect(page_rect, color=None, fill=(0.99, 0.985, 0.97))

            word_boxes_px = [
                (data["left"][i], data["top"][i], data["width"][i], data["height"][i])
                for i in range(len(data["text"]))
                if data["text"][i].strip()
                and int(float(data["conf"][i])) >= cfg.min_confidence
            ]
            for dx, dy, dw, dh in detect_non_text_drawing_boxes(rgb, word_boxes_px):
                crop_rgb = rgb[dy : dy + dh, dx : dx + dw]
                crop_pil = Image.fromarray(crop_rgb)
                buf = io.BytesIO()
                crop_pil.save(buf, format="PNG")
                img_rect = fitz.Rect(
                    dx * scale_x,
                    dy * scale_y,
                    (dx + dw) * scale_x,
                    (dy + dh) * scale_y,
                )
                target_page.insert_image(img_rect, stream=buf.getvalue())
                buf.close()
        else:
            target_page = src_page

        render_mode = 0 if cfg.mode == "reconstruct_clean" else 3
        n_items = len(data["text"])
        words_inserted = 0

        for i in range(n_items):
            word = (data["text"][i] or "").strip()
            if not word:
                continue
            try:
                conf = float(data["conf"][i])
            except ValueError:
                conf = -1.0
            if conf < cfg.min_confidence:
                continue

            x_px = data["left"][i]
            y_px = data["top"][i]
            w_px = data["width"][i]
            h_px = data["height"][i]
            if w_px <= 1 or h_px <= 1:
                continue

            box_h_pt = h_px * scale_y
            font_size = max(5.0, min(64.0, box_h_pt * 0.85))
            baseline_y = (y_px + h_px * 0.84) * scale_y
            origin_x = x_px * scale_x

            target_page.insert_text(
                fitz.Point(origin_x, baseline_y),
                word,
                fontsize=font_size,
                fontname="helv",
                color=(0.08, 0.08, 0.08),
                render_mode=render_mode,
            )
            words_inserted += 1

        del rgb, processed_img, pil_img, data
        if (page_idx + 1) % 5 == 0:
            fitz.TOOLS.store_shrink(100)
            gc.collect()

        print(
            f"  [Lote {batch_index}/{total_batches}] Página {page_idx + 1}/{len(src_doc)} ({words_inserted} palavras)"
        )

    tmp_out = f"{batch_out_pdf}.tmp"
    out_doc.save(tmp_out, garbage=3, deflate=True)
    out_doc.close()
    if cfg.mode == "reconstruct_clean":
        src_doc.close()

    os.replace(tmp_out, batch_out_pdf)
    fitz.TOOLS.store_shrink(100)
    gc.collect()


def merge_processed_chunks(chunk_outputs: List[str], final_output_pdf: str) -> None:
    """
    Estágio 3 (Merge sem perda): combina todos os lotes pesquisáveis em um único PDF final
    copiando fluxos originais sem recompressão e deduplicando fontes (garbage=4).
    """
    merged_doc = fitz.open()
    for idx, chunk_path in enumerate(chunk_outputs, start=1):
        chunk_doc = fitz.open(chunk_path)
        merged_doc.insert_pdf(chunk_doc, links=True, annots=True)
        chunk_doc.close()
        fitz.TOOLS.store_shrink(100)
        if idx % 5 == 0:
            gc.collect()
        print(f"  [Merge] Chunk {idx}/{len(chunk_outputs)} incorporado sem perda.")

    out_dir = os.path.dirname(os.path.abspath(final_output_pdf))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    tmp_final = f"{final_output_pdf}.tmp"
    merged_doc.save(tmp_final, garbage=4, deflate=True, clean=True)
    merged_doc.close()
    os.replace(tmp_final, final_output_pdf)
    fitz.TOOLS.store_shrink(100)
    gc.collect()


def process_large_pdf(cfg: OcrConfig) -> None:
    if not os.path.exists(cfg.input_pdf):
        raise FileNotFoundError(f"Arquivo não encontrado: {cfg.input_pdf}")

    effective_dpi = max(cfg.dpi, 420) if cfg.complex_fonts else cfg.dpi
    lang_string = cfg.languages
    if cfg.complex_fonts and "frk" not in lang_string and "deu_frak" not in lang_string:
        available_langs = pytesseract.get_languages(config="")
        if "deu_frak" in available_langs:
            lang_string = f"{lang_string}+deu_frak"

    tess_config = f"--oem 1 --psm {cfg.psm} -c preserve_interword_spaces=1"

    auto_temp = not bool(cfg.work_dir)
    if auto_temp:
        work_dir = tempfile.mkdtemp(prefix="folioocr_chunks_")
    else:
        with open(cfg.input_pdf, "rb") as source:
            digest = hashlib.sha256()
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        options = (effective_dpi, lang_string, tess_config, cfg.complex_fonts,
                   cfg.deskew, cfg.remove_watermark, cfg.mode, cfg.batch_size, cfg.min_confidence)
        digest.update(repr(options).encode("utf-8"))
        work_dir = os.path.join(cfg.work_dir, f"v2-{digest.hexdigest()}")

    print(
        f"Iniciando pipeline em lotes para '{cfg.input_pdf}' "
        f"(lote={cfg.batch_size or 'único'} págs, {effective_dpi} DPI, idioma='{lang_string}')"
    )

    try:
        chunk_inputs, total_pages = split_pdf_into_batches(
            cfg.input_pdf, work_dir, cfg.batch_size
        )
        print(
            f"Divisão concluída: {total_pages} páginas organizadas em {len(chunk_inputs)} lote(s) em '{work_dir}'."
        )

        chunk_outputs: List[str] = []
        for idx, chunk_in in enumerate(chunk_inputs, start=1):
            chunk_out = os.path.join(work_dir, f"batch_{idx:04d}_ocr.pdf")
            process_batch_chunk(
                batch_in_pdf=chunk_in,
                batch_out_pdf=chunk_out,
                cfg=cfg,
                effective_dpi=effective_dpi,
                lang_string=lang_string,
                tess_config=tess_config,
                batch_index=idx,
                total_batches=len(chunk_inputs),
            )
            chunk_outputs.append(chunk_out)

        print("Mesclando todos os lotes processados no PDF pesquisável final...")
        merge_processed_chunks(chunk_outputs, cfg.output_pdf)
        print(f"Concluído com sucesso: {cfg.output_pdf}")
    finally:
        if auto_temp and not cfg.keep_chunks and os.path.exists(work_dir):
            shutil.rmtree(work_dir, ignore_errors=True)


def parse_args() -> OcrConfig:
    parser = argparse.ArgumentParser(
        description="Processa PDFs digitalizados gigantes (300+ MB) em lotes com PyMuPDF + Tesseract sem perder qualidade."
    )
    parser.add_argument("input_pdf", help="Caminho para o PDF digitalizado de entrada")
    parser.add_argument(
        "output_pdf", help="Caminho para o PDF pesquisável/reconstruído de saída"
    )
    parser.add_argument(
        "--dpi",
        type=int,
        default=380,
        help="DPI de renderização para leitura OCR (padrão: 380; recomendado 420+ para góticas)",
    )
    parser.add_argument(
        "--lang",
        default="por+eng",
        help="Idiomas Tesseract (ex: por, eng, por+eng)",
    )
    parser.add_argument(
        "--complex-fonts",
        action="store_true",
        help="Ativa filtro CLAHE + nitidez + binarização para fontes góticas/antigas",
    )
    parser.add_argument(
        "--mode",
        choices=["searchable_overlay", "reconstruct_clean"],
        default="searchable_overlay",
        help="Modo de saída do PDF",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=20,
        help="Páginas por lote para limitar uso de RAM (padrão: 20; 0 = arquivo único)",
    )
    parser.add_argument(
        "--work-dir",
        default="",
        help="Diretório persistente para retomar lotes do mesmo PDF e das mesmas opções",
    )
    parser.add_argument(
        "--keep-chunks",
        action="store_true",
        help="Mantém os PDFs individuais de cada lote após o merge final",
    )
    parser.add_argument(
        "--no-resume",
        action="store_true",
        help="Reprocessa todos os lotes mesmo se já existirem no --work-dir",
    )
    parser.add_argument(
        "--no-deskew",
        action="store_true",
        help="Desativa correção automática de inclinação",
    )
    parser.add_argument(
        "--remove-watermark",
        action="store_true",
        help="Remove marcas d'água cinzas/coloridas e fundos texturizados antes do OCR",
    )
    parser.add_argument(
        "--min-conf",
        type=int,
        default=25,
        help="Confiança mínima do Tesseract (0-100)",
    )
    args = parser.parse_args()

    return OcrConfig(
        input_pdf=args.input_pdf,
        output_pdf=args.output_pdf,
        dpi=args.dpi,
        languages=args.lang,
        complex_fonts=args.complex_fonts,
        mode=args.mode,
        deskew=not args.no_deskew,
        remove_watermark=args.remove_watermark,
        min_confidence=args.min_conf,
        batch_size=max(0, args.batch_size),
        work_dir=args.work_dir,
        keep_chunks=args.keep_chunks,
        resume=not args.no_resume,
    )


if __name__ == "__main__":
    config = parse_args()
    process_large_pdf(config)
