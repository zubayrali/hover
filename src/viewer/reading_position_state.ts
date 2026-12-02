import type { ReadingPosition } from "../platform/ingest.js";

export function isRestorableReadingPosition(
  value: unknown,
  documentName: string,
  documentSize: number,
): value is ReadingPosition {
  if (!value || typeof value !== "object") return false;
  const position = value as Partial<ReadingPosition>;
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
