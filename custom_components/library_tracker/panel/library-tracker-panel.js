// Library Tracker – Custom Panel Web Component
// Communicates directly with Home Assistant WebSocket API via this.hass.callWS(...)

// Cache-busting: __init__.py appends ?v=<integration version> to this
// module's own URL so a new release forces a fresh fetch of the module
// itself. Reuse that same query string for the sibling static assets
// (style.css, html5-qrcode.min.js) below, which are fetched separately
// and would otherwise keep serving a stale cached copy under the same
// unversioned URL even after the module itself updated.
const CACHE_BUST = new URL(import.meta.url).search;

class LibraryTrackerPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._initialized = false;

    this._currentFilter = "all";
    this._currentSearchQuery = "";
    this._currentSeriesFilterId = null;
    this._currentSort = "added";
    this._html5QrCode = null;
    this._currentBooksRaw = [];
    this._currentBooks = [];
    this._currentAuthors = [];

    this._currentDetailBook = null;
    this._pendingCoverBase64 = null;
    this._coverStream = null;
    this._lastCoverSource = null;

    this._SETTINGS_STORAGE_KEY = "library_tracker_settings";
  }

  set hass(hass) {
    const isFirst = !this._hass;
    this._hass = hass;
    if (isFirst && this.isConnected && !this._initialized) {
      this._init();
    }
  }

  get hass() {
    return this._hass;
  }

  connectedCallback() {
    if (this._hass && !this._initialized) {
      this._init();
    }
  }

  disconnectedCallback() {
    this._stopScanner();
    this._stopCoverCamera();
  }

  // html5-qrcode looks up its target element via the *global*
  // document.getElementById("qr-reader") internally and cannot see into
  // our shadow root. Rather than permanently replacing
  // document.getElementById for the whole HA frontend (which would risk
  // silently redirecting unrelated lookups from other panels/cards into
  // our shadow root), patch it only transiently, only for that one exact
  // id, and only while an html5-qrcode call is actually running.
  _withPatchedGetElementById(fn) {
    const origGet = document.getElementById.bind(document);
    const self = this;
    document.getElementById = function (id) {
      if (id === "qr-reader" && self.shadowRoot) {
        const el = self.shadowRoot.getElementById(id);
        if (el) return el;
      }
      return origGet(id);
    };
    const restore = () => {
      document.getElementById = origGet;
    };
    try {
      const result = fn();
      if (result && typeof result.finally === "function") {
        return result.finally(restore);
      }
      restore();
      return result;
    } catch (err) {
      restore();
      throw err;
    }
  }

  $(selector) {
    return this.shadowRoot ? this.shadowRoot.querySelector(selector) : null;
  }

  $$(selector) {
    return this.shadowRoot ? this.shadowRoot.querySelectorAll(selector) : [];
  }

  _init() {
    if (this._initialized) return;
    this._initialized = true;

    this.shadowRoot.innerHTML = `
      <link rel="stylesheet" href="/library_tracker_panel/style.css${CACHE_BUST}" />
      <header class="lt-header">
        <div class="lt-header__left">
          <span class="lt-header__icon">📚</span>
          <h1 class="lt-header__title">Library Tracker</h1>
        </div>
        <nav class="lt-nav" id="main-nav">
          <button class="lt-nav__btn lt-nav__btn--active" data-tab="tab-books">📚 Bücher</button>
          <button class="lt-nav__btn" data-tab="tab-authors">✍️ Autoren</button>
          <button class="lt-nav__btn" data-tab="tab-scanner">📷 ISBN-Scanner</button>
          <button class="lt-nav__btn" data-tab="tab-releases">🔔 Neu entdeckt<span id="releases-badge" class="lt-nav__badge" hidden>0</span></button>
        </nav>
        <span class="lt-version-badge" id="version-badge" hidden></span>
        <button id="btn-open-settings" class="lt-icon-btn" title="Einstellungen" aria-label="Einstellungen">⚙️</button>
      </header>

      <main class="lt-main">
        <div id="dashboard-container">
          <!-- TAB 1: BOOKS -->
          <section id="tab-books" class="lt-tab-content">
            <div class="lt-toolbar">
              <div class="lt-filter-chips">
                <button class="lt-chip lt-chip--active" data-filter="all">Alle</button>
                <button class="lt-chip" data-filter="gelesen">Gelesen</button>
                <button class="lt-chip" data-filter="ungelesen">Ungelesen</button>
                <button class="lt-chip" data-filter="wunschliste">Wunschliste</button>
                <button class="lt-chip" data-filter="duplikate">Duplikate</button>
              </div>
              <div id="books-sort-container" class="lt-sort-box">
                <label for="books-sort-select" class="lt-sort-label">Sortierung:</label>
                <select id="books-sort-select" class="lt-sort-select">
                  <option value="added">Zuletzt hinzugefügt</option>
                  <option value="title">Titel (A-Z)</option>
                  <option value="author">Autor (A-Z)</option>
                  <option value="published_date">Erscheinungsdatum</option>
                </select>
              </div>
            </div>

            <div id="series-filter-banner" class="lt-alert lt-alert--info lt-series-filter-banner" hidden>
              <span>📚 Filter: Bücher derselben Buchreihe</span>
              <button id="btn-clear-series-filter" class="lt-btn lt-btn--secondary lt-btn--sm">Filter aufheben</button>
            </div>

            <div class="lt-search-box" style="margin-bottom: 16px;">
              <input type="text" id="books-search-input" placeholder="Suche nach Titel, Autor, ISBN, Erscheinungsjahr …" />
            </div>

            <div id="books-count" class="lt-books-count"></div>

            <div id="books-list" class="lt-books-grid">
              <!-- Books cards rendered dynamically -->
            </div>
          </section>

          <!-- TAB 2: AUTHORS -->
          <section id="tab-authors" class="lt-tab-content" hidden>
            <div class="lt-card">
              <h2>Autoren &amp; Favoriten</h2>
              <p>Favorisierte Autoren werden für Benachrichtigungen bei Neuerscheinungen überwacht.</p>
              <div id="authors-list" class="lt-authors-list">
                <!-- Authors rendered dynamically -->
              </div>
            </div>
          </section>

          <!-- TAB 3: SCANNER & MANUAL LOOKUP -->
          <section id="tab-scanner" class="lt-tab-content" hidden>
            <div class="lt-card">
              <h2>ISBN-Barcode scannen</h2>
              <p>Richte die Kamera auf den Barcode eines Buchs. Alternativ steht unten die manuelle Suche zur Verfügung.</p>

              <div class="lt-scanner-controls">
                <button id="btn-start-scanner" class="lt-btn lt-btn--primary">Kamera starten</button>
                <button id="btn-stop-scanner" class="lt-btn lt-btn--secondary" disabled>Kamera stoppen</button>
              </div>

              <div id="scanner-error" class="lt-alert lt-alert--error" hidden></div>

              <div id="qr-reader" class="lt-scanner-viewport"></div>
            </div>

            <div class="lt-card" style="margin-top: 1rem;">
              <h2>Buch suchen</h2>
              <p>ISBN, Titel oder Autor direkt eingeben:</p>
              <div class="lt-search-box">
                <input type="text" id="manual-search-input" placeholder="ISBN, Titel oder Autor eingeben" />
                <button id="btn-manual-search" class="lt-btn lt-btn--primary">Suchen</button>
              </div>
              <div id="manual-search-results" class="lt-search-results" hidden style="margin-top: 12px;"></div>
            </div>
          </section>

          <!-- TAB 4: AUTHOR RELEASE RECOMMENDATIONS -->
          <section id="tab-releases" class="lt-tab-content" hidden>
            <div class="lt-card">
              <h2>Neu entdeckt</h2>
              <p>Neue Bücher favorisierter Autoren, die noch nicht in deiner Bibliothek sind. Bücher verschwinden automatisch aus dieser Liste, sobald du sie ganz normal erfasst hast.</p>
              <div id="releases-list" class="lt-releases-list">
                <!-- Recommendations rendered dynamically -->
              </div>
            </div>
          </section>
        </div>
      </main>

      <!-- BOOK DETAIL DIALOG -->
      <div id="book-detail-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content lt-book-detail">
          <div class="lt-dialog__header">
            <h3>Buch-Details</h3>
            <button id="btn-close-detail-dialog" class="lt-dialog__close">&times;</button>
          </div>
          <div class="lt-book-detail__body">
            <div id="detail-cover-container" class="lt-book-detail__cover-wrapper"></div>
            <div class="lt-book-detail__info">
              <h3 id="detail-title" class="lt-book-detail__title"></h3>
              <p id="detail-author" class="lt-book-detail__author"></p>
              <div class="lt-book-detail__meta">
                <span id="detail-status" class="lt-badge"></span>
                <span id="detail-published-date"></span>
              </div>
              <p id="detail-isbn" class="lt-book-detail__isbn"></p>
              <div id="detail-series-container"></div>
              <div class="lt-book-detail__rating">
                <span class="lt-book-detail__label">Bewertung:</span>
                <div id="detail-rating-stars"></div>
              </div>
            </div>
          </div>
          <div class="lt-book-detail__actions">
            <button id="btn-detail-mark-read" class="lt-btn lt-btn--secondary">✓ Gelesen</button>
            <button id="btn-detail-edit" class="lt-btn lt-btn--primary">Bearbeiten</button>
            <button id="btn-detail-delete" class="lt-btn lt-btn--danger">Löschen</button>
          </div>
        </div>
      </div>

      <!-- MODAL / DIALOG: Add & Edit Book
           Plain <div> + [hidden], not <dialog>/showModal(): <dialog> inside
           a shadow root has real, documented cross-browser bugs (Chromium
           #3601/#827397) where ::backdrop and top-layer promotion don't
           render — confirmed on Android WebView (HA Companion App), where
           the dialog rendered inline with no backdrop instead of as a
           centered modal. A manually positioned overlay works identically
           everywhere. -->
      <div id="book-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content">
          <div class="lt-dialog__header">
            <h3 id="dialog-title">Buch hinzufügen</h3>
            <button id="btn-close-dialog" class="lt-dialog__close">&times;</button>
          </div>
          <form id="book-form" class="lt-form">
            <input type="hidden" id="form-book-id" value="" />
            <input type="hidden" id="form-series-id" value="" />
            <input type="hidden" id="form-series-order" value="" />

            <div class="lt-form__group">
              <label for="form-isbn">ISBN *</label>
              <input type="text" id="form-isbn" placeholder="z. B. 9783453318113" />
            </div>

            <div class="lt-form__group">
              <label for="form-title">Titel *</label>
              <input type="text" id="form-title" placeholder="Buchtitel" />
            </div>

            <div class="lt-form__group">
              <label for="form-author">Autor *</label>
              <input type="text" id="form-author" placeholder="Autor Name" />
            </div>

            <div class="lt-form__group">
              <label for="form-published-date">Erscheinungsjahr / -datum</label>
              <input type="text" id="form-published-date" placeholder="z. B. 2021" />
            </div>

            <div class="lt-form__group">
              <label for="form-cover-url">Cover-URL</label>
              <input type="url" id="form-cover-url" placeholder="https://..." />
            </div>

            <div class="lt-form__group">
              <label for="form-status">Status *</label>
              <select id="form-status">
                <option value="ungelesen">ungelesen</option>
                <option value="gelesen">gelesen</option>
                <option value="wunschliste">wunschliste</option>
              </select>
            </div>

            <div class="lt-form__group">
              <label>Bewertung (1-5 Sterne)</label>
              <div id="form-rating-stars" class="lt-stars lt-stars--interactive" data-rating="0"></div>
              <input type="hidden" id="form-rating-val" value="" />
            </div>

            <div class="lt-form__actions">
              <button type="button" id="btn-cancel-dialog" class="lt-btn lt-btn--secondary">Abbrechen</button>
              <button type="submit" id="btn-save-book" class="lt-btn lt-btn--primary">Speichern</button>
            </div>
          </form>
        </div>
      </div>

      <!-- DUPLICATE CHECK DIALOG -->
      <div id="duplicate-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content">
          <div class="lt-dialog__header">
            <h3>Duplikat gefunden</h3>
            <button id="btn-close-duplicate-dialog" class="lt-dialog__close">&times;</button>
          </div>
          <p>Dieses Buch ist bereits in der Bibliothek vorhanden — trotzdem als zusätzliches Exemplar speichern?</p>
          <div id="duplicate-matches-list" class="lt-duplicate-list"></div>
          <div class="lt-form__actions">
            <button type="button" id="btn-duplicate-cancel" class="lt-btn lt-btn--secondary">Abbrechen</button>
            <button type="button" id="btn-duplicate-confirm" class="lt-btn lt-btn--primary">Trotzdem hinzufügen</button>
          </div>
        </div>
      </div>

      <!-- CONFIRM DIALOG -->
      <div id="confirm-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content">
          <div class="lt-dialog__header">
            <h3 id="confirm-dialog-title">Bestätigen</h3>
          </div>
          <p id="confirm-dialog-message"></p>
          <div class="lt-form__actions">
            <button type="button" id="btn-confirm-cancel" class="lt-btn lt-btn--secondary">Abbrechen</button>
            <button type="button" id="btn-confirm-ok" class="lt-btn lt-btn--danger">Löschen</button>
          </div>
        </div>
      </div>

      <!-- CAMERA FILE INPUT FOR COVER PHOTOS -->
      <input type="file" id="cover-file-input" accept="image/*" capture="environment" style="display: none;" />

      <!-- COVER SOURCE SELECTION DIALOG -->
      <div id="cover-source-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content lt-cover-source">
          <div class="lt-dialog__header">
            <h3>Cover-Foto Quelle</h3>
            <button id="btn-close-cover-source" class="lt-dialog__close">&times;</button>
          </div>
          <p>Wie möchtest du das Cover-Foto hinzufügen?</p>
          <div class="lt-cover-source__options">
            <button type="button" id="btn-cover-source-camera" class="lt-btn lt-btn--primary">📷 Kamera</button>
            <button type="button" id="btn-cover-source-gallery" class="lt-btn lt-btn--secondary">🖼️ Aus Galerie wählen</button>
          </div>
        </div>
      </div>

      <!-- LIVE COVER CAMERA DIALOG -->
      <div id="cover-camera-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content lt-cover-camera">
          <div class="lt-dialog__header">
            <h3>Foto aufnehmen</h3>
            <button id="btn-close-cover-camera" class="lt-dialog__close">&times;</button>
          </div>
          <div id="cover-camera-error" class="lt-alert lt-alert--error" hidden></div>
          <div class="lt-cover-camera__viewport">
            <video id="cover-camera-video" playsinline autoplay muted></video>
          </div>
          <div class="lt-form__actions">
            <button type="button" id="btn-cover-camera-cancel" class="lt-btn lt-btn--secondary">Abbrechen</button>
            <button type="button" id="btn-cover-camera-snap" class="lt-btn lt-btn--primary">Foto aufnehmen</button>
          </div>
        </div>
      </div>

      <!-- COVER PREVIEW DIALOG -->
      <div id="cover-preview-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content lt-cover-preview">
          <div class="lt-dialog__header">
            <h3>Cover-Vorschau</h3>
            <button id="btn-close-cover-preview" class="lt-dialog__close">&times;</button>
          </div>
          <div class="lt-cover-preview__body">
            <img id="cover-preview-img" class="lt-cover-preview__img" alt="Foto-Vorschau" />
          </div>
          <div class="lt-form__actions">
            <button type="button" id="btn-cover-retake" class="lt-btn lt-btn--secondary">Erneut aufnehmen</button>
            <button type="button" id="btn-cover-use" class="lt-btn lt-btn--primary">Verwenden</button>
          </div>
        </div>
      </div>

      <!-- SETTINGS DIALOG -->
      <div id="settings-dialog" class="lt-dialog-overlay" hidden>
        <div class="lt-dialog__content">
          <div class="lt-dialog__header">
            <h3>Einstellungen</h3>
            <button id="btn-close-settings" class="lt-dialog__close">&times;</button>
          </div>
          <form id="settings-form" class="lt-form">
            <div class="lt-form__group">
              <label for="settings-title">Panel-Titel</label>
              <input type="text" id="settings-title" placeholder="Library Tracker" maxlength="60" />
            </div>

            <div class="lt-form__group">
              <label for="settings-theme">Farbschema</label>
              <select id="settings-theme">
                <option value="system">Systemeinstellung folgen</option>
                <option value="light">Hell</option>
                <option value="dark">Dunkel</option>
              </select>
            </div>

            <div class="lt-form__group">
              <label for="settings-columns">Bücher pro Reihe</label>
              <select id="settings-columns">
                <option value="auto">Automatisch (je nach Fensterbreite)</option>
                <option value="1">1</option>
                <option value="2">2</option>
                <option value="3">3</option>
                <option value="4">4</option>
              </select>
            </div>

            <div class="lt-form__group" style="margin-top: 1.5rem; border-top: 1px solid var(--lt-divider); padding-top: 1rem;">
              <label>Cover-Nachladung</label>
              <button type="button" id="btn-backfill-covers" class="lt-btn lt-btn--secondary">Fehlende Cover nachladen</button>
            </div>

            <p class="lt-status-msg">Diese Einstellungen gelten nur für dieses Gerät/diesen Browser.</p>

            <div class="lt-form__actions">
              <button type="button" id="btn-settings-reset" class="lt-btn lt-btn--secondary">Zurücksetzen</button>
              <button type="submit" class="lt-btn lt-btn--primary">Speichern</button>
            </div>
          </form>
        </div>
      </div>

      <!-- TOAST NOTIFICATIONS -->
      <div id="toast-container" class="lt-toast-container"></div>
    `;

    this._applySettings(this._loadSettings());
    this._attachEventListeners();

    this._loadBooks();
    this._loadAuthors();
    this._loadVersion();
    this._loadAuthorReleases();
  }

  _loadSettings() {
    try {
      const raw = window.localStorage.getItem(this._SETTINGS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (err) {
      return {};
    }
  }

  _saveSettings(settings) {
    try {
      window.localStorage.setItem(this._SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch (err) {
      console.warn("[library_tracker] Could not persist settings:", err);
    }
  }

  _applySettings(settings) {
    const titleEl = this.$(".lt-header__title");
    if (titleEl) {
      titleEl.textContent = settings.title && settings.title.trim() ? settings.title.trim() : "Library Tracker";
    }

    // Scoped to :host only — this used to also mirror onto
    // document.documentElement when the panel ran inside its own iframe
    // document. Now that the panel is a web component in HA's real
    // top-level document, that would leak our private per-device theme
    // setting onto HA's actual <html> element. :host[data-theme=...] in
    // style.css already covers the shadow-scoped styling.
    if (settings.theme === "light" || settings.theme === "dark") {
      this.dataset.theme = settings.theme;
    } else {
      delete this.dataset.theme;
    }

    const booksGrid = this.$("#books-list");
    if (booksGrid) {
      const cols = parseInt(settings.columns, 10);
      if (cols >= 1 && cols <= 4) {
        booksGrid.style.setProperty("--lt-books-columns", `repeat(${cols}, 1fr)`);
      } else {
        booksGrid.style.removeProperty("--lt-books-columns");
      }
    }
  }

  _openCoverSourceDialog() {
    const dialog = this.$("#cover-source-dialog");
    if (dialog) {
      dialog.hidden = false;
    }
  }

  _closeCoverSourceDialog() {
    const dialog = this.$("#cover-source-dialog");
    if (dialog) {
      dialog.hidden = true;
    }
  }

  async _startCoverCamera() {
    this._stopCoverCamera();

    const dialog = this.$("#cover-camera-dialog");
    const errorEl = this.$("#cover-camera-error");
    const videoEl = this.$("#cover-camera-video");

    if (errorEl) {
      errorEl.hidden = true;
      errorEl.textContent = "";
    }

    if (dialog) {
      dialog.hidden = false;
    }

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("navigator.mediaDevices.getUserMedia wird in diesem Browser nicht unterstützt.");
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });

      this._coverStream = stream;
      if (videoEl) {
        videoEl.srcObject = stream;
        videoEl.play().catch(() => {});
      }
    } catch (err) {
      let msg = "Kamerazugriff fehlgeschlagen.";
      if (err && err.toString().includes("NotAllowedError")) {
        msg = "Kamerazugriff wurde im Browser verweigert. Bitte Berechtigung erteilen.";
      } else if (err && err.toString().includes("NotFoundError")) {
        msg = "Keine geeignete Kamera gefunden.";
      } else if (err) {
        msg += " (" + (err.message || err) + ")";
      }
      if (errorEl) {
        errorEl.textContent = msg;
        errorEl.hidden = false;
      }
    }
  }

  _stopCoverCamera() {
    if (this._coverStream) {
      try {
        this._coverStream.getTracks().forEach((track) => track.stop());
      } catch (err) {
        console.error("Error stopping cover camera stream tracks", err);
      }
      this._coverStream = null;
    }
    const videoEl = this.$("#cover-camera-video");
    if (videoEl) {
      videoEl.srcObject = null;
    }
    const dialog = this.$("#cover-camera-dialog");
    if (dialog) {
      dialog.hidden = true;
    }
  }

  _processCoverImageSource(imageSource, sourceKind = "file") {
    this._lastCoverSource = sourceKind;

    const processImg = (img) => {
      let width = img.width;
      let height = img.height;
      const maxDim = 800;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);

      const resizedDataUrl = canvas.toDataURL("image/jpeg", 0.8);
      this._pendingCoverBase64 = resizedDataUrl.split(",")[1];

      const previewImg = this.$("#cover-preview-img");
      if (previewImg) {
        previewImg.src = resizedDataUrl;
      }

      const previewDialog = this.$("#cover-preview-dialog");
      if (previewDialog) {
        previewDialog.hidden = false;
      }
    };

    if (imageSource instanceof HTMLCanvasElement || imageSource instanceof HTMLImageElement) {
      processImg(imageSource);
    } else if (typeof imageSource === "string") {
      const img = new Image();
      img.onload = () => processImg(img);
      img.src = imageSource;
    }
  }

  _showToast(message, isError = false) {
    const container = this.$("#toast-container");
    if (!container) return;
    const toast = document.createElement("div");
    toast.className = `lt-toast ${isError ? "lt-toast--error" : ""}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(10px)";
      toast.style.transition = "opacity 0.3s, transform 0.3s";
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  _createStarRatingComponent(rating, onRatingChange, interactive = true) {
    const container = document.createElement("div");
    container.className = `lt-stars ${interactive ? "lt-stars--interactive" : ""}`;
    let currentVal = rating || 0;

    for (let i = 1; i <= 5; i++) {
      const star = document.createElement("span");
      star.className = `lt-star ${i <= currentVal ? "lt-star--filled" : ""}`;
      star.innerHTML = "★";
      star.dataset.value = i;

      if (interactive) {
        star.addEventListener("click", () => {
          const newVal = currentVal === i ? null : i;
          currentVal = newVal || 0;
          this._updateStars(container, currentVal);
          if (onRatingChange) onRatingChange(newVal);
        });

        star.addEventListener("mouseenter", () => {
          this._updateStars(container, i);
        });

        container.addEventListener("mouseleave", () => {
          this._updateStars(container, currentVal);
        });
      }

      container.appendChild(star);
    }

    return container;
  }

  _updateStars(container, val) {
    const stars = container.querySelectorAll(".lt-star");
    stars.forEach((star, idx) => {
      if (idx < val) {
        star.classList.add("lt-star--filled");
      } else {
        star.classList.remove("lt-star--filled");
      }
    });
  }

  async _loadBooks() {
    if (!this._hass) return;
    try {
      const banner = this.$("#series-filter-banner");
      if (this._currentSeriesFilterId) {
        if (banner) banner.hidden = false;
        const msg = {
          type: "library_tracker/books/list_by_series",
          series_id: this._currentSeriesFilterId,
        };
        this._currentBooksRaw = await this._hass.callWS(msg);
      } else if (this._currentFilter === "duplikate") {
        if (banner) banner.hidden = true;
        const msg = { type: "library_tracker/books/list_duplicates" };
        this._currentBooksRaw = await this._hass.callWS(msg);
      } else {
        if (banner) banner.hidden = true;
        const msg = { type: "library_tracker/books/list" };
        if (this._currentFilter !== "all") {
          msg.status = this._currentFilter;
        }
        this._currentBooksRaw = await this._hass.callWS(msg);
      }
      this._applySearchFilterAndRender();
    } catch (err) {
      this._showToast("Fehler beim Laden der Bücher: " + (err.message || err), true);
    }
  }

  _groupDuplicates(books) {
    if (!books || books.length === 0) return [];

    const groups = [];

    books.forEach((book) => {
      const cleanIsbn = (book.isbn || "").trim();
      const cleanTitle = (book.title || "").trim().toLowerCase();
      const cleanAuthor = (book.author || "").trim().toLowerCase();

      const matchingGroupIndices = [];

      groups.forEach((group, idx) => {
        const matches = group.books.some((gb) => {
          const gbIsbn = (gb.isbn || "").trim();
          const gbTitle = (gb.title || "").trim().toLowerCase();
          const gbAuthor = (gb.author || "").trim().toLowerCase();

          if (cleanIsbn && gbIsbn && cleanIsbn === gbIsbn) {
            return true;
          }

          if (
            (!cleanIsbn || !gbIsbn) &&
            cleanTitle &&
            gbTitle &&
            cleanTitle === gbTitle &&
            cleanAuthor &&
            gbAuthor &&
            cleanAuthor === gbAuthor
          ) {
            return true;
          }

          return false;
        });

        if (matches) {
          matchingGroupIndices.push(idx);
        }
      });

      if (matchingGroupIndices.length === 0) {
        groups.push({
          title: book.title || "",
          author: book.author || "",
          isbn: cleanIsbn,
          books: [book],
        });
      } else if (matchingGroupIndices.length === 1) {
        groups[matchingGroupIndices[0]].books.push(book);
      } else {
        const targetGroup = groups[matchingGroupIndices[0]];
        targetGroup.books.push(book);

        for (let i = matchingGroupIndices.length - 1; i > 0; i--) {
          const gIdx = matchingGroupIndices[i];
          const mergedGroup = groups.splice(gIdx, 1)[0];
          targetGroup.books.push(...mergedGroup.books);
        }
      }
    });

    return groups;
  }

  _updateBooksCount(books) {
    const countEl = this.$("#books-count");
    if (!countEl) return;

    const bookCount = books ? books.length : 0;
    const bookText = `${bookCount} ${bookCount === 1 ? "Buch" : "Bücher"}`;

    if (this._currentFilter === "duplikate") {
      const groups = this._groupDuplicates(books);
      const groupCount = groups.length;
      const groupText = `${groupCount} ${groupCount === 1 ? "Gruppe" : "Gruppen"}`;
      countEl.textContent = `${bookText} in ${groupText}`;
    } else {
      countEl.textContent = bookText;
    }
  }

  _applySearchFilterAndRender() {
    const isSpecialView = this._currentFilter === "duplikate" || Boolean(this._currentSeriesFilterId);
    const sortContainer = this.$("#books-sort-container");
    if (sortContainer) {
      sortContainer.hidden = isSpecialView;
    }

    const query = this._currentSearchQuery.trim().toLowerCase();
    let filtered = !query
      ? [...this._currentBooksRaw]
      : this._currentBooksRaw.filter((book) => {
          const haystack = [
            book.title,
            book.author,
            book.isbn,
            book.published_date,
            book.status,
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          return haystack.includes(query);
        });

    if (!isSpecialView && this._currentSort !== "added") {
      filtered.sort((a, b) => {
        if (this._currentSort === "title") {
          return (a.title || "").localeCompare(b.title || "", "de", { sensitivity: "base" });
        }
        if (this._currentSort === "author") {
          return (a.author || "").localeCompare(b.author || "", "de", { sensitivity: "base" });
        }
        if (this._currentSort === "published_date") {
          const dateA = (a.published_date || "").trim();
          const dateB = (b.published_date || "").trim();
          if (!dateA && !dateB) return 0;
          if (!dateA) return 1;
          if (!dateB) return -1;
          return dateA.localeCompare(dateB, "de", { numeric: true, sensitivity: "base" });
        }
        return 0;
      });
    }

    this._currentBooks = filtered;
    this._updateBooksCount(filtered);
    this._renderBooks(filtered);
  }

  _createBookCard(book) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "lt-book-card";

    let coverHtml;
    if (book.cover_url) {
      coverHtml = `<img src="${this._escapeHtml(book.cover_url)}" class="lt-book-card__cover" alt="Cover" />`;
    } else {
      coverHtml = `<div class="lt-book-card__cover">📖</div>`;
    }

    card.innerHTML = `
      ${coverHtml}
      <div class="lt-book-card__content">
        <h4 class="lt-book-card__title" title="${this._escapeHtml(book.title)}">${this._escapeHtml(book.title)}</h4>
        <p class="lt-book-card__author">${this._escapeHtml(book.author)}</p>
      </div>
    `;

    card.addEventListener("click", () => {
      this._openBookDetailDialog(book);
    });

    return card;
  }

  _renderBooks(books) {
    const container = this.$("#books-list");
    if (!container) return;
    container.innerHTML = "";

    if (!books || books.length === 0) {
      container.classList.add("lt-books-grid");
      container.innerHTML = `<div class="lt-card" style="grid-column: 1 / -1; text-align: center; color: var(--lt-text-secondary);">Keine Bücher in dieser Ansicht vorhanden.</div>`;
      return;
    }

    if (this._currentFilter === "duplikate") {
      container.classList.remove("lt-books-grid");
      const groups = this._groupDuplicates(books);

      groups.forEach((group) => {
        const groupEl = document.createElement("div");
        groupEl.className = "lt-duplicate-group";

        const groupTitle = group.books[0]?.title || "";
        const groupAuthor = group.books[0]?.author || "";
        const count = group.books.length;
        const countText = `${count} ${count === 1 ? "Exemplar" : "Exemplare"}`;

        groupEl.innerHTML = `
          <div class="lt-duplicate-group__header">
            <h3 class="lt-duplicate-group__title">${this._escapeHtml(groupTitle)} — ${this._escapeHtml(groupAuthor)} (${countText})</h3>
          </div>
          <div class="lt-books-grid"></div>
        `;

        const gridEl = groupEl.querySelector(".lt-books-grid");
        group.books.forEach((book) => {
          gridEl.appendChild(this._createBookCard(book));
        });

        container.appendChild(groupEl);
      });
    } else {
      container.classList.add("lt-books-grid");
      books.forEach((book) => {
        container.appendChild(this._createBookCard(book));
      });
    }
  }

  async _loadAuthors() {
    if (!this._hass) return;
    try {
      const authors = await this._hass.callWS({ type: "library_tracker/authors/list" });
      this._currentAuthors = authors;
      this._renderAuthors(authors);
    } catch (err) {
      this._showToast("Fehler beim Laden der Autoren: " + (err.message || err), true);
    }
  }

  async _loadAuthorReleases() {
    if (!this._hass) return;
    try {
      const recommendations = await this._hass.callWS({
        type: "library_tracker/author_releases/list",
      });
      this._renderAuthorReleases(recommendations);
    } catch (err) {
      this._showToast(
        "Fehler beim Laden der Neuerscheinungen: " + (err.message || err),
        true
      );
    }
  }

  _renderAuthorReleases(recommendations) {
    const container = this.$("#releases-list");
    const badge = this.$("#releases-badge");
    if (badge) {
      if (recommendations && recommendations.length > 0) {
        badge.textContent = String(recommendations.length);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }
    if (!container) return;
    container.innerHTML = "";

    if (!recommendations || recommendations.length === 0) {
      container.innerHTML = `<p style="color: var(--lt-text-secondary);">Aktuell keine neuen Bücher favorisierter Autoren.</p>`;
      return;
    }

    recommendations.forEach((rec) => {
      const item = document.createElement("div");
      item.className = "lt-release-item";

      const dateInfo = rec.published_date
        ? ` <span class="lt-release-item__date">(${this._escapeHtml(rec.published_date)})</span>`
        : "";

      item.innerHTML = `
        <div class="lt-release-item__info">
          <div class="lt-release-item__title">${this._escapeHtml(rec.title)}${dateInfo}</div>
          <div class="lt-release-item__author">${this._escapeHtml(rec.author_name)}</div>
        </div>
        <button class="lt-btn lt-btn--secondary lt-btn--sm lt-release-item__ignore">Ignorieren</button>
      `;

      item.querySelector(".lt-release-item__ignore").addEventListener("click", async () => {
        try {
          await this._hass.callWS({
            type: "library_tracker/author_releases/ignore",
            notification_id: rec.id,
          });
          item.remove();
          const remaining = container.querySelectorAll(".lt-release-item").length;
          if (remaining === 0) {
            container.innerHTML = `<p style="color: var(--lt-text-secondary);">Aktuell keine neuen Bücher favorisierter Autoren.</p>`;
          }
          const badgeEl = this.$("#releases-badge");
          if (badgeEl) {
            if (remaining > 0) {
              badgeEl.textContent = String(remaining);
            } else {
              badgeEl.hidden = true;
            }
          }
        } catch (err) {
          this._showToast("Fehler beim Ignorieren: " + (err.message || err), true);
        }
      });

      container.appendChild(item);
    });
  }

  async _loadVersion() {
    if (!this._hass) return;
    const badge = this.$("#version-badge");
    if (!badge) return;
    try {
      const result = await this._hass.callWS({ type: "library_tracker/version" });
      badge.textContent = `v${result.version}`;
      badge.hidden = false;
    } catch (err) {
      console.warn("[library_tracker] Could not load version:", err);
    }
  }

  _renderAuthors(authors) {
    const container = this.$("#authors-list");
    if (!container) return;
    container.innerHTML = "";

    if (!authors || authors.length === 0) {
      container.innerHTML = `<p style="color: var(--lt-text-secondary);">Noch keine Autoren erfasst.</p>`;
      return;
    }

    authors.forEach((author) => {
      const item = document.createElement("div");
      item.className = "lt-author-item";

      const starsEl = this._createStarRatingComponent(author.rating, async (newRating) => {
        const prevRating = author.rating;
        author.rating = newRating;
        try {
          await this._hass.callWS({
            type: "library_tracker/authors/set_rating",
            author_id: author.id,
            rating: newRating,
          });
          this._showToast("Autoren-Bewertung aktualisiert.");
        } catch (err) {
          author.rating = prevRating;
          this._renderAuthors(this._currentAuthors);
          this._showToast("Fehler beim Aktualisieren der Autoren-Bewertung: " + (err.message || err), true);
        }
      });

      item.innerHTML = `
        <span class="lt-author-item__name lt-author-item__name--clickable" title="Bücher von ${this._escapeHtml(author.name)} anzeigen">${this._escapeHtml(author.name)}</span>
        <div class="lt-author-item__actions">
          <div class="lt-author-item__rating"></div>
          <button class="lt-fav-btn" title="Lieblingsautor umschalten">
            ${author.is_favorite ? "⭐" : "☆"}
          </button>
        </div>
      `;

      item.querySelector(".lt-author-item__rating").appendChild(starsEl);

      item.querySelector(".lt-author-item__name").addEventListener("click", () => {
        this._switchToTab("tab-books");

        this.$$(".lt-chip").forEach((chip) => {
          chip.classList.toggle("lt-chip--active", chip.dataset.filter === "all");
        });
        this._currentFilter = "all";

        const searchInput = this.$("#books-search-input");
        if (searchInput) {
          searchInput.value = author.name;
        }
        this._currentSearchQuery = author.name;

        this._loadBooks();
      });

      item.querySelector(".lt-fav-btn").addEventListener("click", async () => {
        const newFav = !author.is_favorite;
        try {
          await this._hass.callWS({
            type: "library_tracker/authors/set_favorite",
            author_id: author.id,
            is_favorite: newFav,
          });
          this._showToast(newFav ? `${author.name} als Lieblingsautor markiert.` : `${author.name} nicht mehr als Lieblingsautor markiert.`);
          this._loadAuthors();
        } catch (err) {
          this._showToast("Fehler beim Ändern des Favoritenstatus: " + (err.message || err), true);
        }
      });

      container.appendChild(item);
    });
  }

  _openBookDetailDialog(book) {
    const dialog = this.$("#book-detail-dialog");
    if (!dialog) return;

    this._currentDetailBook = book;

    const coverContainer = this.$("#detail-cover-container");
    if (coverContainer) {
      coverContainer.title = "Foto als Cover aufnehmen / ändern";
      coverContainer.setAttribute("aria-label", "Foto als Cover aufnehmen / ändern");
      coverContainer.setAttribute("role", "button");
      coverContainer.onclick = () => {
        this._openCoverSourceDialog();
      };
      if (book.cover_url) {
        coverContainer.innerHTML = `<img src="${this._escapeHtml(book.cover_url)}" class="lt-book-detail__cover-img" alt="Cover" />`;
      } else {
        coverContainer.innerHTML = `<div class="lt-book-detail__cover-placeholder">📖</div>`;
      }
    }

    const titleEl = this.$("#detail-title");
    if (titleEl) titleEl.textContent = book.title || "";

    const authorEl = this.$("#detail-author");
    if (authorEl) authorEl.textContent = book.author || "";

    const statusEl = this.$("#detail-status");
    if (statusEl) {
      statusEl.className = `lt-badge lt-badge--${this._escapeHtml(book.status || "")}`;
      statusEl.textContent = book.status || "";
    }

    const pubDateEl = this.$("#detail-published-date");
    if (pubDateEl) {
      pubDateEl.textContent = book.published_date ? ` • ${book.published_date}` : "";
    }

    const isbnEl = this.$("#detail-isbn");
    if (isbnEl) {
      isbnEl.textContent = book.isbn ? `ISBN: ${book.isbn}` : "";
    }

    const seriesContainer = this.$("#detail-series-container");
    if (seriesContainer) {
      seriesContainer.innerHTML = "";
      if (book.series_id) {
        const label = book.series_order
          ? `Teil ${this._escapeHtml(book.series_order)} der Reihe`
          : "Teil einer Reihe";
        const seriesBadge = document.createElement("span");
        seriesBadge.className = "lt-badge lt-badge--series btn-series-link";
        seriesBadge.title = "Alle Bücher dieser Reihe anzeigen";
        seriesBadge.textContent = `📚 ${label}`;
        seriesBadge.addEventListener("click", () => {
          this._currentSeriesFilterId = book.series_id;
          this._closeBookDetailDialog();
          this._loadBooks();
        });
        seriesContainer.appendChild(seriesBadge);
      } else {
        const btnAi = document.createElement("button");
        btnAi.id = "btn-ai-series-lookup";
        btnAi.className = "lt-btn lt-btn--secondary lt-btn--sm";
        btnAi.textContent = "✨ KI-Serienvorschlag";

        const aiResultContainer = document.createElement("div");
        aiResultContainer.id = "detail-ai-series-result";

        btnAi.addEventListener("click", async () => {
          btnAi.disabled = true;
          btnAi.textContent = "Analysiere Buchreihe mit KI…";
          aiResultContainer.className = "lt-ai-series-result";
          aiResultContainer.innerHTML = `<div class="lt-ai-series-loading">🤖 KI analysiert Serienzugehörigkeit…</div>`;

          try {
            const res = await this._hass.callWS({
              type: "library_tracker/books/ai_series_lookup",
              book_id: book.id,
            });

            btnAi.textContent = "✨ KI-Serienvorschlag";
            btnAi.disabled = false;

            let html = `<div class="lt-badge lt-badge--ai">✨ KI-Vorschlag, ungeprüft</div>`;

            if (!res || !res.is_series || !res.books || res.books.length === 0) {
              html += `<p class="lt-ai-series-info">Keine Serienzugehörigkeit von KI erkannt.</p>`;
            } else {
              if (res.series_name) {
                html += `<div class="lt-ai-series-title">Reihe: ${this._escapeHtml(res.series_name)}</div>`;
              }
              html += `<ul class="lt-ai-series-list">`;
              res.books.forEach((b) => {
                const bTitle = b.title || "Unbekannter Titel";
                const bOrder = b.order != null ? `${b.order}. ` : "";
                const inLib = this._currentBooksRaw.some((cb) => {
                  const t1 = (cb.title || "").toLowerCase().trim();
                  const t2 = bTitle.toLowerCase().trim();
                  return t1 === t2 || (t1.length > 3 && t2.length > 3 && (t1.includes(t2) || t2.includes(t1)));
                });

                const badgeHtml = inLib
                  ? `<span class="lt-ai-in-lib-tag">✓ bereits in der Bibliothek</span>`
                  : "";

                html += `<li><span class="lt-ai-book-item">${this._escapeHtml(bOrder)}${this._escapeHtml(bTitle)}</span> ${badgeHtml}</li>`;
              });
              html += `</ul>`;
            }

            aiResultContainer.innerHTML = html;
          } catch (err) {
            btnAi.textContent = "✨ KI-Serienvorschlag";
            btnAi.disabled = false;
            aiResultContainer.innerHTML = `<div class="lt-alert lt-alert--error" style="margin-top: 8px; font-size: 12px;">Kein KI-Anbieter konfiguriert oder KI-Anfrage fehlgeschlagen (${this._escapeHtml(err.message || err)}).</div>`;
          }
        });

        seriesContainer.appendChild(btnAi);
        seriesContainer.appendChild(aiResultContainer);
      }
    }

    const starsContainer = this.$("#detail-rating-stars");
    if (starsContainer) {
      starsContainer.innerHTML = "";
      const starsEl = this._createStarRatingComponent(book.rating, async (newRating) => {
        const prevRating = book.rating;
        book.rating = newRating;
        try {
          await this._hass.callWS({
            type: "library_tracker/books/update",
            book_id: book.id,
            rating: newRating,
          });
          this._showToast("Bewertung aktualisiert.");
        } catch (err) {
          book.rating = prevRating;
          this._openBookDetailDialog(book);
          this._showToast("Fehler beim Aktualisieren der Bewertung: " + (err.message || err), true);
        }
      });
      starsContainer.appendChild(starsEl);
    }

    const btnMarkRead = this.$("#btn-detail-mark-read");
    if (btnMarkRead) {
      btnMarkRead.hidden = book.status === "gelesen";
      btnMarkRead.onclick = async () => {
        try {
          await this._hass.callWS({
            type: "library_tracker/books/update",
            book_id: book.id,
            status: "gelesen",
          });
          // Keep the dialog open (re-render in place) instead of closing
          // it, so the rating stars right below - already interactive,
          // see #detail-rating-stars above - are immediately visible to
          // optionally rate the book now. Closing it (the "X" button is
          // still right there) skips rating entirely, nothing is forced.
          book.status = "gelesen";
          this._openBookDetailDialog(book);
          this._showToast(`"${book.title}" als gelesen markiert — jetzt bewerten?`);
          this._loadBooks();
        } catch (err) {
          this._showToast("Fehler beim Aktualisieren: " + (err.message || err), true);
        }
      };
    }

    const btnEdit = this.$("#btn-detail-edit");
    if (btnEdit) {
      btnEdit.onclick = () => {
        this._closeBookDetailDialog();
        this._openBookDialog(book);
      };
    }

    const btnDelete = this.$("#btn-detail-delete");
    if (btnDelete) {
      btnDelete.onclick = async () => {
        const confirmed = await this._showConfirmDialog(`Soll "${book.title}" wirklich gelöscht werden?`);
        if (confirmed) {
          try {
            await this._hass.callWS({
              type: "library_tracker/books/delete",
              book_id: book.id,
            });
            this._showToast("Buch gelöscht.");
            this._closeBookDetailDialog();
            this._loadBooks();
            this._loadAuthors();
          } catch (err) {
            this._showToast("Fehler beim Löschen: " + (err.message || err), true);
          }
        }
      };
    }

    dialog.hidden = false;
  }

  _closeBookDetailDialog() {
    const dialog = this.$("#book-detail-dialog");
    if (dialog) {
      dialog.hidden = true;
    }
  }

  _openBookDialog(book = null) {
    const dialog = this.$("#book-dialog");
    const form = this.$("#book-form");
    const titleEl = this.$("#dialog-title");

    form.reset();

    const starsContainer = this.$("#form-rating-stars");
    starsContainer.innerHTML = "";
    const ratingValInput = this.$("#form-rating-val");

    let initialRating = book && book.rating ? book.rating : 0;
    ratingValInput.value = initialRating ? String(initialRating) : "";

    const interactiveStars = this._createStarRatingComponent(initialRating, (val) => {
      ratingValInput.value = val ? String(val) : "";
    }, true);
    starsContainer.appendChild(interactiveStars);

    const isbnInput = this.$("#form-isbn");

    if (book) {
      titleEl.textContent = "Buch bearbeiten";
      this.$("#form-book-id").value = book.id;
      this.$("#form-series-id").value = book.series_id || "";
      this.$("#form-series-order").value = book.series_order != null ? book.series_order : "";
      isbnInput.value = book.isbn || "";
      isbnInput.readOnly = true;
      this.$("#form-title").value = book.title || "";
      this.$("#form-author").value = book.author || "";
      this.$("#form-published-date").value = book.published_date || "";
      this.$("#form-cover-url").value = book.cover_url || "";
      this.$("#form-status").value = book.status || "ungelesen";
    } else {
      titleEl.textContent = "Buch hinzufügen";
      this.$("#form-book-id").value = "";
      this.$("#form-series-id").value = "";
      this.$("#form-series-order").value = "";
      isbnInput.readOnly = false;
      this.$("#form-status").value = "ungelesen";
    }

    dialog.hidden = false;
  }

  _closeBookDialog() {
    const dialog = this.$("#book-dialog");
    dialog.hidden = true;
  }

  async _handleScannerTextSearch(query) {
    const resultsContainer = this.$("#manual-search-results");
    if (!resultsContainer) return;

    resultsContainer.innerHTML = '<div class="lt-search-results__empty">Suche nach Treffern …</div>';
    resultsContainer.hidden = false;

    try {
      const results = await this._hass.callWS({
        type: "library_tracker/books/search_text",
        query: query,
      });

      resultsContainer.innerHTML = "";
      if (!results || results.length === 0) {
        resultsContainer.hidden = true;
        this._showToast("Keine Treffer gefunden — Formular für manuelle Eingabe geöffnet.");
        this._openBookDialog();
        this.$("#form-title").value = query;
        return;
      }

      results.forEach((item) => {
        const itemEl = document.createElement("div");
        itemEl.className = "lt-search-result-item";

        let coverHtml = item.cover_url
          ? `<img src="${this._escapeHtml(item.cover_url)}" class="lt-search-result-item__cover" alt="Cover" />`
          : `<div class="lt-search-result-item__cover">📖</div>`;

        let dateHtml = item.published_date
          ? `<span class="lt-search-result-item__date"> (${this._escapeHtml(item.published_date)})</span>`
          : "";

        itemEl.innerHTML = `
          ${coverHtml}
          <div class="lt-search-result-item__info">
            <div class="lt-search-result-item__title">${this._escapeHtml(item.title)}${dateHtml}</div>
            <div class="lt-search-result-item__author">${this._escapeHtml(item.author)}</div>
            ${item.isbn ? `<div class="lt-search-result-item__isbn">ISBN: ${this._escapeHtml(item.isbn)}</div>` : ""}
          </div>
          <button type="button" class="lt-btn lt-btn--secondary lt-btn--sm btn-select-result">Auswählen</button>
        `;

        itemEl.querySelector(".btn-select-result").addEventListener("click", () => {
          this._openBookDialog();
          this.$("#form-title").value = item.title || "";
          this.$("#form-author").value = item.author || "";
          this.$("#form-isbn").value = item.isbn || "";
          this.$("#form-published-date").value = item.published_date || "";
          this.$("#form-cover-url").value = item.cover_url || "";
          this.$("#form-series-id").value = item.series_id || "";
          this.$("#form-series-order").value = item.series_order != null ? item.series_order : "";

          resultsContainer.hidden = true;
          resultsContainer.innerHTML = "";
          this._showToast("Metadaten übernommen.");
        });

        resultsContainer.appendChild(itemEl);
      });
    } catch (err) {
      resultsContainer.hidden = true;
      this._showToast("Fehler bei der Suche: " + (err.message || err), true);
      this._openBookDialog();
      this.$("#form-title").value = query;
    }
  }

  _showDuplicateDialog(duplicates) {
    return new Promise((resolve) => {
      const dialog = this.$("#duplicate-dialog");
      const matchesContainer = this.$("#duplicate-matches-list");
      if (matchesContainer) {
        matchesContainer.innerHTML = "";
        duplicates.forEach((book) => {
          const item = document.createElement("div");
          item.className = "lt-duplicate-item";

          let coverHtml = book.cover_url
            ? `<img src="${this._escapeHtml(book.cover_url)}" class="lt-duplicate-item__cover" alt="Cover" />`
            : `<div class="lt-duplicate-item__cover">📖</div>`;

          let statusHtml = book.status
            ? `<span class="lt-badge lt-badge--${this._escapeHtml(book.status)}">${this._escapeHtml(book.status)}</span>`
            : "";

          item.innerHTML = `
            ${coverHtml}
            <div class="lt-duplicate-item__info">
              <div class="lt-duplicate-item__title">${this._escapeHtml(book.title)}</div>
              <div class="lt-duplicate-item__author">${this._escapeHtml(book.author)}</div>
              <div class="lt-duplicate-item__meta">${statusHtml} ${book.isbn ? `• ISBN: ${this._escapeHtml(book.isbn)}` : ""}</div>
            </div>
          `;
          matchesContainer.appendChild(item);
        });
      }

      const btnConfirm = this.$("#btn-duplicate-confirm");
      const btnCancel = this.$("#btn-duplicate-cancel");
      const btnClose = this.$("#btn-close-duplicate-dialog");

      const cleanup = (result) => {
        btnConfirm.removeEventListener("click", onConfirm);
        btnCancel.removeEventListener("click", onCancel);
        if (btnClose) btnClose.removeEventListener("click", onCancel);
        dialog.hidden = true;
        resolve(result);
      };

      const onConfirm = () => cleanup(true);
      const onCancel = () => cleanup(false);

      btnConfirm.addEventListener("click", onConfirm);
      btnCancel.addEventListener("click", onCancel);
      if (btnClose) btnClose.addEventListener("click", onCancel);

      dialog.hidden = false;
    });
  }

  _showConfirmDialog(message) {
    return new Promise((resolve) => {
      const dialog = this.$("#confirm-dialog");
      this.$("#confirm-dialog-message").textContent = message;

      const btnOk = this.$("#btn-confirm-ok");
      const btnCancel = this.$("#btn-confirm-cancel");

      const cleanup = (result) => {
        btnOk.removeEventListener("click", onOk);
        btnCancel.removeEventListener("click", onCancel);
        dialog.hidden = true;
        resolve(result);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);

      btnOk.addEventListener("click", onOk);
      btnCancel.addEventListener("click", onCancel);
      dialog.hidden = false;
    });
  }

  async _handleIsbnLookup(isbn) {
    if (!isbn) {
      this._showToast("Bitte eine ISBN eingeben.", true);
      return;
    }
    this._showToast("Suche Buch-Metadaten …");
    try {
      const meta = await this._hass.callWS({
        type: "library_tracker/lookup_isbn",
        isbn: isbn,
      });

      this._openBookDialog();
      this.$("#form-isbn").value = meta.isbn || isbn;
      this.$("#form-title").value = meta.title || "";
      this.$("#form-author").value = meta.author || "";
      this.$("#form-published-date").value = meta.published_date || "";
      this.$("#form-cover-url").value = meta.cover_url || "";
      this.$("#form-series-id").value = meta.series_id || "";
      this.$("#form-series-order").value = meta.series_order != null ? meta.series_order : "";
      this._showToast("Buchmetadaten gefunden!");
    } catch (err) {
      this._showToast("Keine Buchmetadaten gefunden: " + (err.message || err), true);
      this._openBookDialog();
      this.$("#form-isbn").value = isbn;
    }
  }

  _loadHtml5QrcodeScript() {
    if (window.Html5Qrcode) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = `/library_tracker_panel/html5-qrcode.min.js${CACHE_BUST}`;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("Fehler beim Laden von html5-qrcode.min.js"));
      document.head.appendChild(script);
    });
  }

  async _startScanner() {
    const errorEl = this.$("#scanner-error");
    errorEl.hidden = true;
    errorEl.textContent = "";

    try {
      await this._loadHtml5QrcodeScript();
    } catch (err) {
      errorEl.textContent = "Scanner-Bibliothek nicht geladen.";
      errorEl.hidden = false;
      return;
    }

    if (!this._html5QrCode) {
      this._withPatchedGetElementById(() => {
        this._html5QrCode = new window.Html5Qrcode("qr-reader");
      });
    }

    const config = { fps: 10, qrbox: { width: 250, height: 150 } };

    this._withPatchedGetElementById(() =>
      this._html5QrCode
        .start(
          { facingMode: "environment" },
          config,
          (decodedText) => {
            this._showToast(`Barcode erkannt: ${decodedText}`);
            this._handleIsbnLookup(decodedText.trim());
            setTimeout(() => this._stopScanner(), 0);
          },
          () => {}
        )
        .then(() => {
          this.$("#btn-start-scanner").disabled = true;
          this.$("#btn-stop-scanner").disabled = false;
        })
        .catch((err) => {
          let msg = "Kamerazugriff fehlgeschlagen.";
          if (err && err.toString().includes("NotAllowedError")) {
            msg = "Kamerazugriff wurde im Browser verweigert. Bitte Berechtigung erteilen.";
          } else if (err && err.toString().includes("NotFoundError")) {
            msg = "Keine geeignete Kamera gefunden.";
          } else if (err) {
            msg += " (" + err + ")";
          }
          errorEl.textContent = msg;
          errorEl.hidden = false;
        })
    );
  }

  _stopScanner() {
    if (this._html5QrCode && this._html5QrCode.isScanning) {
      try {
        this._html5QrCode
          .stop()
          .then(() => {
            if (this.$("#btn-start-scanner")) {
              this.$("#btn-start-scanner").disabled = false;
            }
            if (this.$("#btn-stop-scanner")) {
              this.$("#btn-stop-scanner").disabled = true;
            }
          })
          .catch((err) => console.error("Error stopping scanner", err));
      } catch (err) {
        console.error("Error stopping scanner (sync)", err);
      }
    }
  }

  _escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  _switchToTab(tabId) {
    this.$$(".lt-nav__btn").forEach((b) => {
      b.classList.toggle("lt-nav__btn--active", b.dataset.tab === tabId);
    });
    this.$$(".lt-tab-content").forEach((tab) => {
      tab.hidden = tab.id !== tabId;
    });
    if (tabId !== "tab-scanner") {
      this._stopScanner();
    }
    if (tabId === "tab-releases") {
      this._loadAuthorReleases();
    }
  }

  _attachEventListeners() {
    // Settings Dialog
    const settingsDialog = this.$("#settings-dialog");
    const btnOpenSettings = this.$("#btn-open-settings");
    if (btnOpenSettings) {
      btnOpenSettings.addEventListener("click", () => {
        const settings = this._loadSettings();
        this.$("#settings-title").value = settings.title || "";
        this.$("#settings-theme").value = settings.theme || "system";
        this.$("#settings-columns").value = settings.columns || "auto";
        settingsDialog.hidden = false;
      });
    }

    const btnCloseSettings = this.$("#btn-close-settings");
    if (btnCloseSettings) {
      btnCloseSettings.addEventListener("click", () => { settingsDialog.hidden = true; });
    }

    const settingsForm = this.$("#settings-form");
    if (settingsForm) {
      settingsForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const settings = {
          title: this.$("#settings-title").value.trim(),
          theme: this.$("#settings-theme").value,
          columns: this.$("#settings-columns").value,
        };
        this._saveSettings(settings);
        this._applySettings(settings);
        settingsDialog.hidden = true;
        this._showToast("Einstellungen gespeichert.");
      });
    }

    const btnSettingsReset = this.$("#btn-settings-reset");
    if (btnSettingsReset) {
      btnSettingsReset.addEventListener("click", () => {
        this._saveSettings({});
        this._applySettings({});
        this.$("#settings-title").value = "";
        this.$("#settings-theme").value = "system";
        this.$("#settings-columns").value = "auto";
        this._showToast("Einstellungen zurückgesetzt.");
      });
    }

    const btnBackfillCovers = this.$("#btn-backfill-covers");
    if (btnBackfillCovers) {
      btnBackfillCovers.addEventListener("click", async () => {
        const originalText = "Fehlende Cover nachladen";
        btnBackfillCovers.disabled = true;
        btnBackfillCovers.textContent = "Suche läuft …";
        this._showToast("Suche läuft …");

        let unsub = null;
        try {
          unsub = await this._hass.connection.subscribeMessage(
            (event) => {
              if (!event) return;
              if (event.error) {
                this._showToast("Fehler bei der Cover-Suche: " + event.error, true);
                btnBackfillCovers.textContent = originalText;
                btnBackfillCovers.disabled = false;
                if (unsub) {
                  unsub();
                  unsub = null;
                }
                return;
              }
              if (event.done) {
                const totalFound = event.updated || 0;
                const totalChecked = event.checked || 0;
                this._showToast(`Für ${totalFound} von ${totalChecked} Büchern ein Cover gefunden.`);
                this._loadBooks();
                btnBackfillCovers.textContent = originalText;
                btnBackfillCovers.disabled = false;
                if (unsub) {
                  unsub();
                  unsub = null;
                }
              } else {
                const checkedCount = event.checked || 0;
                const totalCount = event.total || 0;
                btnBackfillCovers.textContent = `${checkedCount} von ${totalCount} geprüft …`;
              }
            },
            { type: "library_tracker/books/backfill_covers" }
          );
        } catch (err) {
          this._showToast("Fehler bei der Cover-Suche: " + (err.message || err), true);
          btnBackfillCovers.textContent = originalText;
          btnBackfillCovers.disabled = false;
          if (unsub) {
            unsub();
            unsub = null;
          }
        }
      });
    }

    // Navigation Tabs
    const navBtns = this.$$(".lt-nav__btn");
    navBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        this._switchToTab(btn.dataset.tab);
      });
    });

    // Sort Select
    const sortSelect = this.$("#books-sort-select");
    if (sortSelect) {
      sortSelect.addEventListener("change", (e) => {
        this._currentSort = e.target.value;
        this._applySearchFilterAndRender();
      });
    }

    // Filter Chips
    const filterChips = this.$$(".lt-chip");
    filterChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        filterChips.forEach((c) => c.classList.remove("lt-chip--active"));
        chip.classList.add("lt-chip--active");
        this._currentFilter = chip.dataset.filter;
        this._currentSeriesFilterId = null;
        this._loadBooks();
      });
    });

    // Clear Series Filter Button
    const btnClearSeriesFilter = this.$("#btn-clear-series-filter");
    if (btnClearSeriesFilter) {
      btnClearSeriesFilter.addEventListener("click", () => {
        this._currentSeriesFilterId = null;
        this._loadBooks();
      });
    }

    // Free-text Search
    const searchInput = this.$("#books-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        this._currentSearchQuery = searchInput.value;
        this._applySearchFilterAndRender();
      });
    }

    // Detail Dialog Trigger & Actions
    const btnCloseDetail = this.$("#btn-close-detail-dialog");
    if (btnCloseDetail) {
      btnCloseDetail.addEventListener("click", () => this._closeBookDetailDialog());
    }

    // Dialog Actions
    this.$("#btn-close-dialog").addEventListener("click", () => this._closeBookDialog());
    this.$("#btn-cancel-dialog").addEventListener("click", () => this._closeBookDialog());

    // Form Submission (Add or Edit)
    this.$("#book-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const bookId = this.$("#form-book-id").value;
      const isbn = this.$("#form-isbn").value.trim();
      const title = this.$("#form-title").value.trim();
      const author = this.$("#form-author").value.trim();
      const publishedDate = this.$("#form-published-date").value.trim();
      const coverUrl = this.$("#form-cover-url").value.trim();
      const status = this.$("#form-status").value;
      const ratingStr = this.$("#form-rating-val").value;
      const rating = ratingStr ? parseInt(ratingStr, 10) : null;
      const seriesId = this.$("#form-series-id").value.trim() || null;
      const seriesOrderStr = this.$("#form-series-order").value.trim();
      const seriesOrder = seriesOrderStr ? parseInt(seriesOrderStr, 10) : null;

      if (!title || !author || (!bookId && !isbn)) {
        this._showToast("Titel, Autor und ISBN dürfen nicht leer sein.", true);
        return;
      }

      try {
        if (bookId) {
          const msg = {
            type: "library_tracker/books/update",
            book_id: parseInt(bookId, 10),
            title,
            author,
            published_date: publishedDate,
            cover_url: coverUrl,
            status,
            rating: rating,
          };
          await this._hass.callWS(msg);
          this._showToast("Buch aktualisiert.");
        } else {
          // Check for duplicates before adding
          const duplicates = await this._hass.callWS({
            type: "library_tracker/books/check_duplicates",
            isbn,
            title,
            author,
          });

          if (duplicates && duplicates.length > 0) {
            const proceed = await this._showDuplicateDialog(duplicates);
            if (!proceed) {
              return;
            }
          }

          const msg = {
            type: "library_tracker/books/add",
            isbn,
            title,
            author,
            published_date: publishedDate,
            cover_url: coverUrl,
            status,
            rating: rating,
            series_id: seriesId,
            series_order: seriesOrder,
          };
          await this._hass.callWS(msg);
          this._showToast("Buch hinzugefügt.");
        }
        this._closeBookDialog();
        this._loadBooks();
        this._loadAuthors();
      } catch (err) {
        this._showToast("Fehler beim Speichern: " + (err.message || err), true);
      }
    });

    // Cover Source Dialog Listeners
    const btnCloseCoverSource = this.$("#btn-close-cover-source");
    if (btnCloseCoverSource) {
      btnCloseCoverSource.addEventListener("click", () => this._closeCoverSourceDialog());
    }

    const btnCoverSourceCamera = this.$("#btn-cover-source-camera");
    if (btnCoverSourceCamera) {
      btnCoverSourceCamera.addEventListener("click", () => {
        this._closeCoverSourceDialog();
        this._startCoverCamera();
      });
    }

    const btnCoverSourceGallery = this.$("#btn-cover-source-gallery");
    if (btnCoverSourceGallery) {
      btnCoverSourceGallery.addEventListener("click", () => {
        this._closeCoverSourceDialog();
        const coverFileInput = this.$("#cover-file-input");
        if (coverFileInput) {
          coverFileInput.value = "";
          coverFileInput.click();
        }
      });
    }

    // Cover Camera Overlay Controls
    const btnCloseCoverCamera = this.$("#btn-close-cover-camera");
    if (btnCloseCoverCamera) {
      btnCloseCoverCamera.addEventListener("click", () => this._stopCoverCamera());
    }

    const btnCoverCameraCancel = this.$("#btn-cover-camera-cancel");
    if (btnCoverCameraCancel) {
      btnCoverCameraCancel.addEventListener("click", () => this._stopCoverCamera());
    }

    const btnCoverCameraSnap = this.$("#btn-cover-camera-snap");
    if (btnCoverCameraSnap) {
      btnCoverCameraSnap.addEventListener("click", () => {
        const videoEl = this.$("#cover-camera-video");
        if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) {
          this._showToast("Kamera noch nicht bereit.", true);
          return;
        }

        const canvas = document.createElement("canvas");
        canvas.width = videoEl.videoWidth;
        canvas.height = videoEl.videoHeight;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);

        this._stopCoverCamera();
        this._processCoverImageSource(canvas, "camera");
      });
    }

    // Cover Photo Upload via File Input
    const coverFileInput = this.$("#cover-file-input");
    if (coverFileInput) {
      coverFileInput.addEventListener("change", (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (event) => {
          this._processCoverImageSource(event.target.result, "file");
        };
        reader.readAsDataURL(file);
      });
    }

    const btnCloseCoverPreview = this.$("#btn-close-cover-preview");
    if (btnCloseCoverPreview) {
      btnCloseCoverPreview.addEventListener("click", () => {
        const previewDialog = this.$("#cover-preview-dialog");
        if (previewDialog) previewDialog.hidden = true;
        if (coverFileInput) coverFileInput.value = "";
      });
    }

    const btnCoverRetake = this.$("#btn-cover-retake");
    if (btnCoverRetake) {
      btnCoverRetake.addEventListener("click", () => {
        const previewDialog = this.$("#cover-preview-dialog");
        if (previewDialog) previewDialog.hidden = true;

        if (this._lastCoverSource === "camera") {
          this._startCoverCamera();
        } else {
          if (coverFileInput) {
            coverFileInput.value = "";
            coverFileInput.click();
          }
        }
      });
    }

    const btnCoverUse = this.$("#btn-cover-use");
    if (btnCoverUse) {
      btnCoverUse.addEventListener("click", async () => {
        if (!this._currentDetailBook || !this._pendingCoverBase64) return;

        btnCoverUse.disabled = true;
        btnCoverUse.textContent = "Speichere …";

        try {
          const updatedBook = await this._hass.callWS({
            type: "library_tracker/books/upload_cover",
            book_id: this._currentDetailBook.id,
            image_data: this._pendingCoverBase64,
          });

          this._currentDetailBook = updatedBook;
          const previewDialog = this.$("#cover-preview-dialog");
          if (previewDialog) previewDialog.hidden = true;
          if (coverFileInput) coverFileInput.value = "";

          const coverContainer = this.$("#detail-cover-container");
          if (coverContainer && updatedBook.cover_url) {
            coverContainer.innerHTML = `<img src="${this._escapeHtml(updatedBook.cover_url)}" class="lt-book-detail__cover-img" alt="Cover" />`;
          }

          this._showToast("Cover-Foto erfolgreich gespeichert.");
          this._loadBooks();
        } catch (err) {
          this._showToast("Fehler beim Speichern des Cover-Fotos: " + (err.message || err), true);
        } finally {
          btnCoverUse.disabled = false;
          btnCoverUse.textContent = "Verwenden";
        }
      });
    }

    // Scanner Controls
    this.$("#btn-start-scanner").addEventListener("click", () => this._startScanner());
    this.$("#btn-stop-scanner").addEventListener("click", () => this._stopScanner());

    // Merged ISBN / Free-Text Search
    const triggerSearch = () => {
      const searchInput = this.$("#manual-search-input");
      if (!searchInput) return;
      const rawVal = searchInput.value.trim();
      if (!rawVal) {
        this._showToast("Bitte ISBN, Titel oder Autor eingeben.", true);
        return;
      }

      // Hide previous results list if present
      const resultsContainer = this.$("#manual-search-results");
      if (resultsContainer) {
        resultsContainer.hidden = true;
        resultsContainer.innerHTML = "";
      }

      const cleaned = rawVal.replace(/[\s-]/g, "");
      const isIsbn = /^[0-9]{9}[0-9X]$/i.test(cleaned) || /^[0-9]{13}$/.test(cleaned);

      if (isIsbn) {
        this._handleIsbnLookup(cleaned);
      } else {
        this._handleScannerTextSearch(rawVal);
      }
    };

    const btnManualSearch = this.$("#btn-manual-search");
    if (btnManualSearch) {
      btnManualSearch.addEventListener("click", triggerSearch);
    }

    const manualSearchInput = this.$("#manual-search-input");
    if (manualSearchInput) {
      manualSearchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          triggerSearch();
        }
      });
    }
  }
}

// Nur definieren, wenn der Name noch nicht registriert ist — sonst wirft
// die Registry "name already used", wenn das Modul im selben Dokument
// erneut geladen wird (z. B. nach einem Update mit neuer Cache-Bust-URL,
// ohne die Seite neu zu laden). Bis zum Neuladen bleibt die alte Version aktiv.
if (!customElements.get("library-tracker-panel")) {
  customElements.define("library-tracker-panel", LibraryTrackerPanel);
}
