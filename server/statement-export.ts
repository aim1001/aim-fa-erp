import PDFDocument from "pdfkit";
import path from "path";

// 거래명세표 PDF. 견적서(quotation-export)와 같은 디자인, 한 장에 1부.
// 공급받는자용과 공급자용을 차례로 넣는다. DB를 읽지 않고 받은 값만 그린다.

const FONT_DIR = path.join(process.cwd(), "server", "fonts");
const FONT_REGULAR = path.join(FONT_DIR, "Pretendard-Regular.otf");
const FONT_BOLD = path.join(FONT_DIR, "Pretendard-Bold.otf");

export interface StatementLine {
  name: string;
  spec?: string | null;
  quantity?: number | null;
  /** null이면 금액을 숨긴 줄("-"). NEGO 줄은 quantity·unitPrice 없이 amount만 넣는다. */
  unitPrice?: number | null;
  amount: number | null;
}

export interface StatementPdfData {
  date: string; // YYYY-MM-DD
  workName?: string | null; // 공사명
  workNo?: string | null; // 공사 No.
  customer: { name: string; address?: string | null; phone?: string | null };
  supplier: {
    name: string;
    representative?: string | null;
    businessNumber?: string | null;
    address?: string | null;
    phone?: string | null;
    fax?: string | null;
    logo?: Buffer | null;
    seal?: Buffer | null;
  };
  lines: StatementLine[];
  supplyAmount: number;
  vatAmount: number;
}

const L = 50;
const R = 545;
const W = R - L;
const PAGE_BOTTOM = 795;
/** 합계·인수자 칸이 차지하는 높이 (마지막 장에만) */
const FOOTER_H = 125;

const won = (n: number) => Math.round(n).toLocaleString("ko-KR");

const COLS = [
  { key: "no", label: "No", x: L, w: 25, align: "left" as const },
  { key: "name", label: "품목", x: L + 25, w: 122, align: "left" as const },
  { key: "spec", label: "규격", x: L + 147, w: 172, align: "left" as const },
  { key: "qty", label: "수량", x: L + 319, w: 32, align: "right" as const },
  { key: "price", label: "단가", x: L + 351, w: 68, align: "right" as const },
  { key: "amount", label: "공급가액", x: L + 419, w: 76, align: "right" as const },
];
const PAD = 5;

export function generateStatementPDF(data: StatementPdfData): Promise<Buffer> {
  const sum = data.lines.reduce((t, l) => t + (l.amount ?? 0), 0);
  if (Math.round(sum) !== Math.round(data.supplyAmount)) {
    return Promise.reject(new Error(`품목 합계(${won(sum)}원)와 공급가액(${won(data.supplyAmount)}원)이 다릅니다`));
  }

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: `거래명세서 ${data.customer.name} ${data.date}`, Author: data.supplier.name } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.registerFont("Regular", FONT_REGULAR);
    doc.registerFont("Bold", FONT_BOLD);

    ["공급받는자용", "공급자용"].forEach((copy, i) => {
      if (i > 0) doc.addPage();
      drawCopy(doc, data, copy);
    });
    doc.end();
  });
}

function hline(doc: any, y: number, color: string, width: number, x1 = L, x2 = R) {
  doc.moveTo(x1, y).lineTo(x2, y).lineWidth(width).stroke(color);
}

/** pdfkit은 한글을 글자 사이에서도 끊으므로("A/동") 띄어쓰기에서만 줄이 바뀌게 미리 나눈다. 현재 글꼴 기준. */
function wrapWords(doc: any, text: string, width: number): string {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && doc.widthOfString(next) > width) { lines.push(cur); cur = word; } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines.join("\n");
}

function drawTitle(doc: any, d: StatementPdfData, copy: string): number {
  doc.font("Bold").fontSize(22).fillColor("#000").text("거래명세서", L, 44, { characterSpacing: 5, lineBreak: false });
  const titleW = doc.widthOfString("거래명세서", { characterSpacing: 5 });
  doc.font("Regular").fontSize(8.5).fillColor("#666").text(copy, L + titleW + 4, 56, { lineBreak: false });

  if (d.supplier.logo) {
    try {
      doc.image(d.supplier.logo, R - 70, 46, { fit: [70, 20], align: "right" });
    } catch {
      // 로고가 깨져 있어도 명세표는 만든다
    }
  }

  // 거래일자 · 공사명 · 공사 No. (빈 값은 표시하지 않는다)
  const refs = ([["거래일자", d.date.replace(/-/g, ".")], ["공사명", d.workName], ["공사 No.", d.workNo]] as const)
    .filter(([, v]) => v && String(v).trim());
  let x = L;
  let y = 80;
  for (const [label, value] of refs) {
    doc.font("Bold").fontSize(9);
    const lw = doc.widthOfString(label) + 6;
    doc.font("Regular").fontSize(9);
    const vw = doc.widthOfString(String(value));
    if (x > L && x + lw + vw > R) { x = L; y += 14; }
    doc.font("Bold").fillColor("#222").text(label, x, y, { lineBreak: false });
    const room = R - x - lw;
    doc.font("Regular").fillColor("#000").text(String(value), x + lw, y, { width: room });
    if (vw > room) { y = doc.y - 11; x = R; } else x += lw + vw + 20;
  }
  return y + 24;
}

function drawParties(doc: any, d: StatementPdfData, top: number): number {
  const mid = L + W / 2;
  const leftW = W / 2 - 14;
  const rightX = mid + 14;
  const sealW = d.supplier.seal ? 52 : 0;
  const rightW = R - rightX - sealW;

  const block = (x: number, w: number, label: string, name: string, tail: string, rows: (string | null | undefined)[]) => {
    doc.font("Regular").fontSize(8).fillColor("#666").text(label, x, top + 10, { width: w });
    // 이름이 길면 글자를 줄여 한 줄에 넣고, 그래도 넘치면 줄을 바꾼다
    let size = 12.5;
    doc.font("Regular").fontSize(9);
    const tailW = doc.widthOfString(tail) + 5;
    doc.font("Bold").fontSize(size);
    while (size > 9 && doc.widthOfString(name) + tailW > w) doc.fontSize((size -= 0.5));
    const nameY = top + 22;
    const nameW = doc.widthOfString(name);
    let y: number;
    if (nameW + tailW <= w) {
      doc.fillColor("#000").text(name, x, nameY, { lineBreak: false });
      doc.font("Regular").fontSize(9).fillColor("#000").text(tail, x + nameW + 5, nameY + (size - 9) * 0.95, { lineBreak: false });
      y = nameY + 20;
    } else {
      doc.fillColor("#000").text(wrapWords(doc, `${name} ${tail}`, w), x, nameY, { width: w });
      y = doc.y + 4;
    }
    for (const row of rows) {
      if (!row) continue;
      doc.font("Regular").fontSize(8.5).fillColor("#444").text(wrapWords(doc, row, w), x, y, { width: w });
      y = doc.y + 2.5;
    }
    return y;
  };

  const s = d.supplier;
  const leftEnd = block(L, leftW, "공급받는자", d.customer.name, "귀하", [d.customer.address, d.customer.phone && `Tel ${d.customer.phone}`]);
  const rightEnd = block(rightX, rightW, "공급자", s.name, s.representative ? `대표이사 ${s.representative}` : "", [
    s.businessNumber && `사업자등록번호 ${s.businessNumber}`,
    s.address,
    [s.phone && `Tel ${s.phone}`, s.fax && `Fax ${s.fax}`].filter(Boolean).join(" · "),
  ]);
  if (s.seal) {
    try {
      doc.image(s.seal, R - 48, top + 13, { fit: [46, 46] });
    } catch {
      // 도장 이미지가 깨져 있으면 빼고 만든다
    }
  }
  const bottom = Math.max(leftEnd, rightEnd, top + 62) + 7;
  hline(doc, top, "#222", 1);
  hline(doc, bottom, "#C9CDD3", 0.6);
  doc.moveTo(mid, top).lineTo(mid, bottom).lineWidth(0.6).stroke("#DCDFE4");
  return bottom;
}

function drawTableHead(doc: any, y: number): number {
  doc.rect(L, y, W, 23).fill("#E8E8E8");
  doc.font("Bold").fontSize(9).fillColor("#111");
  for (const c of COLS) doc.text(c.label, c.x + PAD, y + 6, { width: c.w - PAD * 2, align: c.align, lineBreak: false });
  return y + 23;
}

function rowHeight(doc: any, l: StatementLine): number {
  doc.font("Regular").fontSize(9);
  const h = Math.max(
    doc.heightOfString(l.name || " ", { width: COLS[1].w - PAD * 2 }),
    doc.heightOfString(l.spec || " ", { width: COLS[2].w - PAD * 2 }),
  );
  return Math.max(22, h + 9);
}

function drawRow(doc: any, l: StatementLine, no: number, y: number, h: number) {
  const hidden = l.amount == null;
  const cells: Record<string, string> = {
    no: String(no),
    name: l.name,
    spec: l.spec || "",
    qty: l.quantity == null ? "" : l.quantity.toLocaleString("ko-KR"),
    price: hidden ? "-" : l.unitPrice == null ? "" : won(l.unitPrice),
    amount: hidden ? "-" : won(l.amount!),
  };
  doc.font("Regular").fontSize(9);
  for (const c of COLS) {
    const opts = { width: c.w - PAD * 2, align: c.align };
    const th = doc.heightOfString(cells[c.key] || " ", opts);
    doc.fillColor(c.key === "no" ? "#777" : c.key === "spec" ? "#444" : "#000")
      .text(cells[c.key], c.x + PAD, y + (h - th) / 2, opts);
  }
  hline(doc, y + h, "#EBEDF0", 0.6);
}

function drawFooter(doc: any, d: StatementPdfData) {
  const boxX = R - 248;
  let y = PAGE_BOTTOM - FOOTER_H + 6;
  const line = (label: string, value: string) => {
    doc.font("Regular").fontSize(9.5).fillColor("#111").text(label, boxX + 9, y, { lineBreak: false });
    doc.text(value, boxX, y, { width: 248 - 9, align: "right" });
    y += 18;
  };
  line("공급가액", won(d.supplyAmount));
  line("부가세 (10%)", won(d.vatAmount));
  doc.rect(boxX, y, 248, 27).fill("#111");
  doc.font("Bold").fontSize(12).fillColor("#FFF").text("합계", boxX + 9, y + 6.5, { lineBreak: false });
  doc.text(`${won(d.supplyAmount + d.vatAmount)}원`, boxX, y + 6.5, { width: 248 - 9, align: "right" });

  const signY = PAGE_BOTTOM - 16;
  const half = (W - 30) / 2;
  [["인수자", L], ["납품자", L + half + 30]].forEach(([label, x]) => {
    const sx = x as number;
    doc.font("Bold").fontSize(9.5).fillColor("#111").text(label as string, sx + 2, signY, { lineBreak: false });
    doc.font("Regular").fillColor("#999").text("(인)", sx, signY, { width: half - 2, align: "right" });
    hline(doc, signY + 17, "#777", 0.7, sx, sx + half);
  });
}

function drawCopy(doc: any, d: StatementPdfData, copy: string) {
  let y = drawTitle(doc, d, copy);
  y = drawParties(doc, d, y);
  y = drawTableHead(doc, y + 20);

  const heights = d.lines.map((l) => rowHeight(doc, l));
  d.lines.forEach((l, i) => {
    // 마지막 줄은 합계 칸과 같은 장에 남도록 합계 높이까지 비워 두고 판단한다
    const limit = i === d.lines.length - 1 ? PAGE_BOTTOM - FOOTER_H - 8 : PAGE_BOTTOM - 10;
    if (y + heights[i] > limit) {
      doc.font("Regular").fontSize(8.5).fillColor("#999").text("다음 장에 계속", L, PAGE_BOTTOM + 4, { width: W, align: "right" });
      doc.addPage();
      y = drawTableHead(doc, drawTitle(doc, d, copy));
    }
    drawRow(doc, l, i + 1, y, heights[i]);
    y += heights[i];
  });

  if (y + 22 < PAGE_BOTTOM - FOOTER_H) {
    doc.font("Regular").fontSize(8.5).fillColor("#999").text("이하 여백", L, y + 9, { width: W, align: "center", characterSpacing: 1.5 });
  }
  drawFooter(doc, d);
}
