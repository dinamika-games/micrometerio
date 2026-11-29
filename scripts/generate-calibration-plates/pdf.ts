// A minimal PDF writer: vector shapes and Helvetica text in exact millimetres.
// Deterministic (no dates, no ids), so that regenerating gives the same bytes.

const PT_PER_MM = 72 / 25.4;
export const A4 = { width: 210, height: 297 } as const;

const WIN_ANSI: Record<string, number> = {
  "×": 0xd7, "µ": 0xb5, "°": 0xb0, "·": 0xb7, "–": 0x96, "—": 0x97, "’": 0x92, "“": 0x93, "”": 0x94,
  "•": 0x95, "é": 0xe9, "ä": 0xe4, "ö": 0xf6, "ü": 0xfc, "±": 0xb1, "⌀": 0xd8, "%": 0x25,
};

function pdfString(text: string): string {
  let out = "(";
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (ch === "(" || ch === ")" || ch === "\\") out += "\\" + ch;
    else if (code >= 32 && code < 127) out += ch;
    else if (WIN_ANSI[ch] !== undefined) out += "\\" + WIN_ANSI[ch].toString(8).padStart(3, "0");
    else throw new Error(`Character ${JSON.stringify(ch)} cannot be printed with the standard fonts.`);
  }
  return out + ")";
}

const n = (value: number) => {
  const r = Math.round(value * 10000) / 10000;
  return Object.is(r, -0) ? "0" : String(r);
};

export type Font = "regular" | "bold";

/** One page; coordinates in millimetres from the top left corner, y down. */
export class Page {
  private readonly ops: string[] = [];

  constructor() {
    // Millimetres, y down.
    this.ops.push(`${n(PT_PER_MM)} 0 0 ${n(-PT_PER_MM)} 0 ${n(A4.height * PT_PER_MM)} cm`);
  }

  private colour(grey: number | [number, number, number], stroke: boolean): string {
    const op = stroke ? (Array.isArray(grey) ? "RG" : "G") : Array.isArray(grey) ? "rg" : "g";
    return Array.isArray(grey) ? `${grey.map(n).join(" ")} ${op}` : `${n(grey)} ${op}`;
  }

  fillRect(x: number, y: number, w: number, h: number, grey: number | [number, number, number] = 0): void {
    this.ops.push(`${this.colour(grey, false)} ${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`);
  }

  line(x1: number, y1: number, x2: number, y2: number, width: number, grey: number | [number, number, number] = 0, dash?: [number, number]): void {
    this.ops.push(
      `${this.colour(grey, true)} ${n(width)} w ${dash ? `[${n(dash[0])} ${n(dash[1])}] 0 d` : "[] 0 d"} ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`,
    );
  }

  strokeRect(x: number, y: number, w: number, h: number, width: number, grey: number | [number, number, number] = 0, dash?: [number, number]): void {
    this.ops.push(
      `${this.colour(grey, true)} ${n(width)} w ${dash ? `[${n(dash[0])} ${n(dash[1])}] 0 d` : "[] 0 d"} ${n(x)} ${n(y)} ${n(w)} ${n(h)} re S`,
    );
  }

  private circlePath(cx: number, cy: number, r: number): string {
    const k = 0.5522847498 * r;
    return [
      `${n(cx + r)} ${n(cy)} m`,
      `${n(cx + r)} ${n(cy + k)} ${n(cx + k)} ${n(cy + r)} ${n(cx)} ${n(cy + r)} c`,
      `${n(cx - k)} ${n(cy + r)} ${n(cx - r)} ${n(cy + k)} ${n(cx - r)} ${n(cy)} c`,
      `${n(cx - r)} ${n(cy - k)} ${n(cx - k)} ${n(cy - r)} ${n(cx)} ${n(cy - r)} c`,
      `${n(cx + k)} ${n(cy - r)} ${n(cx + r)} ${n(cy - k)} ${n(cx + r)} ${n(cy)} c`,
    ].join(" ");
  }

  strokeCircle(cx: number, cy: number, r: number, width: number, grey: number | [number, number, number] = 0, dash?: [number, number]): void {
    this.ops.push(`${this.colour(grey, true)} ${n(width)} w ${dash ? `[${n(dash[0])} ${n(dash[1])}] 0 d` : "[] 0 d"} ${this.circlePath(cx, cy, r)} S`);
  }

  /** A filled annulus (even-odd). */
  fillRing(cx: number, cy: number, outer: number, inner: number, grey: number | [number, number, number]): void {
    this.ops.push(`${this.colour(grey, false)} ${this.circlePath(cx, cy, outer)} ${this.circlePath(cx, cy, inner)} f*`);
  }

  /** Draw with a transformation: translate to (x, y) and turn clockwise by `deg` (y down). */
  transformed(x: number, y: number, deg: number, draw: () => void): void {
    const t = (deg * Math.PI) / 180;
    const c = Math.cos(t);
    const s = Math.sin(t);
    this.ops.push(`q ${n(c)} ${n(s)} ${n(-s)} ${n(c)} ${n(x)} ${n(y)} cm`);
    draw();
    this.ops.push("Q");
  }

  /**
   * Text with its baseline at y; size is the font size in mm. Widths are
   * estimated (0.53 em per character), which is enough for centring labels.
   */
  text(x: number, y: number, size: number, text: string, options: { font?: Font; align?: "left" | "center" | "right"; grey?: number | [number, number, number] } = {}): void {
    const width = estimateWidth(text, size, options.font ?? "regular");
    const x0 = options.align === "center" ? x - width / 2 : options.align === "right" ? x - width : x;
    const font = options.font === "bold" ? "/F2" : "/F1";
    this.ops.push(`${this.colour(options.grey ?? 0, false)} BT ${font} ${n(size)} Tf 1 0 0 -1 ${n(x0)} ${n(y)} Tm ${pdfString(text)} Tj ET`);
  }

  content(): string {
    return this.ops.join("\n");
  }
}

export function estimateWidth(text: string, size: number, font: Font): number {
  let em = 0;
  for (const ch of text) {
    if ("il.,:;'|!·".includes(ch)) em += 0.26;
    else if ("ftrjI() ".includes(ch)) em += 0.32;
    else if ("mwMW".includes(ch)) em += 0.86;
    else if (ch >= "A" && ch <= "Z") em += 0.68;
    else em += 0.55;
  }
  return em * size * (font === "bold" ? 1.06 : 1);
}

export function buildPdf(pages: readonly Page[], title: string): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalog = add("");
  const pagesId = add("");
  const f1 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const f2 = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const info = add(`<< /Title ${pdfString(title)} /Creator (Micrometerio scripts/generate-calibration-plates) >>`);
  const kids: number[] = [];
  const box = `[0 0 ${n(A4.width * PT_PER_MM)} ${n(A4.height * PT_PER_MM)}]`;
  for (const page of pages) {
    const content = page.content();
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox ${box} /CropBox ${box} /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${stream} 0 R >>`,
      ),
    );
  }
  // Ask the print dialog not to scale the pages.
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R /ViewerPreferences << /PrintScaling /None >> >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  let out = "%PDF-1.6\n%âãÏÓ\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}
