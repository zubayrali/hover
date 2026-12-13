/**
 * Compact cover thumbnail helpers for EPUBs and PDFs.
 *
 * Produces small (~240x340) JPEG data URLs so the Home shelf loads instantly
 * from IndexedDB metadata without touching multi-MB book blobs.
 */

const MAX_THUMB_W = 240;
const MAX_THUMB_H = 340;
const JPEG_QUALITY = 0.82;

export function canvasToThumbnailDataUrl(
  source: HTMLCanvasElement,
): string | null {
  try {
    if (!source || source.width === 0 || source.height === 0) return null;
    const scale = Math.min(
      1,
      MAX_THUMB_W / source.width,
      MAX_THUMB_H / source.height,
    );
    const w = Math.max(1, Math.round(source.width * scale));
    const h = Math.max(1, Math.round(source.height * scale));
    const out = document.createElement("canvas");
    out.width = w;
    out.height = h;
    const ctx = out.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    return out.toDataURL("image/jpeg", JPEG_QUALITY);
  } catch {
    return null;
  }
}

export async function blobToThumbnailDataUrl(
  blob: Blob | null | undefined,
): Promise<string | null> {
  if (!blob || blob.size === 0) return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const scale = Math.min(
      1,
      MAX_THUMB_W / img.naturalWidth,
      MAX_THUMB_H / img.naturalHeight,
    );
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Lightly inspect an EPUB File (using dynamic import so Home doesn't pull
 * `foliate-js` on initial paint) to extract its title, author, and cover art
 * when adding books directly to the Library.
 */
export async function extractEpubQuickMeta(file: File): Promise<{
  title: string | null;
  author: string | null;
  coverDataUrl: string | null;
}> {
  try {
    const { EpubDocumentModel } = await import("../epub/document.js");
    const buf = await file.arrayBuffer();
    const model = new EpubDocumentModel();
    try {
      await model.load(buf, undefined, { name: file.name, url: null });
      const title = await model.getDocumentTitle();
      const meta = await model.getDisplayMetadata();
      const author = meta.Author || null;
      const coverBlob = await model.getBook()?.getCover?.();
      const coverDataUrl = await blobToThumbnailDataUrl(coverBlob);
      return { title, author, coverDataUrl };
    } finally {
      await model.close();
    }
  } catch {
    return { title: null, author: null, coverDataUrl: null };
  }
}
