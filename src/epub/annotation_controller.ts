import { AnnotationToolbar } from "../ui/annotation/annotation_toolbar.js";
import { CommentInput } from "../ui/annotation/comment_input.js";

import type { EpubDocumentModel } from "./document.js";
import type { EpubAnnotation } from "./annotation_store.js";
import type { IframeSelectionPayload } from "./iframe_bridge.js";
import type { Annotation } from "../model/annotation_data.js";

/**
 * Connects EPUB iframe text selection and Overlayer highlight clicks to Hover's
 * existing `AnnotationToolbar` and `CommentInput` singletons.
 */
export class EpubAnnotationController {
  #doc: EpubDocumentModel;
  #toolbar = AnnotationToolbar.getInstance();
  #commentInput = CommentInput.getInstance();

  constructor(doc: EpubDocumentModel) {
    this.#doc = doc;
  }

  #toAnnotationShape(annot: EpubAnnotation): Annotation {
    const pageNumber = this.#doc.locationMap.locationFor(annot.spineIndex, 0);
    return {
      id: annot.id,
      type: annot.type,
      color: annot.color,
      pageRanges: [
        {
          pageNumber,
          rects: [{ leftRatio: 0, topRatio: 0, widthRatio: 1, heightRatio: 0.02 }],
          text: annot.text,
        },
      ],
      comment: annot.comment,
      createdAt: annot.createdAt,
      updatedAt: annot.updatedAt,
    };
  }

  handleSelection(payload: IframeSelectionPayload): void {
    const { spineIndex, doc, range, text, rect } = payload;
    const clearIframeSelection = () => {
      try {
        doc.defaultView?.getSelection()?.removeAllRanges();
      } catch {}
    };

    const createFromChoice = async (
      choice: { color: any; type: any },
      comment: string | null = null,
    ) => {
      const cfi = this.#doc.getCfiFromRange(spineIndex, range);
      const annotType = choice.type === "underline" ? "underline" : "highlight";
      await this.#doc.addEpubAnnotation({
        type: annotType,
        color: choice.color,
        cfi,
        spineIndex,
        text,
        comment,
      });
      clearIframeSelection();
    };

    this.#toolbar.showForSelection(rect, {
      onAnnotate: (choice) => {
        void createFromChoice(choice);
      },
      onComment: () => {
        const choice = {
          color: AnnotationToolbar.lastColor,
          type: AnnotationToolbar.lastType,
        };
        this.#commentInput.show(rect, choice.color, "", {
          onSave: async (commentText) => {
            await createFromChoice(choice, commentText);
          },
          onCancel: () => {
            clearIframeSelection();
          },
        });
      },
      onCopy: () => {
        void navigator.clipboard?.writeText(text).catch(() => {});
        clearIframeSelection();
      },
    });
  }

  handleClearSelection(): void {
    this.#toolbar.hide();
  }

  handleAnnotationClick(annotationId: string, clientEvent: MouseEvent): void {
    const annot = this.#doc.getEpubAnnotation(annotationId);
    if (!annot) return;

    const frame = (clientEvent.target as Node | null)?.ownerDocument?.defaultView
      ?.frameElement as HTMLIFrameElement | null;
    const frameBox = frame?.getBoundingClientRect();
    const hostX = (frameBox?.left ?? 0) + clientEvent.clientX;
    const hostY = (frameBox?.top ?? 0) + clientEvent.clientY;
    const rect = new DOMRect(hostX - 4, hostY - 12, 8, 24);

    this.#toolbar.showForAnnotation(rect, this.#toAnnotationShape(annot), {
      onAnnotate: (choice) => {
        const nextType = choice.type === "underline" ? "underline" : "highlight";
        void this.#doc.updateAnnotation(annot.id, {
          color: choice.color,
          type: nextType,
        });
      },
      onComment: () => {
        this.editComment(annot.id, rect);
      },
      onDelete: () => {
        void this.#doc.deleteAnnotation(annot.id);
      },
      onCopy: () => {
        void navigator.clipboard?.writeText(annot.text).catch(() => {});
      },
    });
  }

  editComment(annotationId: string, anchorRect?: DOMRect): void {
    const annot = this.#doc.getEpubAnnotation(annotationId);
    if (!annot) return;
    const rect =
      anchorRect ??
      new DOMRect(window.innerWidth / 2 - 4, window.innerHeight / 2 - 4, 8, 8);
    this.#commentInput.show(rect, annot.color, annot.comment ?? "", {
      onSave: async (commentText) => {
        await this.#doc.updateAnnotation(annot.id, { comment: commentText });
      },
      onCancel: () => {},
    });
  }

  destroy(): void {
    this.#toolbar.hide();
    this.#commentInput.hide();
  }
}
