import type {
  EpubReadingPosition,
  PdfReadingPosition,
} from "../platform/ingest.js";

export function isRestorableReadingPosition(
  value: unknown,
  documentName: string,
  documentSize: number,
): value is PdfReadingPosition {
  if (!value || typeof value !== "object") return false;
  const position = value as Partial<PdfReadingPosition>;
  if (position.kind !== undefined && position.kind !== "pdf") return false;
  return (
    position.documentName === documentName &&
    position.documentSize === documentSize &&
    Number.isInteger(position.pageIndex) &&
    position.pageIndex >= 0 &&
    Number.isFinite(position.fx) &&
    Number.isFinite(position.fy) &&
    Number.isFinite(position.scale) &&
    position.scale > 0
  );
}

export function isRestorableEpubReadingPosition(
  value: unknown,
  documentName: string,
  documentSize: number,
): value is EpubReadingPosition {
  if (!value || typeof value !== "object") return false;
  const position = value as Partial<EpubReadingPosition>;
  return (
    position.kind === "epub" &&
    position.documentName === documentName &&
    position.documentSize === documentSize &&
    typeof position.cfi === "string" &&
    position.cfi.length > 0 &&
    Number.isInteger(position.spineIndex) &&
    position.spineIndex >= 0 &&
    Number.isFinite(position.fraction) &&
    position.fraction >= 0 &&
    position.fraction <= 1
  );
}
