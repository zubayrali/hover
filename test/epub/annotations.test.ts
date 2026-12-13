import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import "fake-indexeddb/auto";
import { DocEvent } from "../../src/model/doc_events.js";

const DB_NAME = "hover-epub-annotations";

function deleteAnnotationDb(): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("deleteDatabase blocked"));
  });
}

describe("EpubAnnotationStore", () => {
  let EpubAnnotationStore: typeof import("../../src/epub/annotation_store.js").EpubAnnotationStore;

  beforeAll(async () => {
    ({ EpubAnnotationStore } = await import("../../src/epub/annotation_store.js"));
  });

  beforeEach(async () => {
    await deleteAnnotationDb();
  });

  test("persists CRUD operations in IndexedDB isolated per book key and emits DocEvents", async () => {
    const events: string[] = [];
    const notifier = {
      notify(event: string) {
        events.push(event);
      },
    };

    const storeA = new EpubAnnotationStore(notifier);
    await storeA.load("file:book-a.epub:1000");

    const added = await storeA.addAnnotation({
      type: "highlight",
      color: "yellow",
      cfi: "epubcfi(/6/4!/4/2/1:0,/4/2/1:24)",
      spineIndex: 1,
      text: "Important passage",
      comment: "Check later",
    });
    expect(added.id).toBeTruthy();
    expect(storeA.hasAnnotations()).toBe(true);
    expect(storeA.getAnnotationsForSection(1)).toHaveLength(1);
    expect(events).toEqual([DocEvent.ANNOTATION_ADDED]);

    await storeA.updateAnnotation(added.id, { color: "blue", comment: "Updated note" });
    expect(storeA.getAnnotation(added.id)?.color).toBe("blue");
    expect(storeA.getAnnotation(added.id)?.comment).toBe("Updated note");
    expect(events).toEqual([DocEvent.ANNOTATION_ADDED, DocEvent.ANNOTATION_UPDATED]);

    // Reload in a fresh store for book A — persisted!
    const reloadedA = new EpubAnnotationStore();
    await reloadedA.load("file:book-a.epub:1000");
    expect(reloadedA.getAllAnnotations()).toHaveLength(1);
    expect(reloadedA.getAllAnnotations()[0].color).toBe("blue");

    // Different book key is completely isolated.
    const storeB = new EpubAnnotationStore();
    await storeB.load("file:book-b.epub:2000");
    expect(storeB.hasAnnotations()).toBe(false);

    // Delete comment & delete annotation
    await storeA.deleteAnnotationComment(added.id);
    expect(storeA.getAnnotation(added.id)?.comment).toBeNull();
    await storeA.deleteAnnotation(added.id);
    expect(storeA.hasAnnotations()).toBe(false);
    expect(events.at(-1)).toBe(DocEvent.ANNOTATION_DELETED);
  });

  test("exports highlights cleanly as Markdown and JSON", async () => {
    const store = new EpubAnnotationStore();
    await store.load("file:export.epub:500");
    await store.addAnnotation({
      type: "highlight",
      color: "green",
      cfi: "epubcfi(/6/2!/4/2/1:0,/4/2/1:10)",
      spineIndex: 0,
      text: "First quoted line",
      comment: "Great insight",
    });
    await store.addAnnotation({
      type: "underline",
      color: "red",
      cfi: "epubcfi(/6/4!/4/2/1:0,/4/2/1:12)",
      spineIndex: 1,
      text: "Second quoted line",
    });

    const md = store.exportAsMarkdown("Deep Work");
    expect(md).toContain("# Deep Work — Highlights & Notes");
    expect(md).toContain("> First quoted line");
    expect(md).toContain("Great insight");
    expect(md).toContain("> Second quoted line");

    const parsed = JSON.parse(store.exportAsJson("Deep Work"));
    expect(parsed.title).toBe("Deep Work");
    expect(parsed.annotations).toHaveLength(2);
    expect(parsed.annotations[0].text).toBe("First quoted line");
  });
});
