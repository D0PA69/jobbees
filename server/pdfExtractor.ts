import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { ExtractionMethod, ResumeProcessingStatus } from '../shared/resume';

export const MAX_RESUME_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_RESUME_PAGES = 15;
const MIN_TEXT_CHARS_PER_PAGE = 20;

export interface PageTextSegment {
  pageNumber: number;
  text: string;
  charCount: number;
  imageOpsCount: number;
  method: ExtractionMethod;
  layoutNotes: string[];
}

export interface OcrResult {
  available: boolean;
  pages?: Array<{ pageNumber: number; text: string; confidenceNote?: string }>;
  errorMessage?: string;
}

export interface OcrEngine {
  isAvailable(): boolean;
  extractText(pdfBytes: Uint8Array, targetPages: number[]): Promise<OcrResult>;
}

/**
 * Default environment OCR detector. Reports unavailable unless a real OCR
 * runtime is configured/installed cleanly in production infrastructure.
 */
export const defaultUnavailableOcrEngine: OcrEngine = {
  isAvailable() {
    return false;
  },
  async extractText() {
    return {
      available: false,
      errorMessage:
        'OCR engine is not configured on this server. Upload a text-based PDF or enter your details manually.',
    };
  },
};

export interface FileValidationResult {
  valid: boolean;
  kind?: 'pdf' | 'plain_text';
  errorCode?: string;
  httpStatus?: number;
  message?: string;
}

function startsWithPdfSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 5) return false;
  // Allow optional UTF-8 BOM or up to 8 bytes of leading ASCII whitespace per PDF spec
  let offset = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  while (offset < Math.min(bytes.length, 16) && (bytes[offset] === 0x20 || bytes[offset] === 0x0a || bytes[offset] === 0x0d || bytes[offset] === 0x09)) {
    offset += 1;
  }
  return (
    offset + 4 < bytes.length &&
    bytes[offset] === 0x25 && // %
    bytes[offset + 1] === 0x50 && // P
    bytes[offset + 2] === 0x44 && // D
    bytes[offset + 3] === 0x46 && // F
    bytes[offset + 4] === 0x2d // -
  );
}

function detectDisallowedBinarySignature(bytes: Uint8Array): string | null {
  if (bytes.length >= 4) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'PNG image';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'JPEG image';
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) return 'ZIP/Office archive';
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return 'Legacy Binary Office document';
    if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return 'ELF binary';
  }
  if (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) {
    return 'Windows executable';
  }
  // Reject NUL bytes inside supposed plain text
  const checkLen = Math.min(bytes.length, 4096);
  for (let i = 0; i < checkLen; i++) {
    if (bytes[i] === 0x00) return 'Binary null-byte stream';
  }
  return null;
}

export function validateUploadedResumeFile(
  fileName: string,
  mimeType: string,
  bytes: Uint8Array
): FileValidationResult {
  const cleanName = fileName.trim();
  if (!cleanName) {
    return {
      valid: false,
      errorCode: 'MISSING_FILENAME',
      httpStatus: 422,
      message: 'A valid resume file name is required.',
    };
  }

  if (bytes.byteLength === 0) {
    return {
      valid: false,
      errorCode: 'EMPTY_FILE',
      httpStatus: 422,
      message: 'Uploaded resume file is empty (0 bytes).',
    };
  }

  if (bytes.byteLength > MAX_RESUME_BYTES) {
    return {
      valid: false,
      errorCode: 'FILE_TOO_LARGE',
      httpStatus: 413,
      message: `Uploaded file exceeds the ${Math.round(MAX_RESUME_BYTES / (1024 * 1024))} MB size limit.`,
    };
  }

  const lowerName = cleanName.toLowerCase();
  const lowerMime = (mimeType || '').toLowerCase().split(';')[0].trim();
  const dotIdx = lowerName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lowerName.slice(dotIdx) : '';
  const isPdfBytes = startsWithPdfSignature(bytes);

  // Reject a real PDF disguised under a non-PDF extension (or non-PDF declared MIME)
  if (isPdfBytes && ext !== '.pdf') {
    return {
      valid: false,
      errorCode: 'EXTENSION_CONTENT_MISMATCH',
      httpStatus: 422,
      message:
        'Uploaded file contains a PDF binary signature (%PDF-) that does not match its filename extension. Rename to .pdf only if authentic.',
    };
  }

  if (ext === '.pdf' || lowerMime === 'application/pdf') {
    if (ext !== '.pdf') {
      return {
        valid: false,
        errorCode: 'EXTENSION_CONTENT_MISMATCH',
        httpStatus: 422,
        message: 'MIME type application/pdf does not match non-PDF filename extension.',
      };
    }
    if (lowerMime && lowerMime !== 'application/pdf' && lowerMime !== 'application/octet-stream') {
      return {
        valid: false,
        errorCode: 'INVALID_MIME_TYPE',
        httpStatus: 422,
        message: `Unsupported MIME type "${lowerMime}" for PDF upload.`,
      };
    }
    if (!isPdfBytes) {
      return {
        valid: false,
        errorCode: 'INVALID_FILE_SIGNATURE',
        httpStatus: 422,
        message: 'Invalid PDF file signature: file content does not begin with a valid %PDF- header.',
      };
    }
    return { valid: true, kind: 'pdf' };
  }

  if (ext === '.txt' || ext === '.md') {
    if (lowerMime && !['text/plain', 'text/markdown', 'text/x-markdown', 'application/octet-stream'].includes(lowerMime)) {
      return {
        valid: false,
        errorCode: 'INVALID_MIME_TYPE',
        httpStatus: 422,
        message: `Unsupported MIME type "${lowerMime}" for text resume upload.`,
      };
    }
    const binHit = detectDisallowedBinarySignature(bytes);
    if (binHit) {
      return {
        valid: false,
        errorCode: 'INVALID_FILE_CONTENT',
        httpStatus: 422,
        message: `Rejected disguised ${binHit} uploaded with ${ext} extension.`,
      };
    }
    return { valid: true, kind: 'plain_text' };
  }

  return {
    valid: false,
    errorCode: 'UNSUPPORTED_FILE_FORMAT',
    httpStatus: 415,
    message: 'Unsupported file format. Only valid PDF (.pdf), plain text (.txt), and Markdown (.md) resumes are accepted.',
  };
}

interface PositionedSpan {
  str: string;
  x: number;
  y: number;
  width: number;
  hasEOL: boolean;
}

function renderLinesFromSpans(spans: PositionedSpan[]): string {
  if (spans.length === 0) return '';
  // Group spans by baseline Y within 3.5pt tolerance
  const sorted = [...spans].sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: PositionedSpan[][] = [];
  for (const span of sorted) {
    const lastRow = rows[rows.length - 1];
    if (!lastRow || Math.abs(lastRow[0].y - span.y) > 3.5) {
      rows.push([span]);
    } else {
      lastRow.push(span);
    }
  }

  const lines: string[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x - b.x);
    let line = '';
    for (let i = 0; i < row.length; i++) {
      const curr = row[i];
      const text = curr.str.replace(/[ \t]+/g, ' ');
      if (!text) continue;
      if (i > 0) {
        const prev = row[i - 1];
        const gap = curr.x - (prev.x + prev.width);
        if (gap > 20) {
          line += ' | ';
        } else if (gap > 2 && !line.endsWith(' ') && !text.startsWith(' ')) {
          line += ' ';
        }
      }
      line += text;
    }
    const trimmed = line.replace(/\s+/g, ' ').trim();
    if (trimmed) lines.push(trimmed);
  }
  return lines.join('\n').normalize('NFC');
}

function reconstructPageReadingOrder(
  items: Array<{ str?: string; transform?: number[]; width?: number; hasEOL?: boolean }>,
  pageNumber: number
): { text: string; layoutNotes: string[] } {
  const spans: PositionedSpan[] = [];
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const cleaned = item.str.replace(/\u0000/g, '').trim();
    if (!cleaned) continue;
    const t = Array.isArray(item.transform) && item.transform.length >= 6 ? item.transform : [1, 0, 0, 1, 0, 0];
    spans.push({
      str: cleaned,
      x: Number(t[4]) || 0,
      y: Number(t[5]) || 0,
      width: Math.max(0, Number(item.width) || cleaned.length * 4),
      hasEOL: Boolean(item.hasEOL),
    });
  }

  if (spans.length === 0) {
    return { text: '', layoutNotes: [] };
  }

  const layoutNotes: string[] = [];
  const minX = Math.min(...spans.map((s) => s.x));
  const maxX = Math.max(...spans.map((s) => s.x + s.width));
  const totalWidth = maxX - minX;

  // Detect two-column layout when spans cleanly divide around the horizontal midpoint across overlapping Y rows
  if (totalWidth > 220 && spans.length >= 10) {
    const midX = minX + totalWidth * 0.48;
    const leftSpans = spans.filter((s) => s.x + s.width <= midX + 8);
    const rightSpans = spans.filter((s) => s.x >= midX - 8);

    const hasOverlappingY = (() => {
      if (leftSpans.length < 4 || rightSpans.length < 4) return false;
      const leftMinY = Math.min(...leftSpans.map((s) => s.y));
      const leftMaxY = Math.max(...leftSpans.map((s) => s.y));
      const rightOverlap = rightSpans.filter((s) => s.y >= leftMinY - 10 && s.y <= leftMaxY + 10);
      return rightOverlap.length >= 4 && leftSpans.length + rightSpans.length >= spans.length * 0.75;
    })();

    if (hasOverlappingY) {
      // Preserve full-width header lines sitting strictly above both columns
      const colTopY = Math.min(
        Math.max(...leftSpans.map((s) => s.y)),
        Math.max(...rightSpans.map((s) => s.y))
      );
      const headerSpans = spans.filter((s) => s.y > colTopY + 14);
      const bodyLeft = leftSpans.filter((s) => s.y <= colTopY + 14);
      const bodyRight = rightSpans.filter((s) => s.y <= colTopY + 14);

      layoutNotes.push(
        `Page ${pageNumber} contains a multi-column or split layout; columns were ordered left-then-right.`
      );

      const parts = [
        renderLinesFromSpans(headerSpans),
        renderLinesFromSpans(bodyLeft),
        renderLinesFromSpans(bodyRight),
      ].filter(Boolean);
      return { text: parts.join('\n'), layoutNotes };
    }
  }

  // Flag potential tabular separators for customer review
  const rendered = renderLinesFromSpans(spans);
  const pipeLines = rendered.split('\n').filter((l) => l.includes(' | ')).length;
  if (pipeLines >= 3) {
    layoutNotes.push(
      `Page ${pageNumber} appears to contain tabular or multi-cell spacing; verify column values below.`
    );
  }

  return { text: rendered, layoutNotes };
}

export interface PdfExtractionOutcome {
  status: ResumeProcessingStatus;
  documentType: 'text_pdf' | 'scanned_pdf' | 'mixed_pdf' | 'plain_text' | 'unknown';
  pageCount: number;
  pages: PageTextSegment[];
  fullText: string;
  textBasedPages: number[];
  imageOnlyPages: number[];
  ocrRequired: boolean;
  ocrUsed: boolean;
  warnings: string[];
  layoutNotes: string[];
  errorCode?: string;
  errorMessage?: string;
}

export async function extractResumeDocumentContent(
  kind: 'pdf' | 'plain_text',
  bytes: Uint8Array,
  ocrEngine: OcrEngine = defaultUnavailableOcrEngine
): Promise<PdfExtractionOutcome> {
  if (kind === 'plain_text') {
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/\u0000/g, '').normalize('NFC');
    const trimmed = decoded.trim();
    if (!trimmed) {
      return {
        status: 'failed',
        documentType: 'plain_text',
        pageCount: 1,
        pages: [],
        fullText: '',
        textBasedPages: [],
        imageOnlyPages: [],
        ocrRequired: false,
        ocrUsed: false,
        warnings: ['Uploaded text document is empty after whitespace normalization.'],
        layoutNotes: [],
        errorCode: 'EMPTY_DOCUMENT_TEXT',
        errorMessage: 'Uploaded text document contained no readable text.',
      };
    }
    return {
      status: 'completed',
      documentType: 'plain_text',
      pageCount: 1,
      pages: [
        {
          pageNumber: 1,
          text: trimmed,
          charCount: trimmed.replace(/\s+/g, '').length,
          imageOpsCount: 0,
          method: 'plain_text',
          layoutNotes: [],
        },
      ],
      fullText: trimmed,
      textBasedPages: [1],
      imageOnlyPages: [],
      ocrRequired: false,
      ocrUsed: false,
      warnings: [],
      layoutNotes: [],
    };
  }

  let doc: pdfjs.PDFDocumentProxy | null = null;
  try {
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      verbosity: 0,
      stopAtErrors: true,
      disableAutoFetch: true,
      disableStream: true,
      useSystemFonts: false,
    });
    doc = await loadingTask.promise;

    const numPages = doc.numPages;
    if (numPages <= 0) {
      return {
        status: 'failed',
        documentType: 'unknown',
        pageCount: 0,
        pages: [],
        fullText: '',
        textBasedPages: [],
        imageOnlyPages: [],
        ocrRequired: false,
        ocrUsed: false,
        warnings: [],
        layoutNotes: [],
        errorCode: 'PDF_EMPTY',
        errorMessage: 'Uploaded PDF contains zero pages.',
      };
    }

    if (numPages > MAX_RESUME_PAGES) {
      return {
        status: 'failed',
        documentType: 'unknown',
        pageCount: numPages,
        pages: [],
        fullText: '',
        textBasedPages: [],
        imageOnlyPages: [],
        ocrRequired: false,
        ocrUsed: false,
        warnings: [],
        layoutNotes: [],
        errorCode: 'PDF_TOO_MANY_PAGES',
        errorMessage: `PDF contains ${numPages} pages, exceeding the ${MAX_RESUME_PAGES}-page resume limit.`,
      };
    }

    const pages: PageTextSegment[] = [];
    const textBasedPages: number[] = [];
    const imageOnlyPages: number[] = [];
    const allLayoutNotes: string[] = [];

    for (let pageNo = 1; pageNo <= numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      try {
        const [textContent, opList] = await Promise.all([
          page.getTextContent({ includeMarkedContent: false }),
          page.getOperatorList(),
        ]);

        let imageOpsCount = 0;
        for (const fn of opList.fnArray) {
          if (
            fn === pdfjs.OPS.paintImageXObject ||
            fn === pdfjs.OPS.paintInlineImageXObject ||
            fn === pdfjs.OPS.paintImageMaskXObject
          ) {
            imageOpsCount += 1;
          }
        }

        const items = (textContent.items || []) as Array<{
          str?: string;
          transform?: number[];
          width?: number;
          hasEOL?: boolean;
        }>;
        const { text, layoutNotes } = reconstructPageReadingOrder(items, pageNo);
        const charCount = text.replace(/\s+/g, '').length;

        if (charCount >= MIN_TEXT_CHARS_PER_PAGE) {
          textBasedPages.push(pageNo);
        } else if (imageOpsCount > 0 || charCount === 0) {
          if (imageOpsCount > 0) {
            imageOnlyPages.push(pageNo);
          }
        }

        allLayoutNotes.push(...layoutNotes);
        pages.push({
          pageNumber: pageNo,
          text,
          charCount,
          imageOpsCount,
          method: 'pdf_text',
          layoutNotes,
        });
      } finally {
        page.cleanup();
      }
    }

    const totalExtractableChars = pages.reduce((acc, p) => acc + p.charCount, 0);

    // Completely blank PDF with zero extractable text AND zero image objects
    if (totalExtractableChars === 0 && imageOnlyPages.length === 0) {
      return {
        status: 'failed',
        documentType: 'unknown',
        pageCount: numPages,
        pages,
        fullText: '',
        textBasedPages: [],
        imageOnlyPages: [],
        ocrRequired: false,
        ocrUsed: false,
        warnings: ['Uploaded PDF has no extractable text or scanned image content across its pages.'],
        layoutNotes: allLayoutNotes,
        errorCode: 'PDF_NO_EXTRACTABLE_TEXT',
        errorMessage: 'Uploaded PDF contains no extractable text.',
      };
    }

    // Scanned or image-heavy PDF detection + explicit OCR stage
    if (textBasedPages.length === 0 && imageOnlyPages.length > 0) {
      const warnings: string[] = [
        `Scanned image-based PDF detected (${imageOnlyPages.length} image-only page(s): ${imageOnlyPages.join(', ')}). No selectable text stream is embedded.`,
      ];

      if (ocrEngine.isAvailable()) {
        const ocrRes = await ocrEngine.extractText(bytes, imageOnlyPages);
        if (ocrRes.available && ocrRes.pages && ocrRes.pages.some((p) => p.text.trim().length > 0)) {
          const ocrPageSegments: PageTextSegment[] = ocrRes.pages.map((op) => ({
            pageNumber: op.pageNumber,
            text: op.text.trim().normalize('NFC'),
            charCount: op.text.replace(/\s+/g, '').length,
            imageOpsCount:
              pages.find((p) => p.pageNumber === op.pageNumber)?.imageOpsCount ?? 1,
            method: 'ocr',
            layoutNotes: [
              `Page ${op.pageNumber} recovered via OCR${op.confidenceNote ? ` (${op.confidenceNote})` : ''}.`,
            ],
          }));

          const combinedOcrText = ocrPageSegments
            .filter((p) => p.text.length > 0)
            .map((p) => `[Page ${p.pageNumber} · OCR]\n${p.text}`)
            .join('\n\n');

          warnings.push(
            'OCR output may contain character misrecognition. Review and correct all extracted dates, skills, and employers before verifying.'
          );

          return {
            status: 'completed_with_warnings',
            documentType: 'scanned_pdf',
            pageCount: numPages,
            pages: ocrPageSegments,
            fullText: combinedOcrText,
            textBasedPages: [],
            imageOnlyPages,
            ocrRequired: false,
            ocrUsed: true,
            warnings,
            layoutNotes: ocrPageSegments.flatMap((p) => p.layoutNotes),
          };
        }
      }

      warnings.push(
        'OCR is unavailable on this server runtime. Upload a text-based PDF exported directly from your editor, or enter your profile details manually for review.'
      );

      return {
        status: 'ocr_required',
        documentType: 'scanned_pdf',
        pageCount: numPages,
        pages,
        fullText: '',
        textBasedPages: [],
        imageOnlyPages,
        ocrRequired: true,
        ocrUsed: false,
        warnings,
        layoutNotes: allLayoutNotes,
        errorCode: 'OCR_REQUIRED',
        errorMessage: 'Scanned PDF detected: document requires OCR or an alternative text-based PDF.',
      };
    }

    const warnings: string[] = [...allLayoutNotes];
    let ocrUsed = false;
    let documentType: PdfExtractionOutcome['documentType'] = 'text_pdf';

    if (imageOnlyPages.length > 0 && textBasedPages.length > 0) {
      documentType = 'mixed_pdf';
      if (ocrEngine.isAvailable()) {
        const ocrRes = await ocrEngine.extractText(bytes, imageOnlyPages);
        if (ocrRes.available && ocrRes.pages) {
          ocrUsed = true;
          for (const op of ocrRes.pages) {
            const target = pages.find((p) => p.pageNumber === op.pageNumber);
            if (target && op.text.trim()) {
              target.text = op.text.trim().normalize('NFC');
              target.charCount = target.text.replace(/\s+/g, '').length;
              target.method = 'ocr';
            }
          }
          warnings.push(
            `Mixed PDF: page(s) ${imageOnlyPages.join(', ')} required OCR; verify OCR-recovered lines carefully.`
          );
        }
      } else {
        warnings.push(
          `Mixed PDF: page(s) ${imageOnlyPages.join(', ')} contain scanned images with minimal extractable text and were skipped (OCR unavailable).`
        );
      }
    }

    const fullText = pages
      .filter((p) => p.text.trim().length > 0)
      .map((p) => (numPages > 1 ? `[Page ${p.pageNumber}]\n${p.text}` : p.text))
      .join('\n\n');

    return {
      status: warnings.length > 0 ? 'completed_with_warnings' : 'completed',
      documentType,
      pageCount: numPages,
      pages,
      fullText,
      textBasedPages,
      imageOnlyPages,
      ocrRequired: false,
      ocrUsed,
      warnings,
      layoutNotes: allLayoutNotes,
    };
  } catch (err) {
    const errObj = err as { name?: string; message?: string } | null;
    const name = String(errObj?.name || '');
    const msg = String(errObj?.message || '');

    if (name === 'PasswordException' || /password|encrypt/i.test(msg)) {
      return {
        status: 'failed',
        documentType: 'unknown',
        pageCount: 0,
        pages: [],
        fullText: '',
        textBasedPages: [],
        imageOnlyPages: [],
        ocrRequired: false,
        ocrUsed: false,
        warnings: ['Encrypted or password-protected PDF rejected cleanly.'],
        layoutNotes: [],
        errorCode: 'PDF_ENCRYPTED',
        errorMessage: 'Uploaded PDF is password-protected or encrypted. Remove encryption and re-upload.',
      };
    }

    return {
      status: 'failed',
      documentType: 'unknown',
      pageCount: 0,
      pages: [],
      fullText: '',
      textBasedPages: [],
      imageOnlyPages: [],
      ocrRequired: false,
      ocrUsed: false,
      warnings: ['Uploaded PDF could not be parsed as a valid PDF structure.'],
      layoutNotes: [],
      errorCode: 'PDF_CORRUPTED',
      errorMessage: 'Uploaded PDF is corrupted or malformed and could not be extracted.',
    };
  } finally {
    if (doc) {
      try {
        await doc.cleanup();
        await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}
