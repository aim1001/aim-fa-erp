// AI 비서 첨부: 이미지(붙여넣기·끌어놓기·파일 선택), PDF, 엑셀/CSV/텍스트.
// 브라우저에서 미리 줄여서 보낸다 — 서버 요청 한도(10MB)와 API 비용을 넘지 않게.
//  · 이미지: 긴 변 2000px로 줄이고 JPEG로 압축(작은 PNG 캡처는 글자가 선명하도록 그대로)
//  · PDF: 원본 그대로(4MB까지)
//  · 엑셀/CSV/텍스트: 표를 글자(CSV)로 바꿔 보낸다(20만 자까지)

export const LIMITS = {
  perMessage: 5, // 한 번에 첨부할 수 있는 개수
  imageOriginalBytes: 20 * 1024 * 1024, // 이미지 원본(줄이기 전) 최대
  imageMaxEdge: 2000, // 이미지 긴 변(px)
  imageSentBytes: 1.5 * 1024 * 1024, // 줄인 뒤 한 장 최대
  pdfBytes: 4 * 1024 * 1024, // PDF 원본 최대
  textChars: 200_000, // 표·텍스트 파일을 글자로 바꾼 뒤 최대
  conversationBytes: 7 * 1024 * 1024, // 대화 전체에 쌓인 첨부 합계(매 질문마다 다시 보내므로)
};

export type Attachment =
  | { kind: "image"; name: string; mediaType: string; data: string; bytes: number }
  | { kind: "pdf"; name: string; data: string; bytes: number }
  | { kind: "text"; name: string; text: string; bytes: number };

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const TEXT_EXT = /\.(csv|tsv|txt|md|json)$/i;
const SHEET_EXT = /\.(xlsx|xls|xlsm)$/i;

export const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,application/pdf,.xlsx,.xls,.xlsm,.csv,.tsv,.txt";

export function formatBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(n / 1024))}KB`;
}

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("파일을 읽지 못했습니다."));
    r.readAsDataURL(blob);
  });
}

const base64Of = (dataUrl: string) => dataUrl.slice(dataUrl.indexOf(",") + 1);
const bytesOfBase64 = (b64: string) => Math.floor((b64.length * 3) / 4);

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("이미지를 열지 못했습니다."));
    };
    img.src = url;
  });
}

async function prepareImage(file: File, name: string): Promise<Attachment> {
  if (file.size > LIMITS.imageOriginalBytes)
    throw new Error(`'${name}'이(가) 너무 큽니다(${formatBytes(file.size)}). 이미지는 ${formatBytes(LIMITS.imageOriginalBytes)}까지 넣을 수 있습니다.`);
  const img = await loadImage(file);
  const longEdge = Math.max(img.naturalWidth, img.naturalHeight);

  // 작은 PNG/JPEG 캡처는 그대로(다시 압축하면 표 글자가 뭉개질 수 있음)
  if (longEdge <= LIMITS.imageMaxEdge && file.size <= 1024 * 1024 && file.type !== "image/gif") {
    const data = base64Of(await readAsDataUrl(file));
    return { kind: "image", name, mediaType: file.type, data, bytes: bytesOfBase64(data) };
  }

  for (const [edge, quality] of [
    [LIMITS.imageMaxEdge, 0.88],
    [LIMITS.imageMaxEdge, 0.75],
    [1600, 0.75],
    [1200, 0.7],
  ] as const) {
    const scale = Math.min(1, edge / longEdge);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("이미지를 처리하지 못했습니다.");
    ctx.fillStyle = "#fff"; // 투명 배경 PNG → 흰 배경
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const data = base64Of(canvas.toDataURL("image/jpeg", quality));
    const bytes = bytesOfBase64(data);
    if (bytes <= LIMITS.imageSentBytes) return { kind: "image", name, mediaType: "image/jpeg", data, bytes };
  }
  throw new Error(`'${name}'을(를) 충분히 줄이지 못했습니다. 필요한 부분만 잘라서 다시 넣어 주세요.`);
}

async function prepareSheet(file: File, name: string): Promise<Attachment> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  const parts = wb.SheetNames.map((sheet) => {
    const csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheet], { blankrows: false });
    return `[시트: ${sheet}]\n${csv.trim()}`;
  });
  return clampText(name, parts.join("\n\n"));
}

function clampText(name: string, text: string): Attachment {
  const t = text.length > LIMITS.textChars ? `${text.slice(0, LIMITS.textChars)}\n...(내용이 길어 ${LIMITS.textChars.toLocaleString()}자에서 잘림)` : text;
  return { kind: "text", name, text: t, bytes: new Blob([t]).size };
}

export async function prepareAttachment(file: File): Promise<Attachment> {
  const name = file.name || (file.type.startsWith("image/") ? "붙여넣은 이미지.png" : "첨부 파일");
  if (IMAGE_TYPES.includes(file.type)) return prepareImage(file, name);
  if (file.type === "application/pdf" || /\.pdf$/i.test(name)) {
    if (file.size > LIMITS.pdfBytes)
      throw new Error(`'${name}'이(가) 너무 큽니다(${formatBytes(file.size)}). PDF는 ${formatBytes(LIMITS.pdfBytes)}까지 넣을 수 있습니다. 필요한 쪽만 저장해서 넣어 주세요.`);
    const data = base64Of(await readAsDataUrl(file));
    return { kind: "pdf", name, data, bytes: bytesOfBase64(data) };
  }
  if (SHEET_EXT.test(name)) return prepareSheet(file, name);
  if (TEXT_EXT.test(name) || file.type.startsWith("text/")) return clampText(name, await file.text());
  throw new Error(`'${name}'은(는) 넣을 수 없는 형식입니다. 이미지(PNG·JPG·WEBP·GIF), PDF, 엑셀, CSV, 텍스트만 됩니다.`);
}

// ── API 메시지 블록으로 변환 / 화면 표시용으로 되읽기 ──
// 각 첨부 앞에 "[첨부 1: 이름]" 글자 블록을 둔다(모델이 "첨부 2"처럼 가리킬 수 있고, 화면이 이름을 보여줄 수 있게).

const LABEL_RE = /^\[첨부 (\d+): (.+?)\]$/;

export function toBlocks(atts: Attachment[], text: string): any[] {
  const blocks: any[] = [];
  atts.forEach((a, i) => {
    const label = `[첨부 ${i + 1}: ${a.name}]`;
    if (a.kind === "image") {
      blocks.push({ type: "text", text: label });
      blocks.push({ type: "image", source: { type: "base64", media_type: a.mediaType, data: a.data } });
    } else if (a.kind === "pdf") {
      blocks.push({ type: "text", text: label });
      blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: a.data } });
    } else {
      blocks.push({ type: "text", text: `${label}\n${a.text}` });
    }
  });
  blocks.push({ type: "text", text: text || "첨부한 내용을 확인해 줘." });
  return blocks;
}

export type ShownAttachment = { name: string; kind: "image" | "pdf" | "text" | "gone"; src?: string };

/** 사용자 메시지 블록 → (보여줄 질문 글자, 첨부 목록) */
export function readUserBlocks(blocks: any[]): { text: string; attachments: ShownAttachment[] } {
  const attachments: ShownAttachment[] = [];
  const texts: string[] = [];
  let pendingName: string | null = null;
  for (const b of blocks) {
    if (b?.type === "text" && typeof b.text === "string") {
      const first = b.text.split("\n", 1)[0];
      const m = first.match(LABEL_RE);
      if (m) {
        if (b.text.includes("\n")) attachments.push({ name: m[2], kind: "text" });
        else pendingName = m[2];
        continue;
      }
      if (b.text.startsWith("[첨부 원본 없음:")) {
        attachments.push({ name: b.text.replace(/^\[첨부 원본 없음: (.*)\][\s\S]*$/, "$1"), kind: "gone" });
        continue;
      }
      texts.push(b.text);
    } else if (b?.type === "image") {
      attachments.push({
        name: pendingName ?? "이미지",
        kind: "image",
        src: b.source?.type === "base64" ? `data:${b.source.media_type};base64,${b.source.data}` : undefined,
      });
      pendingName = null;
    } else if (b?.type === "document") {
      attachments.push({ name: pendingName ?? "PDF", kind: "pdf" });
      pendingName = null;
    }
  }
  return { text: texts.join("\n"), attachments };
}

/** 대화에 쌓인 첨부(이미지·PDF) 크기 합계 */
export function historyAttachmentBytes(history: Array<{ content: unknown }>): number {
  let total = 0;
  for (const m of history) {
    if (!Array.isArray(m.content)) continue;
    for (const b of m.content as any[]) {
      if ((b?.type === "image" || b?.type === "document") && b.source?.type === "base64") total += bytesOfBase64(b.source.data);
    }
  }
  return total;
}

/** 브라우저 저장(sessionStorage)용: 이미지·PDF 원본은 빼고 이름만 남긴다(저장 한도 5MB) */
export function stripForStorage<T extends { role: string; content: unknown }>(history: T[]): T[] {
  return history.map((m) => {
    if (m.role !== "user" || !Array.isArray(m.content)) return m;
    let lastLabel = "첨부";
    const content = (m.content as any[]).flatMap((b) => {
      if (b?.type === "text" && typeof b.text === "string") {
        const mm = b.text.match(LABEL_RE);
        if (mm && !b.text.includes("\n")) {
          lastLabel = mm[2];
          return [];
        }
        return [b];
      }
      if (b?.type === "image" || b?.type === "document")
        return [{ type: "text", text: `[첨부 원본 없음: ${lastLabel}] (새로고침 전에 첨부했던 파일. 내용이 필요하면 다시 첨부해 달라고 할 것)` }];
      return [b];
    });
    return { ...m, content };
  });
}
