/**
 * Format detection for supported document types (PDF and EPUB).
 *
 * Browsers often omit or genericize `file.type` for `.epub` files ("" or
 * "application/octet-stream"), so detection checks magic bytes, MIME types,
 * and filename extensions together.
 */

export type DocumentFormat = "pdf" | "epub";

const PDF_MIME = "application/pdf";
const EPUB_MIMES = new Set([
  "application/epub+zip",
  "application/epub",
  "application/x-epub+zip",
]);

function hasPdfMagic(data: ArrayBuffer): boolean {
  if (data.byteLength < 5) return false;
  const header = new Uint8Array(data, 0, 5);
  return (
    header[0] === 0x25 && // %
    header[1] === 0x50 && // P
    header[2] === 0x44 && // D
    header[3] === 0x46 && // F
    header[4] === 0x2d // -
  );
}

function hasZipMagic(data: ArrayBuffer): boolean {
  if (data.byteLength < 4) return false;
  const header = new Uint8Array(data, 0, 4);
  return (
    header[0] === 0x50 && // P
    header[1] === 0x4b && // K
    header[2] === 0x03 &&
    header[3] === 0x04
  );
}

function hasEpubMimetypeEntry(data: ArrayBuffer): boolean {
  if (!hasZipMagic(data)) return false;
  const probeLen = Math.min(data.byteLength, 256);
  const text = new TextDecoder("latin1").decode(
    new Uint8Array(data, 0, probeLen),
  );
  return text.includes("application/epub+zip");
}

function formatFromName(name?: string): DocumentFormat | null {
  if (!name) return null;
  const cleaned = name.split("?")[0].split("#")[0].toLowerCase();
  if (cleaned.endsWith(".pdf")) return "pdf";
  if (cleaned.endsWith(".epub")) return "epub";
  return null;
}

function formatFromMime(mimeType?: string): DocumentFormat | null {
  if (!mimeType) return null;
  const normalized = mimeType.split(";")[0].trim().toLowerCase();
  if (normalized === PDF_MIME) return "pdf";
  if (EPUB_MIMES.has(normalized)) return "epub";
  return null;
}

export function detectFormatFromBuffer(
  data: ArrayBuffer,
  name?: string,
  mimeType?: string,
): DocumentFormat | null {
  if (hasPdfMagic(data)) return "pdf";
  if (hasEpubMimetypeEntry(data)) return "epub";
  if (hasZipMagic(data)) {
    const byHint = formatFromMime(mimeType) ?? formatFromName(name);
    if (byHint === "epub") return "epub";
  }
  return null;
}

export function detectFormatFromFile(
  file: File,
  data?: ArrayBuffer,
): DocumentFormat | null {
  if (data) {
    return detectFormatFromBuffer(data, file.name, file.type);
  }
  return formatFromMime(file.type) ?? formatFromName(file.name);
}

export function isSupportedFile(file: File | null | undefined): boolean {
  if (!file) return false;
  return detectFormatFromFile(file) !== null;
}

export const SUPPORTED_FILE_ACCEPT =
  ".pdf,.epub,application/pdf,application/epub+zip";

export function documentStorageKey(
  name: string,
  size: number,
  url: string | null = null,
): string {
  if (url) return `url:${url}`;
  return `file:${name}:${size}`;
}
