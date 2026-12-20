export interface PdfTextLineSpec {
  text: string;
  x?: number;
  y?: number;
}

export interface PdfPageSpec {
  lines?: PdfTextLineSpec[];
  imageOnly?: boolean;
}

function escapePdfLiteral(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Generates authentic binary PDF 1.4 documents in-memory (no mocking) with
 * Helvetica + WinAnsiEncoding for text pages and DeviceGray Image XObjects
 * for scanned pages.
 */
export function buildRealPdf(
  pageSpecs: PdfPageSpec[],
  options: { encrypted?: boolean } = {}
): Uint8Array {
  const pageCount = pageSpecs.length;
  // Object 1: Catalog, Object 2: Pages, Object 3: Font
  const objects: string[] = [];
  const pageObjNums: number[] = [];

  let nextObj = 4;
  const pageObjects: string[] = [];

  for (const spec of pageSpecs) {
    const pageObjNum = nextObj++;
    const contentObjNum = nextObj++;
    pageObjNums.push(pageObjNum);

    let stream = '';
    if (spec.imageOnly) {
      const imgObjNum = nextObj++;
      stream = 'q 400 0 0 500 50 150 cm /Im1 Do Q';
      pageObjects.push(
        `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /Im1 ${imgObjNum} 0 R >> >> /Contents ${contentObjNum} 0 R >> endobj\n`,
        `${contentObjNum} 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
        `${imgObjNum} 0 obj << /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 4 >>\nstream\nABCD\nendstream\nendobj\n`
      );
    } else {
      const lines = spec.lines ?? [];
      if (lines.length > 0) {
        stream = 'BT\n/F1 11 Tf\n';
        lines.forEach((line, idx) => {
          const x = line.x ?? 60;
          const y = line.y ?? Math.max(40, 740 - idx * 18);
          stream += `1 0 0 1 ${x} ${y} Tm (${escapePdfLiteral(line.text)}) Tj\n`;
        });
        stream += 'ET';
      }
      pageObjects.push(
        `${pageObjNum} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjNum} 0 R >> endobj\n`,
        `${contentObjNum} 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`
      );
    }
  }

  let encryptObjNum: number | null = null;
  if (options.encrypted) {
    encryptObjNum = nextObj++;
    const padHex = '28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A';
    pageObjects.push(
      `${encryptObjNum} 0 obj << /Filter /Standard /V 1 /R 2 /O <${padHex}> /U <${padHex}> /P -4 >> endobj\n`
    );
  }

  objects.push(
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    `2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageCount} >> endobj\n`,
    '3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> endobj\n',
    ...pageObjects
  );

  // Reorder objects by their leading object number so xref offsets are strictly ascending
  const numbered = objects
    .map((body) => ({
      num: Number.parseInt(body.slice(0, body.indexOf(' ')), 10),
      body,
    }))
    .sort((a, b) => a.num - b.num);

  let pdf = '%PDF-1.4\n';
  const offsets = new Map<number, number>();
  for (const item of numbered) {
    offsets.set(item.num, pdf.length);
    pdf += item.body;
  }

  const totalSize = numbered.length + 1;
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${totalSize}\n0000000000 65535 f \n`;
  for (let i = 1; i < totalSize; i++) {
    const off = offsets.get(i) ?? 0;
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }

  const encryptTrailer = encryptObjNum ? ` /Encrypt ${encryptObjNum} 0 R /ID [<0123456789ABCDEF> <0123456789ABCDEF>]` : '';
  pdf += `trailer << /Size ${totalSize} /Root 1 0 R${encryptTrailer} >>\nstartxref\n${xrefPos}\n%%EOF`;

  return new Uint8Array(Buffer.from(pdf, 'latin1'));
}

export function buildCorruptedPdfBytes(): Uint8Array {
  return new Uint8Array(
    Buffer.from('%PDF-1.4\n1 0 obj << /Corrupted Stream Without End \x00\xff\xfe', 'latin1')
  );
}
