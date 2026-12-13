import { PDFDocumentModel } from "./model/doc.js";
import { EpubDocumentModel } from "./epub/document.js";
import { SplitWindowManager } from "./viewer/window_manager.js";
import { ReadingPositionPersistence } from "./viewer/reading_position.js";
import { ActiveReadingTracker } from "./viewer/reading_tracker.js";
import { FileMenu } from "./ui/controls/file_menu.js";
import { HomeButton } from "./ui/controls/home_button.js";
import { HomePage } from "./ui/controls/home_page.js";
import { LoadingOverlay } from "./ui/controls/loading_overlay.js";
import { OnboardingWalkthrough } from "./ui/settings/onboarding.js";
import { Config } from "./ui/settings/config.js";
import { shouldStartInNightMode } from "./ui/settings/night_mode.js";
import { TrailStore } from "./ui/trail/trail_store.js";
import { TrailLinker } from "./ui/trail/trail_linker.js";
import { TrailOverlay } from "./ui/trail/trail_overlay.js";
import {
  documentStorageKey,
  fetchPdfFromUrl,
  getIntendedUrl,
  hasPendingDocument,
  ingestFile,
  isExtensionContext,
  rememberOpenedDocument,
  resolveDocumentSource,
} from "./platform/ingest.js";
import { detectFormatFromBuffer, isSupportedFile } from "./platform/format.js";
import { shouldOpenHomeView } from "./platform/home_routing.js";
import {
  recordDocumentOpened,
  updateLibraryDocumentMeta,
} from "./platform/library_store.js";
import {
  blobToThumbnailDataUrl,
  canvasToThumbnailDataUrl,
} from "./platform/covers.js";

import type { LoadProgress } from "./platform/ingest.js";
import type { ReaderDocument } from "./model/reader_doc.js";
import type { ViewerPane } from "./viewer/viewpane.js";
import type { EpubPane } from "./viewer/epub_pane.js";

import "../styles/index.css";

const el = {
  wd: document.getElementById("window-container"),
  pageNum: document.getElementById("current-page"),
};

/**
 * Loading phases, as the user reads them. Keys are the `phase` strings the
 * model and the ingest layer report.
 */
const STATUS_MESSAGES = {
  "loading-wasm": "Loading PDF engine...",
  "downloading-wasm": "Downloading PDF engine...",
  "parsing-wasm": "PDF engine warming up...",
  "initializing-pdfium": "Initializing PDFium...",
  ready: "Engine ready",
  "initializing engine": "Initializing PDF engine...",
  downloading: "Downloading document...",
  parsing: "Parsing PDF...",
  "parsing-epub": "Opening EPUB...",
  "building-toc": "Loading chapters...",
  processing: "Processing document...",
  caching: "Caching pages...",
  "loading bookmarks": "Loading bookmarks...",
  "loading annotations": "Loading annotations...",
  "building outline": "Building outline...",
  "initializing search": "Initializing search...",
  "indexing text": "Indexing text...",
  "indexing references": "Indexing references...",
  complete: "Complete",
};

function getStatusMessage(phase: string): string {
  return STATUS_MESSAGES[phase as keyof typeof STATUS_MESSAGES] || "Loading...";
}

/**
 * The content script paints its own overlay over the original PDF tab so the
 * hand-off doesn't flash white. Remove it — and the style tag it injected —
 * once we have our own.
 */
function adoptContentScriptOverlay() {
  const existing = document.getElementById("hover-loading-overlay");
  if (!existing) return false;
  existing.remove();
  const styles = document.querySelectorAll("style");
  for (const s of styles) {
    if (s.textContent?.includes("hover-loading-overlay")) {
      s.remove();
    }
  }
  return true;
}

/**
 * Release a document that will never be shown.
 *
 * A loaded model holds two PDFium documents in the WASM heap — the engine's,
 * and the low-level handle's, which also owns the file buffer PDFium keeps
 * referencing. Nothing else frees those, so any path that abandons a model
 * while the page stays open has to close it by hand. Failures here are
 * reported and swallowed: the caller is already handling a more interesting
 * error than this one.
 */
async function closeQuietly(model: ReaderDocument) {
  try {
    await model.close();
  } catch (err) {
    console.warn("[Main] Error closing abandoned document:", err);
  }
}

/**
 * Build the viewer around a loaded model: window manager, file menu, title.
 */
async function constructViewer(
  model: ReaderDocument,
  docName: string,
): Promise<{ wm: SplitWindowManager; fileMenu: FileMenu }> {
  const wm = new SplitWindowManager(el.wd, model);
  await wm.initialize();
  const fileMenu = new FileMenu(wm);
  new HomeButton();
  document.title = docName.replace(/\.(?:pdf|epub)$/i, "");
  return { wm, fileMenu };
}

function attachGlobalDragAndDrop() {
  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  });
  window.addEventListener("drop", async (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file || !isSupportedFile(file)) return;
    e.preventDefault();
    try {
      await ingestFile(file);
      window.location.href = window.location.pathname;
    } catch (err) {
      console.error("[Main] Failed to open dropped file:", err);
    }
  });
}

/**
 * The trail system layers on top of an already-rendered document, so every
 * failure in here is a warning rather than a load error.
 */
async function initializeTrail(
  pdfmodel: PDFDocumentModel,
  detectedTitle: string | null,
  originalUrl: string | null,
) {
  try {
    const trailStore = new TrailStore();
    await trailStore.initialize();
    const trailLinker = new TrailLinker(pdfmodel, trailStore, originalUrl);
    trailLinker.initialize();
    await trailLinker.matchOnOpen(detectedTitle);
    new TrailOverlay(trailStore, detectedTitle, originalUrl).initialize();
  } catch (err) {
    console.warn("[Trail] Failed to initialize:", err);
  }
}

/**
 * First launch with a URL-based open: park the URL the user actually wanted,
 * then show the tutorial paper and walk them through it. Onboarding does not
 * start otherwise — there would be nothing to return to afterwards.
 */
async function runOnboarding(
  loadingOverlay: LoadingOverlay,
  onProgress: (p: {
    loaded: number;
    total: number;
    percent: number;
    phase: string;
  }) => void,
  intendedUrl: string,
) {
  OnboardingWalkthrough.saveIntendedUrl(intendedUrl);

  loadingOverlay.setProgress(0.1, "Fetching tutorial document...");
  const tutorialData = await fetchPdfFromUrl(
    OnboardingWalkthrough.getDefaultPaperUrl(),
    onProgress,
  );

  const pdfmodel = new PDFDocumentModel();
  try {
    await pdfmodel.load(tutorialData, onProgress);
    loadingOverlay.setProgress(0.95, "Initializing viewer...");

    const { wm, fileMenu } = await constructViewer(pdfmodel, "Tutorial");
    document.title = "Welcome to Hover - Tutorial";
    await loadingOverlay.hide();

    await pdfmodel.buildIndex();

    setTimeout(async () => {
      const onboarding = new OnboardingWalkthrough(wm, fileMenu);
      await onboarding.start();
    }, 500);
  } catch (err) {
    // loadPdf's catch can't see this model, so release it here before the
    // error travels up to it. See the note there.
    await closeQuietly(pdfmodel);
    throw err;
  }
}

async function openHomePage(autoOpenPicker = false) {
  adoptContentScriptOverlay();
  const home = new HomePage(el.wd);
  await home.initialize({ autoOpenPicker });
}

function schedulePdfCoverCapture(wm: SplitWindowManager, docId: string) {
  const pane = wm.panes[0] as unknown as ViewerPane | undefined;
  if (!pane || pane.kind !== "pdf") return;
  let attempts = 0;
  const tryCapture = () => {
    attempts++;
    const firstCanvas = pane.pages?.[0]?.canvas;
    if (firstCanvas && firstCanvas.width > 0 && firstCanvas.height > 0) {
      const thumb = canvasToThumbnailDataUrl(firstCanvas);
      if (thumb) {
        void updateLibraryDocumentMeta(docId, { coverDataUrl: thumb });
        return;
      }
    }
    if (attempts < 12) {
      setTimeout(tryCapture, 400);
    }
  };
  setTimeout(tryCapture, 500);
}

async function loadPdf(isFirstLaunch = false) {
  adoptContentScriptOverlay();

  const intendedUrl = getIntendedUrl();
  const params = new URLSearchParams(window.location.search);
  const hasPending = await hasPendingDocument();

  if (
    !isFirstLaunch &&
    shouldOpenHomeView({
      search: window.location.search,
      isExtension: isExtensionContext(),
      hasPending,
      hasIntendedUrl: Boolean(intendedUrl),
      newtabBehavior: Config.get("newtab_behavior"),
    })
  ) {
    await openHomePage(params.has("picker"));
    return;
  }

  const loadingOverlay = new LoadingOverlay();
  loadingOverlay.show();

  const onProgress = ({ total, percent, phase }: LoadProgress) => {
    if (total === -1) {
      loadingOverlay.setIndeterminate(getStatusMessage(phase));
    } else {
      loadingOverlay.setProgress(percent / 100, getStatusMessage(phase));
    }
  };

  const onStatus = (message: string, fraction?: number) => {
    if (fraction === undefined) loadingOverlay.setIndeterminate(message);
    else loadingOverlay.setProgress(fraction, message);
  };

  // Declared out here so the catch below can release it: everything after
  // load() runs with a live document, and this page stays open on failure.
  let activeModel: ReaderDocument | null = null;

  try {
    if (isFirstLaunch && intendedUrl) {
      await runOnboarding(loadingOverlay, onProgress, intendedUrl);
      return;
    }
    if (isFirstLaunch) {
      await OnboardingWalkthrough.markCompleted();
      if (
        shouldOpenHomeView({
          search: window.location.search,
          isExtension: isExtensionContext(),
          hasPending,
          hasIntendedUrl: false,
          newtabBehavior: Config.get("newtab_behavior"),
        })
      ) {
        loadingOverlay.destroy();
        await openHomePage(params.has("picker"));
        return;
      }
    }

    const source = await resolveDocumentSource({ onStatus, onProgress });

    if (!source) {
      loadingOverlay.destroy();
      await openHomePage(params.has("picker"));
      return;
    }

    if (source.url) {
      document.documentElement.dataset.hoverOriginalUrl = source.url;
    }

    const format =
      source.format ?? detectFormatFromBuffer(source.data, source.name) ?? "pdf";

    loadingOverlay.setProgress(0.1, "Loading document...");
    const documentSize = source.data.byteLength;
    const docId = documentStorageKey(source.name, documentSize, source.url);

    if (format === "epub") {
      const epubModel = new EpubDocumentModel();
      activeModel = epubModel;
      await epubModel.load(source.data, onProgress, {
        name: source.name,
        url: source.url,
      });
      loadingOverlay.setProgress(0.95, "Initializing viewer...");

      const { wm } = await constructViewer(epubModel, source.name);
      const recordWithFmt = { ...source, format: "epub" as const };
      void rememberOpenedDocument(recordWithFmt);

      const detectedTitle = await epubModel.getDocumentTitle();
      const displayMeta = await epubModel.getDisplayMetadata();
      void recordDocumentOpened(recordWithFmt, {
        title: detectedTitle,
        author: displayMeta.Author || null,
      }).then(async () => {
        try {
          const coverBlob = await epubModel.getBook()?.getCover?.();
          const coverDataUrl = await blobToThumbnailDataUrl(coverBlob);
          if (coverDataUrl) {
            await updateLibraryDocumentMeta(docId, { coverDataUrl });
          }
        } catch {}
      });

      if (source.url === null) {
        await new ReadingPositionPersistence(
          wm,
          source.name,
          documentSize,
        ).initialize();
      }

      const tracker = new ActiveReadingTracker(docId);
      tracker.start();
      for (const pane of wm.panes) {
        if (pane.kind === "epub") {
          (pane as EpubPane).onLocationChange(() => tracker.markActive());
        }
      }

      await loadingOverlay.hide();
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );

      if (detectedTitle) {
        document.title = detectedTitle;
      }

      await epubModel.buildIndex();
      return;
    }

    const pdfmodel = new PDFDocumentModel();
    activeModel = pdfmodel;
    await pdfmodel.load(source.data, onProgress);
    loadingOverlay.setProgress(0.95, "Initializing viewer...");

    const { wm } = await constructViewer(pdfmodel, source.name);
    const recordWithFmt = { ...source, format: "pdf" as const };
    void rememberOpenedDocument(recordWithFmt);
    void recordDocumentOpened(recordWithFmt);

    if (source.url === null) {
      await new ReadingPositionPersistence(
        wm,
        source.name,
        documentSize,
      ).initialize();
    }

    const tracker = new ActiveReadingTracker(docId);
    tracker.start();

    await loadingOverlay.hide();
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );

    schedulePdfCoverCapture(wm, docId);

    // Indexing runs after the first paint. The UI subtrees that depend on its
    // results subscribe to `index-ready` themselves.
    await pdfmodel.buildIndex();

    const detectedTitle = await pdfmodel.getDocumentTitle();
    if (detectedTitle) {
      document.title = detectedTitle;
    }
    try {
      const pdfMeta = await pdfmodel.getMetadata();
      void updateLibraryDocumentMeta(docId, {
        title: detectedTitle || pdfMeta.title || null,
        author: pdfMeta.author || null,
      });
    } catch {}

    await initializeTrail(pdfmodel, detectedTitle, source.url);
  } catch (error) {
    console.error("[Main] Error loading document:", error);
    if (activeModel) await closeQuietly(activeModel);
    loadingOverlay.destroy();
    el.wd.innerHTML = `
      <div style="color: red; text-align: center; padding: 50px;">
        <h2>Failed to load document</h2>
        <p>${error instanceof Error ? error.message : String(error)}</p>
        <p style="font-size: 12px; color: #666; margin-top: 20px;">
          ${
            isExtensionContext()
              ? "Try uploading a PDF or EPUB file directly using Home or the extension popup."
              : "DEV MODE: Pass a URL with ?file=https://... or drop a PDF/EPUB file."
          }
        </p>
      </div>
    `;
  }
}

async function main() {
  console.log(`

 _____                 _
|  |  |___ _ _ ___ ___|_|___ ___
|     | . | | | -_|  _| |   | . |
|__|__|___|\\_/|___|_| |_|_|_|_  |
                            |___|


 ___ ___ ___ ___ ___ ___ ___
|___|___|___|___|___|___|___|

  `);
  try {
    await Config.load();
  } catch (err) {
    console.warn("[Main] Config.load failed — continuing with defaults:", err);
  }
  applyInitialNightMode();
  attachGlobalDragAndDrop();
  const isFirstLaunch = await OnboardingWalkthrough.isFirstLaunch();
  await loadPdf(isFirstLaunch);
}

/**
 * Decide whether to launch in night mode, based on the user's startup
 * preference. Applied before any UI is constructed so there's no flash.
 */
function applyInitialNightMode() {
  const isNight = shouldStartInNightMode(
    Config.get("night_mode_startup"),
    !!Config.get("night_mode_last"),
  );
  document.body.classList.toggle("night-mode", isNight);
}

main();
