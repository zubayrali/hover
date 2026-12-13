import type { EpubLoader } from "foliate-js/epub.js";

interface ZipEntryRecord {
  filename: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/**
 * Find the End of Central Directory (EOCD) record, scanning backwards from
 * the end of the archive to tolerate trailing ZIP comments.
 */
function findEocdOffset(view: DataView): number {
  const minOffset = Math.max(0, view.byteLength - 65557);
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIG) {
      return i;
    }
  }
  throw new Error("Invalid EPUB archive: missing ZIP end-of-central-directory");
}

function parseCentralDirectory(bytes: Uint8Array): Map<string, ZipEntryRecord> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(view);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralOffset = view.getUint32(eocdOffset + 16, true);

  const decoder = new TextDecoder("utf-8");
  const map = new Map<string, ZipEntryRecord>();
  let pos = centralOffset;

  for (let i = 0; i < entryCount && pos + 46 <= bytes.byteLength; i++) {
    if (view.getUint32(pos, true) !== CENTRAL_SIG) break;
    const compressionMethod = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);

    const filename = decoder.decode(
      bytes.subarray(pos + 46, pos + 46 + nameLen),
    );
    map.set(filename, {
      filename,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return map;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

async function extractEntryBytes(
  archive: Uint8Array,
  entry: ZipEntryRecord,
): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(
    archive.buffer,
    archive.byteOffset,
    archive.byteLength,
  );
  const offset = entry.localHeaderOffset;
  if (offset + 30 > archive.byteLength || view.getUint32(offset, true) !== LOCAL_SIG) {
    throw new Error(`Corrupt ZIP local header for "${entry.filename}"`);
  }
  const nameLen = view.getUint16(offset + 26, true);
  const extraLen = view.getUint16(offset + 28, true);
  const dataStart = offset + 30 + nameLen + extraLen;
  const slice = archive.slice(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return slice;
  }
  if (entry.compressionMethod === 8) {
    return inflateRaw(slice);
  }
  throw new Error(
    `Unsupported ZIP compression method ${entry.compressionMethod} for "${entry.filename}"`,
  );
}

/**
 * Create an in-memory `foliate-js` `EpubLoader` over a ZIP `ArrayBuffer`.
 * Supports OCF-required STORE (0) and DEFLATE (8) entries with zero external
 * dependencies.
 */
export function createZipLoader(buffer: ArrayBuffer): EpubLoader {
  const bytes = new Uint8Array(buffer);
  const entries = parseCentralDirectory(bytes);
  const textDecoder = new TextDecoder("utf-8");

  const lookup = (name: string): ZipEntryRecord | undefined => {
    const direct = entries.get(name);
    if (direct) return direct;
    try {
      return entries.get(decodeURIComponent(name));
    } catch {
      return undefined;
    }
  };

  return {
    entries: Array.from(entries.values()),
    async loadText(name: string): Promise<string | null> {
      const entry = lookup(name);
      if (!entry) return null;
      const raw = await extractEntryBytes(bytes, entry);
      return textDecoder.decode(raw);
    },
    async loadBlob(name: string, type?: string): Promise<Blob | null> {
      const entry = lookup(name);
      if (!entry) return null;
      const raw = await extractEntryBytes(bytes, entry);
      return new Blob([raw], { type: type || "" });
    },
    getSize(name: string): number {
      return lookup(name)?.uncompressedSize ?? 0;
    },
  };
}
