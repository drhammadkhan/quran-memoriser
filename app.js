/* Quran Memoriser
 * Text/translation: api.readquran.app (the API behind alislam.org's Quran app)
 * Recitation audio:  files.alislam.cloud/audio/tilawat/<reciter>/<ch>-<verse>-AR.mp3
 * Statuses are stored in localStorage.
 */
(() => {
  "use strict";

  const AUDIO_BASE = "https://files.alislam.cloud/audio/tilawat/";
  const RECITERS = {
    feroz: "Maulana Feroz Alam",
    ashiq: "Qari Muhammad Ashiq",
    aiman: "Aiman Almaliki",
    rashid: "Mishary Rashid AlAfasy",
    "idir-iken": "Idir Iken",
  };
  const STATUSES = [
    { id: "", label: "Not set" },
    { id: "done", label: "Memorised", dot: "var(--green)" },
    { id: "partial", label: "Partial", dot: "var(--pink)" },
    { id: "next", label: "Next", dot: "var(--orange)" },
    { id: "later", label: "Later", dot: "var(--blue)" },
  ];

  // ---------- state ----------
  let surahs = [];
  let chapterCache = {};
  let filter = "all";
  let last21Only = false;
  try {
    last21Only = localStorage.getItem("qm.last21.v1") === "1";
  } catch (e) {}

  function updateLast21Buttons() {
    const topBtn = document.getElementById("last21-btn");
    if (topBtn) {
      topBtn.classList.toggle("active", last21Only);
      if (last21Only) {
        topBtn.innerHTML = '<span class="long-label">Whole Quran</span><span class="short-label">All 114</span>';
        topBtn.title = "Revert to the whole Quran (114 chapters)";
      } else {
        topBtn.innerHTML = '<span class="long-label">Last 21 chapters</span><span class="short-label">Last 21</span>';
        topBtn.title = "Show only the last 21 chapters of the Holy Quran (Surahs 94–114)";
      }
    }
  }

  let visHooks = null;

  function toggleLast21() {
    last21Only = !last21Only;
    try {
      localStorage.setItem("qm.last21.v1", last21Only ? "1" : "0");
    } catch (e) {}
    updateLast21Buttons();
    if (location.hash.startsWith("#/visualise") && visHooks?.onScopeUpdated) {
      visHooks.onScopeUpdated();
    } else if (location.hash && location.hash !== "#/" && location.hash !== "#") {
      location.hash = "#/";
    } else {
      renderGrid();
    }
  }

  let player = {
    audio: null,
    chapter: null,      // chapter number during continuous play
    verseIndex: -1,     // index into verses of current chapter
    endIndex: -1,       // last verse index to play (part boundary or whole chapter)
    partIndex: null,    // part index when playing a specific part
    repeatLeft: 0,
    continuous: false,
    currentCh: null,
    currentV: null,
    objectUrl: null,
    gapTimer: null,
    errorStreak: 0,
  };

  // Chapter statuses, stored with timestamps for cross-device merging:
  // { "2": { "s": "partial", "t": <ms> } }. Empty string "s": "" is a tombstone
  // ("cleared to Not set at <ms>"). The plain-string format from before sync is
  // migrated on read (treated as t=0, i.e. oldest).
  const statusStore = {
    key: "qm.status.v1",
    readRaw() {
      let m = {};
      try { m = JSON.parse(localStorage.getItem(this.key)) || {}; } catch {}
      const out = {};
      for (const [ch, v] of Object.entries(m)) {
        if (typeof v === "string") { if (v) out[ch] = { s: v, t: 0 }; }
        else if (v && typeof v === "object" && typeof v.s === "string") out[ch] = { s: v.s, t: v.t || 0 };
      }
      return out;
    },
    writeRaw(m) { localStorage.setItem(this.key, JSON.stringify(m)); renderChips(); },
    read() {
      const out = {};
      for (const [ch, v] of Object.entries(this.readRaw())) if (v.s) out[ch] = v.s;
      return out;
    },
    get(ch) { return (this.readRaw()[ch] || {}).s || ""; },
    set(ch, val) {
      const m = this.readRaw();
      m[ch] = { s: val || "", t: Date.now() };
      this.writeRaw(m);
      return val || "";
    },
    cycle(ch) {
      const order = ["", "done", "partial", "next", "later"];
      const next = order[(order.indexOf(this.get(ch)) + 1) % order.length];
      return this.set(ch, next);
    },
  };

  // ---------- modal helper ----------
  function bindModalEscape(overlay) {
    const onKey = (e) => {
      if (e.key === "Escape") {
        overlay.remove();
        document.removeEventListener("keydown", onKey);
      }
    };
    document.addEventListener("keydown", onKey);
  }

  // ---------- export / import snapshot ----------
  // Snapshots carry timestamps, so importing always merges: the newer state
  // of each chapter status / verse tick wins. Un-ticks and status clears are tombstones.
  const snapshots = {
    build() {
      return {
        app: "quran-memoriser", v: 1, exportedAt: new Date().toISOString(),
        status: statusStore.readRaw(), verses: verseStore.readAllRaw(),
        salat: salatStore.readRaw(),
      };
    },
    mergeInto(localRaw, snapRaw) {
      const pickStatus = (a, b) => {
        const aOk = a && typeof a === "object" && typeof a.s === "string";
        const bOk = b && typeof b === "object" && typeof b.s === "string";
        if (!aOk && !bOk) return null;
        if (!aOk) return { s: b.s, t: b.t || 0 };
        if (!bOk) return { s: a.s, t: a.t || 0 };
        return (b.t || 0) >= (a.t || 0) ? { s: b.s, t: b.t || 0 } : { s: a.s, t: a.t || 0 };
      };
      const pickVerses = (a = {}, b = {}) => {
        const out = { ...a };
        for (const [k, bv] of Object.entries(b)) {
          if (typeof bv !== "number") continue;
          const av = out[k];
          if (av === undefined || Math.abs(bv) >= Math.abs(av)) out[k] = bv;
        }
        return out;
      };
      const status = {}, verses = {};
      const chs = new Set([...Object.keys(localRaw.status || {}), ...Object.keys(snapRaw.status || {})]);
      for (const ch of chs) {
        const m = pickStatus(localRaw.status?.[ch], snapRaw.status?.[ch]);
        if (m) status[ch] = m;
      }
      const vchs = new Set([...Object.keys(localRaw.verses || {}), ...Object.keys(snapRaw.verses || {})]);
      for (const ch of vchs) {
        const m = pickVerses(localRaw.verses?.[ch], snapRaw.verses?.[ch]);
        if (Object.keys(m).length) verses[ch] = m;
      }
      const salat = pickVerses(localRaw.salat || {}, snapRaw.salat || {});
      return { status, verses, salat };
    },
    apply(snap) {
      if (!snap || typeof snap !== "object") throw new Error("Invalid snapshot");
      const merged = this.mergeInto(
        { status: statusStore.readRaw(), verses: verseStore.readAllRaw(), salat: salatStore.readRaw() },
        { status: snap.status || {}, verses: snap.verses || {}, salat: snap.salat || {} }
      );
      statusStore.writeRaw(merged.status);
      verseStore.writeAllRaw(merged.verses);
      salatStore.writeRaw(merged.salat);
      // Reconcile chapter statuses with merged verse ticks
      const touched = new Set([
        ...Object.keys(merged.status || {}),
        ...Object.keys(merged.verses || {}),
      ]);
      for (const chStr of touched) {
        const ch = parseInt(chStr, 10);
        const meta = surahs.find((s) => s.ch === ch);
        if (!meta) continue;
        const done = verseStore.count(ch);
        const cur = statusStore.get(ch);
        if (done === meta.verses && cur !== "done") {
          statusStore.set(ch, "done");
        } else if (done > 0 && done < meta.verses && (cur === "" || cur === "done")) {
          statusStore.set(ch, "partial");
        }
      }
    },
  };

  function renderExportPanel() {
    const existing = document.getElementById("export-panel");
    if (existing) { existing.remove(); return; }
    const overlay = el("div", "modal-overlay");
    overlay.id = "export-panel";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    bindModalEscape(overlay);
    const card = el("div", "modal-card");
    const close = el("button", "modal-close", "✕");
    close.addEventListener("click", () => overlay.remove());
    card.append(el("h2", "modal-title", "Backup & transfer"), close);
    card.append(el("div", "modal-note",
      "Move your progress between devices: export a snapshot on one, import it on the other. " +
      "Importing merges — the newer state of each chapter and verse wins, and un-ticks carry over."));

    const row = el("div", "reciter-actions");
    row.style.margin = "12px 0";

    const shareBtn = el("button", "btn btn-play", "⇪ Share / save file");
    shareBtn.addEventListener("click", async () => {
      const data = JSON.stringify(snapshots.build(), null, 1);
      const file = new File([data], "quran-memoriser-backup.json", { type: "application/json" });
      if (navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: "Quran Memoriser backup" }); return; }
        catch (err) { if (err?.name === "AbortError") return; }
      }
      const blobUrl = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = blobUrl;
      a.download = "quran-memoriser-backup.json";
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      shareBtn.textContent = "Saved ✓";
      setTimeout(() => (shareBtn.textContent = "⇪ Share / save file"), 2000);
    });

    const copyBtn = el("button", "btn btn-ghost", "Copy to clipboard");
    copyBtn.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(JSON.stringify(snapshots.build())); copyBtn.textContent = "Copied ✓"; }
      catch { copyBtn.textContent = "Copy failed — use the box below"; }
      setTimeout(() => (copyBtn.textContent = "Copy to clipboard"), 2000);
    });
    row.append(shareBtn, copyBtn);
    card.append(row);

    card.append(el("div", "modal-note", "…or import a backup file / paste a snapshot here:"));
    const area = el("textarea");
    area.placeholder = '{"app":"quran-memoriser", …}';
    area.style.cssText = "width:100%;height:84px;margin:8px 0;padding:8px 10px;border:1px solid var(--border-strong);border-radius:6px;background:var(--surface);color:var(--ink);font-size:12px";

    const importRow = el("div", "reciter-actions");
    const importBtn = el("button", "btn btn-play", "Import snapshot");
    const runImport = (text, statusTarget) => {
      const orig = statusTarget.textContent;
      try {
        snapshots.apply(JSON.parse(text));
        route();
        renderChips();
        statusTarget.textContent = "Imported ✓";
      } catch {
        statusTarget.textContent = "Invalid snapshot";
      }
      setTimeout(() => (statusTarget.textContent = orig), 2000);
    };
    importBtn.addEventListener("click", () => runImport(area.value, importBtn));

    const fileInput = el("input");
    fileInput.type = "file";
    fileInput.accept = ".json,application/json";
    fileInput.style.display = "none";
    const fileBtn = el("button", "btn btn-ghost", "Choose backup file…");
    fileBtn.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        area.value = text;
        runImport(text, fileBtn);
      } catch {
        fileBtn.textContent = "Could not read file";
        setTimeout(() => (fileBtn.textContent = "Choose backup file…"), 2000);
      }
      fileInput.value = "";
    });
    importRow.append(importBtn, fileBtn, fileInput);
    card.append(area, importRow);

    overlay.append(card);
    document.body.append(overlay);
  }

  const prefs = {
    key: "qm.prefs.v1",
    read() {
      try { return JSON.parse(localStorage.getItem(this.key)) || {}; } catch { return {}; }
    },
    write(p) { localStorage.setItem(this.key, JSON.stringify(p)); },
    get(k, d) { return this.read()[k] ?? d; },
    set(k, v) { const p = this.read(); p[k] = v; this.write(p); },
  };

  // Per-verse memorisation ticks with timestamps: { "2": { "1": <ms> } }.
  // Negative timestamps are tombstones ("unticked at <ms>") so un-ticks
  // propagate across devices. Legacy boolean true migrates to t=0.
  const verseStore = {
    key: "qm.verses.v1",
    readAllRaw() {
      let all = {};
      try { all = JSON.parse(localStorage.getItem(this.key)) || {}; } catch {}
      for (const ch of Object.keys(all)) {
        const out = {};
        for (const [v, val] of Object.entries(all[ch])) {
          if (val === true) out[v] = 0;
          else if (typeof val === "number" && val !== 0) out[v] = val;
        }
        if (Object.keys(out).length) all[ch] = out; else delete all[ch];
      }
      return all;
    },
    writeAllRaw(m) { localStorage.setItem(this.key, JSON.stringify(m)); },
    read(ch) {
      const out = {};
      for (const [v, t] of Object.entries(this.readAllRaw()[ch] || {})) if (t >= 0) out[v] = true;
      return out;
    },
    get(ch, v) {
      const t = (this.readAllRaw()[ch] || {})[v];
      return t !== undefined && t >= 0;
    },
    set(ch, v, on) {
      const all = this.readAllRaw();
      const m = all[ch] || {};
      m[v] = on ? Date.now() : -Date.now();
      all[ch] = m;
      this.writeAllRaw(all);
    },
    count(ch) { return Object.values(this.readAllRaw()[ch] || {}).filter((t) => t >= 0).length; },
  };

  // Salat memorisation ticks with timestamps: { "takbir": <ms>, "thana": <ms> }
  const salatStore = {
    key: "qm.salat.v1",
    readRaw() {
      let all = {};
      try { all = JSON.parse(localStorage.getItem(this.key)) || {}; } catch {}
      const out = {};
      for (const [id, val] of Object.entries(all)) {
        if (val === true) out[id] = 0;
        else if (typeof val === "number" && val !== 0) out[id] = val;
      }
      return out;
    },
    writeRaw(m) { localStorage.setItem(this.key, JSON.stringify(m)); },
    get(id) {
      const t = this.readRaw()[id];
      return t !== undefined && t >= 0;
    },
    set(id, on) {
      const all = this.readRaw();
      all[id] = on ? Date.now() : -Date.now();
      this.writeRaw(all);
    },
    count() { return Object.values(this.readRaw()).filter((t) => t >= 0).length; },
  };

  // Split a surah into memorisation parts: ~150 Arabic words each (about half a
  // mushaf page — one memorisation sitting), always snapped to verse boundaries.
  // A single verse longer than the target simply becomes its own part.
  const PART_TARGET_WORDS = 150;
  const PART_MIN_SURAH_VERSES = 30;

  function computeParts(verses) {
    if (verses.length < PART_MIN_SURAH_VERSES) return [];
    const parts = [];
    let start = 0, words = 0;
    verses.forEach((v, i) => {
      words += v.ar.trim().split(/\s+/).length;
      if (words >= PART_TARGET_WORDS && i < verses.length - 1) {
        parts.push({ start, end: i, words });
        start = i + 1; words = 0;
      }
    });
    if (start < verses.length) {
      // merge a stub tail into the previous part
      if (parts.length && words < PART_TARGET_WORDS * 0.35) {
        parts[parts.length - 1].end = verses.length - 1;
        parts[parts.length - 1].words += words;
      } else {
        parts.push({ start, end: verses.length - 1, words });
      }
    }
    return parts.map((p, i) => ({ ...p, i, from: verses[p.start].n, to: verses[p.end].n }));
  }

  // ---------- offline audio (per-reciter downloads into CacheStorage) ----------
  const AUDIO_STATE_KEY = "qm.audio.v1";
  const cacheName = (reciter) => `qm-audio-${reciter}`;
  let downloadJobs = {}; // reciter -> { cancelled, checking, done, failed, bytes, previously, total, onUpdate }
  let playToken = 0;

  const audioState = {
    read() { try { return JSON.parse(localStorage.getItem(AUDIO_STATE_KEY)) || {}; } catch { return {}; } },
    write(m) { localStorage.setItem(AUDIO_STATE_KEY, JSON.stringify(m)); },
  };

  function allVerseUrls(reciter, onlyLast21 = false) {
    const urls = [];
    const list = onlyLast21 ? surahs.filter((s) => s.ch >= 94) : surahs;
    for (const s of list) {
      for (let v = 1; v <= s.verses; v++) urls.push(audioUrl(s.ch, v, reciter));
    }
    return urls;
  }

  // Serve from the local cache when the reciter has been downloaded, else the CDN.
  async function resolveAudioUrl(ch, v, reciter) {
    const url = audioUrl(ch, v, reciter);
    if (typeof caches !== "undefined") {
      try {
        const hit = await caches.match(url, { cacheName: cacheName(reciter) });
        if (hit) return { url: URL.createObjectURL(await hit.blob()), objectUrl: true };
      } catch {}
    }
    return { url, objectUrl: false };
  }

  async function startReciterDownload(reciter, rowUpdate, onlyLast21 = false) {
    if (downloadJobs[reciter]) {
      downloadJobs[reciter].onUpdate = rowUpdate;
      rowUpdate?.(downloadJobs[reciter], false);
      return;
    }
    if (!surahs.length) return;
    try { await navigator.storage?.persist?.(); } catch {}
    const urls = allVerseUrls(reciter, onlyLast21);
    const job = {
      cancelled: false,
      checking: true,
      onlyLast21,
      done: 0,
      failed: 0,
      bytes: 0,
      previously: 0,
      total: urls.length,
      onUpdate: rowUpdate,
    };
    downloadJobs[reciter] = job;
    job.onUpdate?.(job, false);
    let totalInCache = 0;
    try {
      const cache = await caches.open(cacheName(reciter));
      const existingReqs = await cache.keys();
      const existingSet = new Set(existingReqs.map((r) => r.url));
      const missing = [];
      for (const u of urls) {
        if (existingSet.has(u)) job.previously++;
        else missing.push(u);
      }
      job.checking = false;
      job.onUpdate?.(job, false);
      let idx = 0;
      const CONCURRENCY = 4;
      const workers = Array.from({ length: CONCURRENCY }, async () => {
        while (!job.cancelled && idx < missing.length) {
          const u = missing[idx++];
          try {
            const r = await fetch(u, { mode: "cors" });
            if (!r.ok) throw new Error("HTTP " + r.status);
            const blob = await r.blob();
            job.bytes += blob.size;
            await cache.put(u, new Response(blob, { headers: { "content-type": "audio/mpeg" } }));
            job.done++;
          } catch { job.failed++; }
          job.onUpdate?.(job, false);
        }
      });
      await Promise.all(workers);
      const finalKeys = await cache.keys();
      totalInCache = finalKeys.length;
    } finally {
      delete downloadJobs[reciter];
    }
    const fullTotal = allVerseUrls(reciter, false).length;
    const st = audioState.read();
    const cached = totalInCache || (job.previously + job.done);
    const priorBytes = st[reciter]?.bytes || 0;
    st[reciter] = {
      status: (!job.cancelled && job.failed === 0 && cached >= fullTotal) ? "done" : (cached > 0 ? "partial" : ""),
      cached,
      total: fullTotal,
      last21Done: !job.cancelled && job.failed === 0 && onlyLast21,
      bytes: priorBytes + job.bytes,
    };
    if (!st[reciter].status) delete st[reciter];
    audioState.write(st);
    job.onUpdate?.(null, true);
  }

  function cancelReciterDownload(reciter) {
    const job = downloadJobs[reciter];
    if (job) {
      job.cancelled = true;
      job.onUpdate?.(job, false);
    }
  }

  async function removeReciterAudio(reciter, rowUpdate, refreshQuota) {
    cancelReciterDownload(reciter);
    for (const k of Object.keys(chapterDownloadJobs)) {
      if (k.startsWith(reciter + ":")) chapterDownloadJobs[k].cancelled = true;
    }
    try { await caches.delete(cacheName(reciter)); } catch {}
    const st = audioState.read();
    delete st[reciter];
    audioState.write(st);
    if (rowUpdate) rowUpdate(null, true);
    if (refreshQuota) refreshQuota();
  }

  // ---------- per-chapter offline audio download & delete ----------
  let chapterDownloadJobs = {}; // `${reciter}:${ch}` -> { cancelled, done, previously, failed, total, onUpdate }

  function chapterVerseUrls(ch, reciter) {
    const meta = surahs.find((s) => s.ch === ch);
    if (!meta) return [];
    const urls = [];
    for (let v = 1; v <= meta.verses; v++) urls.push(audioUrl(ch, v, reciter));
    return urls;
  }

  async function syncReciterAudioSummary(reciter) {
    if (typeof caches === "undefined") return;
    try {
      const cache = await caches.open(cacheName(reciter));
      const keys = await cache.keys();
      const stAll = audioState.read();
      const fullTotal = allVerseUrls(reciter, false).length || 6348;
      if (keys.length === 0) {
        delete stAll[reciter];
      } else {
        const cur = stAll[reciter];
        stAll[reciter] = {
          status: keys.length >= fullTotal ? "done" : "partial",
          cached: keys.length,
          total: fullTotal,
          last21Done: cur?.last21Done || false,
          bytes: cur?.bytes || 0,
        };
      }
      audioState.write(stAll);
    } catch {}
  }

  async function startChapterDownload(ch, reciter, onUpdate) {
    if (typeof caches === "undefined") return;
    const key = `${reciter}:${ch}`;
    if (chapterDownloadJobs[key]) {
      chapterDownloadJobs[key].onUpdate = onUpdate;
      onUpdate?.(chapterDownloadJobs[key], false);
      return;
    }
    const urls = chapterVerseUrls(ch, reciter);
    if (!urls.length) return;
    try { await navigator.storage?.persist?.(); } catch {}
    const job = {
      cancelled: false,
      done: 0,
      previously: 0,
      failed: 0,
      total: urls.length,
      onUpdate,
    };
    chapterDownloadJobs[key] = job;
    job.onUpdate?.(job, false);
    try {
      const cache = await caches.open(cacheName(reciter));
      const existingReqs = await cache.keys();
      const existingSet = new Set(existingReqs.map((r) => r.url));
      const missing = [];
      for (const u of urls) {
        if (existingSet.has(u)) job.previously++;
        else missing.push(u);
      }
      job.onUpdate?.(job, false);
      let idx = 0;
      const workers = Array.from({ length: 4 }, async () => {
        while (!job.cancelled && idx < missing.length) {
          const u = missing[idx++];
          try {
            const r = await fetch(u, { mode: "cors" });
            if (!r.ok) throw new Error("HTTP " + r.status);
            const blob = await r.blob();
            await cache.put(u, new Response(blob, { headers: { "content-type": "audio/mpeg" } }));
            job.done++;
          } catch { job.failed++; }
          job.onUpdate?.(job, false);
        }
      });
      await Promise.all(workers);
    } finally {
      delete chapterDownloadJobs[key];
    }
    await syncReciterAudioSummary(reciter);
    job.onUpdate?.(null, true);
  }

  function cancelChapterDownload(ch, reciter) {
    const job = chapterDownloadJobs[`${reciter}:${ch}`];
    if (job) {
      job.cancelled = true;
      job.onUpdate?.(job, false);
    }
  }

  async function removeChapterAudio(ch, reciter, onUpdate) {
    cancelChapterDownload(ch, reciter);
    if (typeof caches !== "undefined") {
      try {
        const cache = await caches.open(cacheName(reciter));
        const urls = chapterVerseUrls(ch, reciter);
        await Promise.all(urls.map((u) => cache.delete(u)));
      } catch {}
    }
    await syncReciterAudioSummary(reciter);
    if (onUpdate) onUpdate(null, true);
  }

  const fmtMB = (bytes) => Math.max(1, Math.round(bytes / (1024 * 1024))) + " MB";
  const fmtPct = (n, d) => (d ? Math.round((n / d) * 100) : 0) + "%";

  function renderOfflinePanel() {
    const existing = document.getElementById("offline-panel");
    if (existing) { existing.remove(); return; }
    if (typeof caches === "undefined") {
      alert("Offline audio needs a secure context (HTTPS or localhost).");
      return;
    }
    const overlay = el("div", "modal-overlay");
    overlay.id = "offline-panel";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.addEventListener("click", (e) => { if (e.target === overlay) overlay.remove(); });
    bindModalEscape(overlay);
    const card = el("div", "modal-card");
    const close = el("button", "modal-close", "✕");
    close.addEventListener("click", () => overlay.remove());
    card.append(
      el("h2", "modal-title", "Offline audio"),
      el("div", "modal-note",
        "Save a reciter's verse-by-verse audio to your device so it plays without internet. " +
        "Choose 'Last 21' (~18 MB, 151 verses) for a fast download, or 'Full Quran' (~1.5 GB, 6,348 verses)."),
      close);

    const quotaEl = el("div", "storage-line", "Checking browser storage…");
    card.append(quotaEl);

    overlay.append(card);
    document.body.append(overlay);

    const updateQuota = () => {
      navigator.storage?.estimate?.().then((est) => {
        if (quotaEl.isConnected && est?.quota) {
          quotaEl.textContent = `Device storage: using ${(est.usage / 1073741824).toFixed(2)} GB of ~${(est.quota / 1073741824).toFixed(0)} GB available`;
        } else {
          quotaEl.remove();
        }
      }).catch(() => quotaEl.remove());
    };
    updateQuota();

    const reciterPaints = {};
    for (const [id, name] of Object.entries(RECITERS)) {
      const row = el("div", "reciter-row");
      const info = el("div", "reciter-info");
      const title = el("div", "reciter-name", esc(name));
      const status = el("div", "reciter-status");
      const bar = el("div", "progress-track");
      const fill = el("div", "progress-fill");
      bar.append(fill);
      info.append(title, status, bar);
      const actions = el("div", "reciter-actions");
      row.append(info, actions);
      card.append(row);

      let renderedMode = null;

      const paint = (job, finished) => {
        const st = audioState.read()[id];
        const isRunning = !!(job && !finished);
        const modeKey = isRunning
          ? (job.cancelled ? "cancelling" : "running")
          : st?.status === "done"
            ? "done"
            : st?.status === "partial"
              ? `partial-${st.last21Done ? "21" : "0"}-${st.cached || 0}`
              : "none";

        if (isRunning) {
          const doneAll = job.previously + job.done;
          const scopeLabel = job.onlyLast21 ? "Last 21 chapters" : "Full Quran";
          status.textContent = job.cancelled
            ? "Stopping download…"
            : job.checking
              ? `Checking cached verses (${scopeLabel})…`
              : `Downloading ${scopeLabel}… ${doneAll.toLocaleString()} / ${job.total.toLocaleString()} (${fmtPct(doneAll, job.total)})${job.failed ? " · " + job.failed + " failed" : ""}`;
          bar.style.display = "block";
          fill.style.width = fmtPct(doneAll, job.total);
        } else {
          bar.style.display = "none";
          fill.style.width = "0%";
          if (st?.status === "done") {
            status.textContent = `✓ All ${st.cached.toLocaleString()} verses saved offline${st.bytes ? " · ~" + fmtMB(st.bytes) : ""}`;
          } else if (st?.status === "partial") {
            status.textContent = `${st.last21Done ? "✓ Last 21 chapters saved · " : ""}${st.cached.toLocaleString()} of ${(st.total || 6348).toLocaleString()} verses cached${st.bytes ? " · ~" + fmtMB(st.bytes) : ""}`;
          } else {
            status.textContent = "Not downloaded";
          }
          if (finished) {
            updateQuota();
            renderChapterList();
          }
        }

        // Only rebuild action buttons when state changes so touch taps never get dropped
        if (renderedMode === modeKey) return;
        renderedMode = modeKey;
        actions.innerHTML = "";

        if (modeKey === "running" || modeKey === "cancelling") {
          const cancelBtn = el("button", "btn btn-stop", modeKey === "cancelling" ? "Stopping…" : "✕ Cancel");
          cancelBtn.disabled = modeKey === "cancelling";
          cancelBtn.addEventListener("click", () => cancelReciterDownload(id));
          actions.append(cancelBtn);
        } else if (modeKey === "done") {
          const rm = el("button", "btn btn-stop", "🗑 Delete");
          rm.title = "Delete downloaded audio for this reciter";
          rm.addEventListener("click", () => removeReciterAudio(id, paint, () => { updateQuota(); renderChapterList(); }));
          actions.append(rm);
        } else if (modeKey.startsWith("partial")) {
          if (!st?.last21Done) {
            const dl21 = el("button", "btn btn-play", "⤓ Last 21");
            dl21.addEventListener("click", () => startReciterDownload(id, paint, true));
            actions.append(dl21);
          }
          const dlAll = el("button", "btn btn-play", "⤓ Full Quran");
          dlAll.addEventListener("click", () => startReciterDownload(id, paint, false));
          const rm = el("button", "btn btn-stop", "🗑 Delete");
          rm.title = "Delete downloaded audio for this reciter";
          rm.addEventListener("click", () => removeReciterAudio(id, paint, () => { updateQuota(); renderChapterList(); }));
          actions.append(dlAll, rm);
        } else {
          const dl21 = el("button", "btn btn-play", "⤓ Last 21");
          dl21.title = "Download the last 21 chapters (151 verses, ~18 MB)";
          dl21.addEventListener("click", () => startReciterDownload(id, paint, true));
          const dlAll = el("button", "btn btn-ghost", "⤓ Full Quran");
          dlAll.title = "Download all 114 chapters (6,348 verses, ~1.5 GB)";
          dlAll.addEventListener("click", () => startReciterDownload(id, paint, false));
          actions.append(dl21, dlAll);
        }
      };

      reciterPaints[id] = paint;
      if (downloadJobs[id]) downloadJobs[id].onUpdate = paint;
      paint(downloadJobs[id], false);

      // Reconcile with actual CacheStorage in case a previous download was interrupted
      if (!downloadJobs[id]) {
        caches.open(cacheName(id)).then((c) => c.keys()).then((keys) => {
          if (!row.isConnected || downloadJobs[id]) return;
          const stAll = audioState.read();
          const cur = stAll[id];
          if (keys.length > 0 && (!cur || cur.cached !== keys.length)) {
            const fullTotal = allVerseUrls(id, false).length || 6348;
            stAll[id] = {
              status: keys.length >= fullTotal ? "done" : "partial",
              cached: keys.length,
              total: fullTotal,
              last21Done: cur?.last21Done || keys.length >= 151,
              bytes: cur?.bytes || 0,
            };
            audioState.write(stAll);
            renderedMode = null;
            paint(null, false);
          } else if (keys.length === 0 && cur) {
            delete stAll[id];
            audioState.write(stAll);
            renderedMode = null;
            paint(null, false);
          }
        }).catch(() => {});
      }
    }

    // ---------- Individual Chapter Download & Delete Section ----------
    const chSection = el("div", "ch-audio-section");
    const chHead = el("div", "ch-audio-header");
    chHead.append(el("h3", "ch-audio-title", "Individual chapters"));
    chSection.append(chHead);

    const chControls = el("div", "ch-audio-controls");
    const recSel = el("select");
    for (const [id, name] of Object.entries(RECITERS)) {
      const o = el("option", null, esc(name));
      o.value = id;
      recSel.append(o);
    }
    recSel.value = prefs.get("reciter", "feroz");

    let chScope = last21Only ? "last21" : "all"; // 'all' | 'last21' | 'saved'
    const scopeBtns = {};
    const mkChScopeBtn = (id, label) => {
      const b = el("button", "filter-btn" + (chScope === id ? " active" : ""), label);
      b.addEventListener("click", () => {
        chScope = id;
        Object.entries(scopeBtns).forEach(([k, btn]) => btn.classList.toggle("active", k === chScope));
        renderChapterList();
      });
      scopeBtns[id] = b;
      return b;
    };
    chControls.append(
      recSel,
      mkChScopeBtn("all", "All 114"),
      mkChScopeBtn("last21", "Last 21"),
      mkChScopeBtn("saved", "Saved only")
    );
    chSection.append(chControls);

    const chListEl = el("div", "ch-audio-list");
    chSection.append(chListEl);
    card.append(chSection);

    recSel.addEventListener("change", () => renderChapterList());

    async function renderChapterList() {
      if (!chListEl.isConnected) return;
      const reciter = recSel.value;
      chListEl.innerHTML = `<div class="reciter-status" style="padding:8px 4px">Checking chapters…</div>`;
      let existingSet = new Set();
      try {
        const cache = await caches.open(cacheName(reciter));
        const keys = await cache.keys();
        existingSet = new Set(keys.map((r) => r.url));
      } catch {}
      if (!chListEl.isConnected || recSel.value !== reciter) return;

      const countsByCh = {};
      for (const s of surahs) {
        let c = 0;
        for (let v = 1; v <= s.verses; v++) {
          if (existingSet.has(audioUrl(s.ch, v, reciter))) c++;
        }
        countsByCh[s.ch] = c;
      }

      const visibleChs = surahs.filter((s) => {
        if (chScope === "last21") return s.ch >= 94;
        if (chScope === "saved") return countsByCh[s.ch] > 0 || !!chapterDownloadJobs[`${reciter}:${s.ch}`];
        return true;
      });

      chListEl.innerHTML = "";
      if (!visibleChs.length) {
        chListEl.innerHTML = `<div class="reciter-status" style="padding:10px 4px">No chapters saved offline for ${esc(RECITERS[reciter])} yet.</div>`;
        return;
      }

      for (const s of visibleChs) {
        const chRow = el("div", "ch-audio-row");
        const chInfo = el("div", "ch-audio-info");
        const chName = el("div", "ch-audio-name", `${s.ch}. ${esc(s.name)} (${s.verses}v)`);
        const chStat = el("div", "ch-audio-status");
        chInfo.append(chName, chStat);
        const chActs = el("div", "reciter-actions");
        chRow.append(chInfo, chActs);
        chListEl.append(chRow);

        let curCached = countsByCh[s.ch] || 0;
        let rowMode = null;

        const paintChRow = (job, finished) => {
          if (!chRow.isConnected) return;
          const running = !!(job && !finished);
          if (finished) {
            // Re-count this chapter in cache
            caches.open(cacheName(reciter)).then((c) => c.keys()).then((keys) => {
              const uSet = new Set(keys.map((r) => r.url));
              let cnt = 0;
              for (let v = 1; v <= s.verses; v++) if (uSet.has(audioUrl(s.ch, v, reciter))) cnt++;
              curCached = cnt;
              countsByCh[s.ch] = cnt;
              rowMode = null;
              paintChRow(null, false);
              reciterPaints[reciter]?.(downloadJobs[reciter], false);
              updateQuota();
            }).catch(() => {});
            return;
          }

          const mKey = running
            ? (job.cancelled ? "cancelling" : "running")
            : curCached >= s.verses
              ? "done"
              : curCached > 0
                ? `partial-${curCached}`
                : "none";

          if (running) {
            const dAll = job.previously + job.done;
            chStat.className = "ch-audio-status";
            chStat.textContent = job.cancelled
              ? "Stopping…"
              : `Downloading… ${dAll}/${s.verses}`;
          } else if (curCached >= s.verses) {
            chStat.className = "ch-audio-status saved";
            chStat.textContent = `✓ Saved offline (${s.verses}/${s.verses} verses)`;
          } else if (curCached > 0) {
            chStat.className = "ch-audio-status";
            chStat.textContent = `Partially saved (${curCached}/${s.verses} verses)`;
          } else {
            chStat.className = "ch-audio-status";
            chStat.textContent = "Not downloaded";
          }

          if (rowMode === mKey) return;
          rowMode = mKey;
          chActs.innerHTML = "";

          if (mKey === "running" || mKey === "cancelling") {
            const cBtn = el("button", "btn btn-stop", mKey === "cancelling" ? "Stopping…" : "✕ Cancel");
            cBtn.disabled = mKey === "cancelling";
            cBtn.addEventListener("click", () => cancelChapterDownload(s.ch, reciter));
            chActs.append(cBtn);
          } else if (mKey === "done") {
            const delBtn = el("button", "btn btn-stop", "🗑 Delete");
            delBtn.addEventListener("click", () => removeChapterAudio(s.ch, reciter, paintChRow));
            chActs.append(delBtn);
          } else if (mKey.startsWith("partial")) {
            const resBtn = el("button", "btn btn-play", "⤓ Resume");
            resBtn.addEventListener("click", () => startChapterDownload(s.ch, reciter, paintChRow));
            const delBtn = el("button", "btn btn-stop", "🗑 Delete");
            delBtn.addEventListener("click", () => removeChapterAudio(s.ch, reciter, paintChRow));
            chActs.append(resBtn, delBtn);
          } else {
            const dlBtn = el("button", "btn btn-play", "⤓ Download");
            dlBtn.addEventListener("click", () => startChapterDownload(s.ch, reciter, paintChRow));
            chActs.append(dlBtn);
          }
        };

        const existingJob = chapterDownloadJobs[`${reciter}:${s.ch}`];
        if (existingJob) existingJob.onUpdate = paintChRow;
        paintChRow(existingJob, false);
      }
    }

    renderChapterList();
  }

  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // Allow only simple formatting tags from the translation API; drop everything else.
  const rich = (s) => {
    const tpl = document.createElement("template");
    tpl.innerHTML = String(s);
    const ALLOWED = new Set(["I", "B", "EM", "STRONG", "SUP", "SUB", "BR"]);
    const walk = (node) => {
      for (const c of [...node.childNodes]) {
        if (c.nodeType === 3) continue;
        if (c.nodeType === 1 && ALLOWED.has(c.tagName)) walk(c);
        else if (c.nodeType === 1) {
          const frag = document.createDocumentFragment();
          while (c.firstChild) frag.appendChild(c.firstChild);
          c.replaceWith(frag);
          walk(node);
        } else c.remove();
      }
    };
    walk(tpl.content);
    return tpl.innerHTML;
  };
  const pad3 = (n) => String(n).padStart(3, "0");
  const audioUrl = (ch, v, reciter) => `${AUDIO_BASE}${reciter}/${pad3(ch)}-${pad3(v)}-AR.mp3`;
  const statusInfo = (id) => STATUSES.find((s) => s.id === id) || STATUSES[0];

  // Refresh every on-screen status control for a chapter (grid card + chapter header)
  // after its status changed programmatically.
  function syncStatusButtons(ch) {
    const st = statusStore.get(ch);
    const info = statusInfo(st);
    const meta = surahs.find((s) => s.ch === ch);
    const ticked = verseStore.count(ch);
    document.querySelectorAll(`.card[data-ch="${ch}"] .status-btn, .chapter-head[data-ch="${ch}"] .status-btn`)
      .forEach((b) => {
        b.dataset.status = st;
        b.innerHTML = `<span class="dot"></span>${esc(info.label)}`;
      });
    document.querySelectorAll(`.card[data-ch="${ch}"]`).forEach((c) => {
      c.dataset.status = st;
      if (meta) {
        const metaEl = c.querySelector(".surah-meta");
        if (metaEl) metaEl.innerHTML = `${meta.verses} verses${ticked ? ` · <span class="meta-ticked">${ticked}✓</span>` : ""}`;
      }
    });
    renderChips();
  }

  // ---------- audio ----------
  function detachAudio() {
    document.querySelectorAll(".verse-play.loading").forEach((n) => n.classList.remove("loading"));
    if (player.objectUrl) {
      URL.revokeObjectURL(player.objectUrl);
      player.objectUrl = null;
    }
    if (player.audio) {
      player.audio.pause();
      player.audio = null;
    }
  }

  function syncPartPlayButtons() {
    document.querySelectorAll(".part-play[data-part-play]").forEach((b) => {
      const pIdx = +b.dataset.partPlay;
      const active = player.continuous && player.partIndex === pIdx;
      b.textContent = active ? "■ Stop part" : "▶ Play part";
      b.classList.toggle("btn-stop", active);
    });
  }

  function stopPlayback() {
    ++playToken;
    detachAudio();
    if (player.gapTimer) { clearTimeout(player.gapTimer); player.gapTimer = null; }
    player.continuous = false;
    player.chapter = null;
    player.verseIndex = -1;
    player.endIndex = -1;
    player.partIndex = null;
    player.currentCh = null;
    player.currentV = null;
    player.errorStreak = 0;
    document.querySelectorAll(".verse.playing").forEach((n) => n.classList.remove("playing"));
    const btn = document.getElementById("play-chapter-btn");
    if (btn) {
      btn.textContent = "▶ Play chapter";
      btn.classList.replace("btn-stop", "btn-play");
    }
    syncPartPlayButtons();
    if (visHooks?.onPlaybackUpdated) visHooks.onPlaybackUpdated(null, null);
  }

  function highlightVerse(ch, n) {
    document.querySelectorAll(".verse.playing").forEach((el2) => el2.classList.remove("playing"));
    const row = document.querySelector(`.verse[data-v="${n}"][data-ch="${ch}"]`);
    if (row) {
      row.classList.add("playing");
      row.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    if (visHooks?.onPlaybackUpdated) visHooks.onPlaybackUpdated(ch, n);
  }

  async function playVerse(ch, n, { continuous = false } = {}) {
    detachAudio();
    if (player.gapTimer) { clearTimeout(player.gapTimer); player.gapTimer = null; }
    const token = ++playToken;
    player.continuous = continuous;
    player.currentCh = ch;
    player.currentV = n;
    const playBtn = document.querySelector(`.verse[data-v="${n}"][data-ch="${ch}"] .verse-play`);
    if (playBtn) playBtn.classList.add("loading");
    const reciter = prefs.get("reciter", "feroz");
    const resolved = await resolveAudioUrl(ch, n, reciter);
    if (token !== playToken) {
      if (resolved.objectUrl) URL.revokeObjectURL(resolved.url);
      if (playBtn) playBtn.classList.remove("loading");
      return;
    }
    const audio = new Audio(resolved.url);
    player.audio = audio;
    player.objectUrl = resolved.objectUrl ? resolved.url : null;
    const clearLoading = () => { if (playBtn) playBtn.classList.remove("loading"); };
    audio.addEventListener("waiting", () => highlightVerse(ch, n));
    audio.addEventListener("playing", () => {
      clearLoading();
      player.errorStreak = 0;
      highlightVerse(ch, n);
    });
    // ignore events from an audio element we have already replaced
    const isCurrent = () => player.audio === audio;
    audio.addEventListener("ended", () => {
      if (!isCurrent()) return;
      clearLoading();
      if (player.continuous) advanceContinuous();
      else stopPlayback();
    });
    audio.addEventListener("error", () => {
      if (!isCurrent()) return;
      clearLoading();
      player.errorStreak = (player.errorStreak || 0) + 1;
      if (!player.continuous || !navigator.onLine || player.errorStreak >= 3) {
        stopPlayback();
      } else {
        advanceContinuous();
      }
    });
    audio.play().catch(() => {
      if (!isCurrent()) return;
      clearLoading();
      stopPlayback();
    });
    highlightVerse(ch, n);
  }

  function startContinuous(ch, fromIndex = 0, endIndex = null, partIndex = null) {
    const data = chapterCache[ch];
    if (!data || !data.verses.length) return;
    player.chapter = ch;
    player.verseIndex = fromIndex;
    player.endIndex = endIndex === null ? data.verses.length - 1 : endIndex;
    player.partIndex = partIndex;
    player.repeatLeft = repeats();
    player.errorStreak = 0;
    playVerse(ch, data.verses[fromIndex].n, { continuous: true });
    const btn = document.getElementById("play-chapter-btn");
    if (btn) {
      btn.textContent = "■ Stop";
      btn.classList.replace("btn-play", "btn-stop");
    }
    syncPartPlayButtons();
  }

  function repeats() {
    return parseInt(prefs.get("repeats", "1"), 10) || 1;
  }

  function advanceContinuous() {
    const data = chapterCache[player.chapter];
    if (!data) return stopPlayback();
    const step = () => {
      player.gapTimer = null;
      if (!player.continuous) return;
      if (player.repeatLeft > 1) {
        player.repeatLeft -= 1;
        const cur = data.verses[player.verseIndex];
        if (!cur) return stopPlayback();
        return playVerse(player.chapter, cur.n, { continuous: true });
      }
      player.verseIndex += 1;
      player.repeatLeft = repeats();
      const next = data.verses[player.verseIndex];
      if (!next || player.verseIndex > player.endIndex) return stopPlayback();
      playVerse(player.chapter, next.n, { continuous: true });
    };
    const gap = parseInt(prefs.get("repeatGap", "0"), 10) || 0;
    if (gap > 0) {
      // recite pause: silence after each verse play so you can recite the verse yourself
      player.gapTimer = setTimeout(step, gap * 1000);
      return;
    }
    step();
  }

  // ---------- practice mode (recall masking + letter hints) ----------
  // practice = { on, from, to } — scoped to a verse range (part or chapter)
  let practice = { on: false, from: null, to: null };

  // Extract the first word of an Arabic verse as a recall prompt.
  // Verse-end markers (﴿۱﴾ etc.) and waqf symbols are ignored.
  function firstWordHint(ar) {
    if (!ar) return "";
    const words = ar.split(/\s+/).filter((w) => !anyVersePunctuation(w));
    return words.length ? words[0] + " …" : "";
  }

  function anyVersePunctuation(w) {
    return Array.from(w).some((c) => {
      const code = c.codePointAt(0);
      return (code >= 0x0660 && code <= 0x0669) || "﴿﴾٪۬ۙۚؕۖۗۘۜ".includes(c);
    });
  }

  function buildMaskCover(row, v) {
    const cover = el("div", "ar-mask");
    const hintLevel = prefs.get("hintLevel", "hidden");
    if (hintLevel === "word" || hintLevel === "letters") {
      cover.append(el("span", "ar-mask-hint ar", esc(firstWordHint(v.ar))));
    } else {
      cover.append(el("span", "ar-mask-label", "recite from memory — tap to check"));
    }
    cover.addEventListener("click", () => unmaskVerse(row));
    return cover;
  }

  function maskVerse(row) {
    if (row.classList.contains("masked")) return;
    const v = { ar: row.dataset.ar };
    row.classList.add("masked");
    const ar = row.querySelector(".verse-ar");
    ar.style.position = "relative";
    ar.append(buildMaskCover(row, v));
  }

  function unmaskVerse(row) {
    row.classList.remove("masked");
    row.querySelector(".ar-mask")?.remove();
  }

  const LAYER_CLASSES = ["show-ar", "show-translit", "show-en", "show-words"];
  function syncLayerClasses() {
    const activeCount = LAYER_CLASSES.filter((c) => document.body.classList.contains(c)).length;
    document.body.classList.toggle("single-layer", activeCount === 1);
  }

  function applyPracticeToDom() {
    if (practice.on && !document.body.classList.contains("show-ar")) {
      document.body.classList.add("show-ar");
      document.getElementById("ar-btn")?.classList.add("on");
      syncLayerClasses();
    }
    document.body.classList.toggle("practice", practice.on);
    document.querySelectorAll(".verse").forEach((row) => {
      const n = +row.dataset.v;
      const inRange = practice.on && n >= practice.from && n <= practice.to;
      if (inRange) maskVerse(row);
      else unmaskVerse(row);
    });
    const btn = document.getElementById("practice-btn");
    if (btn) {
      btn.textContent = practice.on ? "✕ Exit practice" : "◔ Practice";
      btn.classList.toggle("btn-ghost", !practice.on);
    }
    const tools = document.getElementById("practice-tools");
    if (tools) tools.classList.toggle("hidden", !practice.on);
  }

  function remaskAll() {
    // Re-mask the whole practice range — including verses the user has
    // revealed, which no longer carry the .masked class.
    document.querySelectorAll(".verse").forEach((row) => {
      const n = +row.dataset.v;
      if (practice.on && n >= practice.from && n <= practice.to) {
        unmaskVerse(row);
        maskVerse(row);
      }
    });
  }

  // ---------- offline data (persistent on-device copy of every data file) ----------
  // Shared with sw.js. The service worker serves data cache-first from here;
  // offlineSync() fills it on first launch (resumable, file by file) and
  // re-downloads only files whose hash changed in data/manifest.json.
  const DATA_CACHE = "qm-data-v1";
  const HASH_HEADER = "x-qm-hash";

  async function fetchJSON(path) {
    try {
      const r = await fetch(path);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (err) {
      // no service worker in control (or it failed): read the device copy directly
      if ("caches" in window) {
        const hit = await caches.match(path, { cacheName: DATA_CACHE }).catch(() => null);
        if (hit) return hit.json();
      }
      throw err;
    }
  }

  const offlineStatus = {
    pill: null,
    hideTimer: null,
    show(text, done = false) {
      if (!this.pill) {
        this.pill = el("div", "offline-status");
        this.pill.setAttribute("role", "status");
        document.body.append(this.pill);
      }
      clearTimeout(this.hideTimer);
      this.pill.textContent = text;
      this.pill.classList.toggle("done", done);
      this.pill.classList.add("visible");
      if (done) this.hideTimer = setTimeout(() => this.pill.classList.remove("visible"), 3000);
    },
    hide() { this.pill?.classList.remove("visible"); },
    footer(text) {
      const f = document.getElementById("offline-ready");
      if (f) f.textContent = text;
    },
  };

  let syncRunning = false;
  async function offlineSync() {
    if (syncRunning || !("caches" in window)) return;
    syncRunning = true;
    try {
      let manifest;
      try {
        const r = await fetch(`data/manifest.json?v=${Date.now()}`, { cache: "no-store" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        manifest = await r.json();
      } catch {
        return; // offline: keep using what is already saved on the device
      }
      const files = Object.entries(manifest.files || {});
      const cache = await caches.open(DATA_CACHE);

      // which files are missing from the device, or out of date?
      const todo = [];
      for (const [path, hash] of files) {
        const hit = await cache.match(path);
        if (!hit || hit.headers.get(HASH_HEADER) !== hash) todo.push([path, hash, !!hit]);
      }
      if (!todo.length) {
        offlineStatus.footer("✓ All 114 chapters are saved on this device for offline use.");
        return;
      }

      try { await navigator.storage?.persist?.(); } catch {}
      const firstSave = todo.some(([, , had]) => !had) && todo.length > 20;
      const label = firstSave ? "Saving verses for offline use" : "Updating verses";
      let done = 0;
      let failed = 0;
      offlineStatus.show(`${label}… 0/${todo.length}`);

      const changed = [];
      const queue = todo.slice();
      const worker = async () => {
        while (queue.length) {
          const [path, hash, had] = queue.shift();
          try {
            const r = await fetch(`${path}?v=${hash}`, { cache: "no-store" });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const body = await r.blob();
            await cache.put(path, new Response(body, {
              headers: { "content-type": "application/json", [HASH_HEADER]: hash },
            }));
            if (had) changed.push(path);
          } catch {
            failed++;
          }
          done++;
          offlineStatus.show(`${label}… ${done}/${todo.length}`);
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));

      // forget in-memory copies of anything that changed, refresh what's on screen
      for (const path of changed) {
        const m = path.match(/^data\/(chapters|translit)\/(\d+)\.json$/);
        if (!m) continue;
        const ch = +m[2];
        if (m[1] === "chapters") delete chapterCache[ch];
        else {
          delete translitCache[ch];
          if (ch === currentChapter && document.body.classList.contains("show-translit")) {
            loadTranslit(ch).then((ok) => { if (ok) injectTranslitInDom(ch); });
          }
        }
      }

      if (failed) {
        offlineStatus.show(`Saved ${done - failed}/${todo.length} — will finish next time you're online`, true);
        offlineStatus.footer("Some chapters are not saved for offline use yet — they'll finish next time you're online.");
      } else {
        offlineStatus.show(firstSave ? "✓ All chapters saved for offline use" : "✓ Verses updated", true);
        offlineStatus.footer("✓ All 114 chapters are saved on this device for offline use.");
      }
    } finally {
      syncRunning = false;
    }
  }

  // ---------- transliteration (lazy-loaded per chapter) ----------
  const translitCache = {}; // ch -> {byVerse: {n: tl}, missing: bool}
  async function loadTranslit(ch) {
    if (translitCache[ch] && !translitCache[ch].missing) return true;
    if (translitCache[ch]?.missing && !navigator.onLine) return false;
    try {
      const d = await fetchJSON(`data/translit/${ch}.json`);
      const byVerse = {};
      for (const v of d.verses || []) byVerse[v.n] = v.tl;
      translitCache[ch] = { byVerse };
      return true;
    } catch {
      translitCache[ch] = { byVerse: {}, missing: true };
      return false;
    }
  }

  function injectTranslitInDom(ch) {
    const map = translitCache[ch]?.byVerse;
    if (!map) return;
    document.querySelectorAll(`.verse[data-ch="${ch}"]`).forEach((row) => {
      const tl = map[+row.dataset.v];
      if (!tl) return;
      const existing = row.querySelector(".verse-tl");
      if (existing) {
        existing.textContent = tl;
        return;
      }
      const tlEl = el("div", "verse-tl", esc(tl));
      const arEl = row.querySelector(".verse-ar");
      if (arEl) arEl.after(tlEl);
    });
  }

  // ---------- chapter ↔ verse rules ----------
  // The chapter status and its verse ticks are one state seen from two levels:
  //   Memorised ⟺ every verse ticked · Partial ⟺ some ticked (or a coarse
  //   manual claim) · Not set ⟺ nothing ticked and nothing claimed.
  // Each level moves the other: verse ticks roll the status up; resting the
  // button on Memorised / Not set rolls the ticks to match. Cycling through
  // a status never commits — only stopping on one does.
  let activeChapterRefresh = null;

  function rollupChapterStatus(ch) {
    const meta = surahs.find((s) => s.ch === ch);
    const total = meta ? meta.verses : 0;
    const done = verseStore.count(ch);
    const cur = statusStore.get(ch);
    if (done === total) {
      if (cur !== "done") statusStore.set(ch, "done");
    } else if (done > 0) {
      if (cur !== "partial") statusStore.set(ch, "partial");
    } else if (cur === "partial" || cur === "done") {
      statusStore.set(ch, "");
    }
    syncStatusButtons(ch);
  }

  function applyStatusSideEffects(ch) {
    const meta = surahs.find((s) => s.ch === ch);
    if (!meta) return;
    const st = statusStore.get(ch);
    if (st !== "done" && st !== "") return; // partial/next/later leave the verse ticks alone
    const wantOn = st === "done";
    const all = verseStore.readAllRaw();
    const m = all[ch] || {};
    const t = Date.now();
    let changed = false;
    for (let n = 1; n <= meta.verses; n++) {
      const on = m[n] !== undefined && m[n] >= 0;
      if (on !== wantOn) { m[n] = wantOn ? t : -t; changed = true; }
    }
    if (!changed) return;
    if (Object.keys(m).length) all[ch] = m; else delete all[ch];
    verseStore.writeAllRaw(all);
    syncStatusButtons(ch);
    if (currentChapter === ch && activeChapterRefresh) {
      activeChapterRefresh();
    }
  }

  const statusSideEffectTimers = new Map(); // per chapter, so rapid cycling on one never cancels another
  function scheduleStatusSideEffects(ch) {
    clearTimeout(statusSideEffectTimers.get(ch));
    statusSideEffectTimers.set(ch, setTimeout(() => {
      statusSideEffectTimers.delete(ch);
      applyStatusSideEffects(ch);
    }, 800));
  }

  // ---------- shared components ----------
  function statusButton(ch) {
    const cur = statusStore.get(ch);
    const info = statusInfo(cur);
    const btn = el("button", "status-btn");
    btn.dataset.status = cur;
    btn.innerHTML = `<span class="dot"></span>${esc(info.label)}`;
    btn.title = "Cycle: Not set → Memorised → Partial → Next → Later";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const next = statusStore.cycle(ch);
      btn.dataset.status = next;
      btn.innerHTML = `<span class="dot"></span>${esc(statusInfo(next).label)}`;
      const card = document.querySelector(`.card[data-ch="${ch}"]`);
      if (card) card.dataset.status = next;
      scheduleStatusSideEffects(ch);
    });
    return btn;
  }

  function renderChips() {
    const holder = document.getElementById("progress-chips");
    if (!holder) return;
    const map = statusStore.read();
    const counts = { done: 0, partial: 0, next: 0, later: 0 };
    let vDone = 0, vPartial = 0, vNext = 0, vLater = 0;
    for (const s of surahs) {
      const st = map[s.ch];
      const ticked = verseStore.count(s.ch);
      vDone += st === "done" ? s.verses : ticked;
      if (st && counts[st] !== undefined) {
        counts[st]++;
        if (st === "partial") vPartial += Math.max(0, s.verses - ticked) || s.verses;
        if (st === "next") vNext += s.verses;
        if (st === "later") vLater += s.verses;
      }
    }
    const totalV = surahs.reduce((a, s) => a + s.verses, 0);
    holder.innerHTML = `
      <span class="chip"><span class="dot" style="background:var(--green)"></span>Memorised ${counts.done}/114 · ${vDone.toLocaleString()} verses</span>
      <span class="chip"><span class="dot" style="background:var(--pink)"></span>Partial ${counts.partial} · ${vPartial.toLocaleString()} v</span>
      <span class="chip"><span class="dot" style="background:var(--orange)"></span>Next ${counts.next} · ${vNext.toLocaleString()} v</span>
      <span class="chip"><span class="dot" style="background:var(--blue)"></span>Later ${counts.later} · ${vLater.toLocaleString()} v</span>
      <span class="chip">${totalV.toLocaleString()} verses total</span>`;
  }

  // ---------- views ----------
  function renderGrid(restoreScrollY) {
    stopPlayback();
    activeChapterRefresh = null;
    const view = document.getElementById("view");
    view.innerHTML = "";
    updateLast21Buttons();

    const filterRow = el("div", "filter-row");
    const mkFilter = (id, label, dot) => {
      const b = el("button", "filter-btn" + (filter === id ? " active" : ""));
      b.innerHTML = (dot ? `<span class="dot" style="background:${dot}"></span>` : "") + esc(label);
      b.addEventListener("click", () => { filter = id; renderGrid(); });
      return b;
    };
    filterRow.append(
      el("span", "label", "Show:"),
      mkFilter("all", last21Only ? "All 21" : "All 114"),
      mkFilter("done", "Memorised", "var(--green)"),
      mkFilter("partial", "Partial", "var(--pink)"),
      mkFilter("next", "Next", "var(--orange)"),
      mkFilter("later", "Later", "var(--blue)"),
      mkFilter("unset", "Not set")
    );

    const scopeBtn = el("button", "filter-btn filter-scope-btn" + (last21Only ? " active" : ""));
    scopeBtn.innerHTML = last21Only
      ? '✕ <span class="long-label">Whole Quran</span><span class="short-label">All 114</span>'
      : '<span class="long-label">Last 21 chapters</span><span class="short-label">Last 21</span>';
    scopeBtn.title = last21Only
      ? "Revert to the whole Quran (114 chapters)"
      : "Show only the last 21 chapters of the Holy Quran (Surahs 94–114)";
    scopeBtn.addEventListener("click", toggleLast21);
    filterRow.append(scopeBtn);

    view.append(filterRow);

    if (last21Only) {
      const banner = el("div", "scope-banner");
      banner.innerHTML = `
        <span class="scope-banner-text">Showing the <b>last 21 chapters</b> (94. Al-Inshirah → 114. An-Nas)</span>
        <button type="button" class="scope-revert-btn">Revert to whole Quran (114 chapters) →</button>`;
      banner.querySelector(".scope-revert-btn").addEventListener("click", toggleLast21);
      view.append(banner);
    }

    const grid = el("div", "grid");
    const map = statusStore.read();
    const visible = surahs.filter((s) => {
      if (last21Only && s.ch < 94) return false;
      if (filter === "all") return true;
      if (filter === "unset") return !map[s.ch];
      return map[s.ch] === filter;
    });
    if (!visible.length) {
      const emptyMsg = last21Only
        ? "No chapters in this status among the last 21 chapters."
        : "No chapters in this view yet — use the coloured button on a chapter card to set its status.";
      view.append(el("div", "loading-note", emptyMsg));
      return;
    }
    for (const s of visible) {
      const ticked = verseStore.count(s.ch);
      const card = el("div", "card");
      card.dataset.ch = s.ch;
      card.dataset.status = map[s.ch] || "";
      card.setAttribute("role", "link");
      card.tabIndex = 0;
      card.innerHTML = `
        <div class="card-top">
          <span class="surah-num">${s.ch}</span>
          <span class="surah-ar">${esc(s.ar)}</span>
        </div>
        <div>
          <div class="surah-name">${esc(s.name)}</div>
          <div class="surah-meta">${s.verses} verses${ticked ? ` · <span class="meta-ticked">${ticked}✓</span>` : ""}</div>
        </div>`;
      card.append(statusButton(s.ch));
      const open = () => { location.hash = `#/ch/${s.ch}`; };
      card.addEventListener("click", open);
      card.addEventListener("keydown", (e) => { if (e.key === "Enter") open(); });
      grid.append(card);
    }
    view.append(grid);
    renderChips();
    // returning from a chapter restores where you were; fresh views start at the top
    window.scrollTo({ top: typeof restoreScrollY === "number" ? restoreScrollY : 0, behavior: "instant" });
  }

  // ---------- about page ----------
  function renderAbout() {
    stopPlayback();
    activeChapterRefresh = null;
    const view = document.getElementById("view");
    view.innerHTML = "";

    const crumb = el("a", "crumb", "← All chapters");
    crumb.href = "#/";
    view.append(crumb);

    const reciters = Object.values(RECITERS).join(", ");
    const wrap = el("div", "about");
    wrap.innerHTML = `
      <h1 class="about-title">Quran Memoriser</h1>
      <p class="about-lede">A quiet companion for memorising the Quran: all 114 chapters with
      Arabic text, the English translation of Maulawi Sher Ali, per-verse recitation, and
      word-by-word meanings. Everything runs in your browser — no accounts, no servers — and
      once the app has loaded it works entirely offline.</p>

      <section>
        <h2>Tracking</h2>
        <p>Every chapter carries a status button that cycles
        <b style="color:var(--green)">Memorised</b> →
        <b style="color:var(--pink)">Partial</b> →
        <b style="color:var(--orange)">Next</b> →
        <b style="color:var(--blue)">Later</b> → not set.
        Track at whatever granularity suits you: whole chapters, or verse by verse with the ✓
        on each verse. Long chapters are split into <b>parts</b> of about 150 Arabic words —
        roughly half a mushaf page, one memorisation sitting — with their own tick and player.</p>
        <p>Progress joins up on its own, from either level: tick every verse
        of a part and the part completes; complete every part and the chapter
        turns Memorised. Or mark the chapter Memorised directly and every
        verse ticks itself. Unticking walks it all back the same way — your
        last untick returns the chapter to Not set.</p>
      </section>

      <section>
        <h2>Practice mode</h2>
        <p>The ◔ Practice button hides the Arabic behind tap-to-reveal masks so you recite from
        memory and check yourself. Choose a fully blank prompt or the first-word cue
        and drill a single part or the whole chapter. Combined with
        Repeat ×N and the Recite pause, the player becomes a listen-and-repeat exercise: hear the
        verse, recite into the silence, hear it again.</p>
      </section>

      <section>
        <h2>Audio</h2>
        <p>Verse-by-verse recitation by ${esc(reciters)}, streamed from files.alislam.cloud.
        The ⤓ Offline audio panel can store any reciter (about 1.5&nbsp;GB) on the device so it
        plays without a connection; anything not downloaded still streams on demand.</p>
      </section>

      <section>
        <h2>Install it on your phone</h2>
        <p>Open the site in your browser and add it to your home screen —
        <b>Android (Chrome):</b> menu → Add to Home screen;
        <b>iPhone/iPad (Safari):</b> Share → Add to Home Screen.
        The app then precaches its shell, all 114 chapters and the Arabic font, and runs offline
        from its own icon.</p>
      </section>

      <section>
        <h2>Backup &amp; transfer</h2>
        <p>Your progress never leaves the device it was made on unless you move it. The ⇪ Backup
        button exports a snapshot you can share as a file, copy to the clipboard, or paste back
        in on another device. Importing merges: the newer state of each chapter and verse wins.</p>
      </section>

      <section>
        <h2>App version</h2>
        <p>Build: <b>v1.24</b> (shell: <code>qm-shell-v24</code> · data: <code>qm-data-v1</code>).
        Automatic offline updates are active via <code>data/manifest.json</code>.</p>
      </section>
      <section>
        <h2>Sources &amp; credits</h2>
        <ul>
          <li>Arabic text and the English translation (Maulawi Sher Ali) — alislam.org's Quran
          app, served via its data API</li>
          <li>Recitation audio — files.alislam.cloud (Ahmadiyya Muslim Community)</li>
          <li>Latin transliteration — all 114 chapters</li>
          <li>Manzoor Naskh Arabic font — alislam.org's Quran app assets</li>
        </ul>
        <p class="note">Verse numbering follows alislam.org's Quran — 6,348 verses, where the
        Bismillah is verse 1 of every chapter except At-Tawbah (so Al-Baqarah has 287 verses).
        This matches the recitation audio exactly.</p>
      </section>`;

    view.append(wrap);
    renderChips();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  async function renderChapter(ch) {
    const view = document.getElementById("view");
    const meta = surahs.find((s) => s.ch === ch);
    if (!meta) { location.hash = "#/"; return; }

    view.innerHTML = `<div class="loading-note">Loading Surah ${ch}…</div>`;

    let data = chapterCache[ch];
    if (!data) {
      try {
        data = await fetchJSON(`data/chapters/${ch}.json`);
        chapterCache[ch] = data;
      } catch (e) {
        const hint = navigator.onLine
          ? `Could not load chapter data (${esc(e.message)}). Please try again.`
          : `You're offline and this chapter hasn't been saved to this device yet.<br/>
             Open the app once with an internet connection and all 114 chapters will be saved for offline use.`;
        view.innerHTML = `
          <a class="crumb" href="#/">${last21Only ? "← Last 21 chapters" : "← All chapters"}</a>
          <div class="error-note">${hint}</div>`;
        return;
      }
    }

    stopPlayback();
    view.innerHTML = "";

    const crumb = el("a", "crumb", last21Only ? "← Last 21 chapters" : "← All chapters");
    crumb.href = "#/";
    view.append(crumb);

    const head = el("div", "chapter-head");
    head.dataset.ch = ch;
    const titleRow = el("div", "chapter-title-row");
    const title = el("div", "chapter-title",
      `<span class="en">${ch}. ${esc(meta.name)}</span><span class="ar">${esc(meta.ar)}</span>`);
    const statusCol = el("div");
    statusCol.append(statusButton(ch));
    titleRow.append(title, statusCol);

    const totalVerses = data.verses.length;
    const chapterMetaEl = el("div", "chapter-meta", "");
    const refreshChapterMeta = () => {
      const done = verseStore.count(ch);
      chapterMetaEl.innerHTML =
        `${meta.verses} verses · alislam.org numbering (verse 1 is the Bismillah where applicable)` +
        (done > 0 ? ` · <b class="verse-progress">${done}/${totalVerses} verses memorised</b>` : "");
    };
    refreshChapterMeta();
    head.append(titleRow, chapterMetaEl);

    const controls = el("div", "controls");

    const reciterLabel = el("label", null, "Reciter ");
    const reciterSel = el("select");
    for (const [id, name] of Object.entries(RECITERS)) {
      const o = el("option", null, esc(name));
      o.value = id;
      reciterSel.append(o);
    }
    reciterSel.value = prefs.get("reciter", "feroz");
    reciterSel.addEventListener("change", () => {
      prefs.set("reciter", reciterSel.value);
      stopPlayback();
      refreshChAudioControl();
    });
    reciterLabel.append(reciterSel);

    const repeatLabel = el("label", null, "Repeat each verse ");
    const repeatSel = el("select");
    for (const r of [1, 2, 3, 5]) {
      const o = el("option", null, `${r}×`);
      o.value = r;
      repeatSel.append(o);
    }
    repeatSel.value = prefs.get("repeats", "1");
    repeatSel.addEventListener("change", () => { prefs.set("repeats", repeatSel.value); player.repeatLeft = parseInt(repeatSel.value, 10); });
    repeatLabel.append(repeatSel);

    const gapLabel = el("label", null, "Recite pause ");
    const gapSel = el("select");
    for (const g of [0, 2, 4, 6, 10]) {
      const o = el("option", null, g === 0 ? "off" : g + "s");
      o.value = g;
      gapSel.append(o);
    }
    gapSel.value = prefs.get("repeatGap", "0");
    gapSel.addEventListener("change", () => prefs.set("repeatGap", gapSel.value));
    gapLabel.append(gapSel);

    const playBtn = el("button", "btn btn-play", "▶ Play chapter");
    playBtn.id = "play-chapter-btn";
    playBtn.addEventListener("click", () => {
      if (player.continuous) stopPlayback();
      else startContinuous(ch);
    });

    // Per-chapter offline audio download / delete buttons right on the chapter page
    const chAudioHolder = el("span", "reciter-actions");
    chAudioHolder.style.display = "inline-flex";
    let chAudioCached = 0;
    let chAudioMode = null;

    const paintChAudio = (job, finished) => {
      if (!chAudioHolder.isConnected) return;
      const reciter = reciterSel.value;
      if (finished) {
        refreshChAudioControl();
        return;
      }
      const running = !!(job && !finished);
      const mKey = running
        ? "running"
        : chAudioCached >= meta.verses
          ? "done"
          : chAudioCached > 0
            ? `partial-${chAudioCached}`
            : "none";

      if (running) {
        const dAll = job.previously + job.done;
        const cBtn = chAudioHolder.querySelector("button");
        if (cBtn && chAudioMode === "running") {
          cBtn.textContent = job.cancelled ? "Stopping…" : `✕ Cancel (${dAll}/${meta.verses})`;
          return;
        }
      }

      if (chAudioMode === mKey) return;
      chAudioMode = mKey;
      chAudioHolder.innerHTML = "";

      if (mKey === "running") {
        const dAll = job.previously + job.done;
        const cBtn = el("button", "btn btn-stop", `✕ Cancel (${dAll}/${meta.verses})`);
        cBtn.addEventListener("click", () => cancelChapterDownload(ch, reciter));
        chAudioHolder.append(cBtn);
      } else if (mKey === "done") {
        const delBtn = el("button", "btn btn-ghost", "✓ Offline audio · 🗑 Delete");
        delBtn.title = `All ${meta.verses} verses cached for ${RECITERS[reciter]} — tap to delete`;
        delBtn.addEventListener("click", () => removeChapterAudio(ch, reciter, paintChAudio));
        chAudioHolder.append(delBtn);
      } else if (mKey.startsWith("partial")) {
        const resBtn = el("button", "btn btn-ghost", `⤓ Save audio (${chAudioCached}/${meta.verses})`);
        resBtn.addEventListener("click", () => startChapterDownload(ch, reciter, paintChAudio));
        const delBtn = el("button", "btn btn-stop", "🗑 Delete audio");
        delBtn.addEventListener("click", () => removeChapterAudio(ch, reciter, paintChAudio));
        chAudioHolder.append(resBtn, delBtn);
      } else {
        const dlBtn = el("button", "btn btn-ghost", "⤓ Download audio");
        dlBtn.title = `Save all ${meta.verses} verses of Surah ${meta.name} for offline playback`;
        dlBtn.addEventListener("click", () => startChapterDownload(ch, reciter, paintChAudio));
        chAudioHolder.append(dlBtn);
      }
    };

    const refreshChAudioControl = async () => {
      if (typeof caches === "undefined") return;
      const reciter = reciterSel.value;
      chAudioMode = null;
      try {
        const cache = await caches.open(cacheName(reciter));
        const keys = await cache.keys();
        const uSet = new Set(keys.map((r) => r.url));
        let cnt = 0;
        for (let v = 1; v <= meta.verses; v++) if (uSet.has(audioUrl(ch, v, reciter))) cnt++;
        chAudioCached = cnt;
      } catch {
        chAudioCached = 0;
      }
      const existingJob = chapterDownloadJobs[`${reciter}:${ch}`];
      if (existingJob) existingJob.onUpdate = paintChAudio;
      paintChAudio(existingJob, false);
    };

    const arBtn = el("button", "btn btn-ghost" + (document.body.classList.contains("show-ar") ? " on" : ""), "Arabic");
    arBtn.id = "ar-btn";
    arBtn.title = "Toggle Arabic text";
    arBtn.addEventListener("click", () => {
      document.body.classList.toggle("show-ar");
      arBtn.classList.toggle("on", document.body.classList.contains("show-ar"));
      syncLayerClasses();
    });

    // Latin transliteration (covers all 114 surahs)
    const translitBtn = el("button", "btn btn-ghost" + (document.body.classList.contains("show-translit") ? " on" : ""), "Transliteration");
    if (document.body.classList.contains("show-translit") && translitCache[ch]?.missing) translitBtn.textContent = "Unavailable";
    translitBtn.title = "Toggle Latin transliteration";
    translitBtn.addEventListener("click", async () => {
      document.body.classList.toggle("show-translit");
      const on = document.body.classList.contains("show-translit");
      translitBtn.classList.toggle("on", on);
      syncLayerClasses();
      if (on) {
        const ok = await loadTranslit(ch);
        if (!ok) {
          translitBtn.textContent = "Unavailable";
        } else {
          translitBtn.textContent = "Transliteration";
          injectTranslitInDom(ch);
        }
      } else {
        translitBtn.textContent = "Transliteration";
      }
    });
    if (document.body.classList.contains("show-translit") && !translitCache[ch]) {
      loadTranslit(ch).then((ok) => {
        if (currentChapter !== ch) return;
        if (!ok) translitBtn.textContent = "Unavailable";
        else injectTranslitInDom(ch);
      });
    }

    const enBtn = el("button", "btn btn-ghost" + (document.body.classList.contains("show-en") ? " on" : ""), "English");
    enBtn.title = "Toggle English translation";
    enBtn.addEventListener("click", () => {
      document.body.classList.toggle("show-en");
      enBtn.classList.toggle("on", document.body.classList.contains("show-en"));
      syncLayerClasses();
    });

    const wordsBtn = el("button", "btn btn-ghost" + (document.body.classList.contains("show-words") ? " on" : ""), "Word meanings");
    wordsBtn.title = "Toggle word-by-word meanings";
    wordsBtn.addEventListener("click", () => {
      document.body.classList.toggle("show-words");
      wordsBtn.classList.toggle("on", document.body.classList.contains("show-words"));
      syncLayerClasses();
    });

    // practice: hide the Arabic so you recite from memory, then tap to check
    practice = { on: false, from: null, to: null };
    const practiceBtn = el("button", "btn btn-ghost", "◔ Practice");
    practiceBtn.id = "practice-btn";
    practiceBtn.addEventListener("click", () => {
      practice = practice.on
        ? { on: false, from: null, to: null }
        : { on: true, from: data.verses[0].n, to: data.verses[data.verses.length - 1].n };
      applyPracticeToDom();
    });

    const practiceTools = el("div", "practice-tools hidden");
    practiceTools.id = "practice-tools";
    const hintLabel = el("span", "label", "Prompt:");
    const mkHint = (id, label) => {
      const b = el("button", "filter-btn" + (prefs.get("hintLevel", "hidden") === id ? " active" : ""), label);
      b.addEventListener("click", () => {
        prefs.set("hintLevel", id);
        practiceTools.querySelectorAll(".filter-btn[data-hint]").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        remaskAll();
      });
      b.dataset.hint = id;
      return b;
    };
    const resetMasks = el("button", "filter-btn", "Reset masks");
    resetMasks.addEventListener("click", remaskAll);
    const currentHint = prefs.get("hintLevel", "hidden");
    const activeHintId = (currentHint === "word" || currentHint === "letters") ? "word" : "hidden";
    practiceTools.append(hintLabel, mkHint("hidden", "Blank"), mkHint("word", "First word"), resetMasks);
    if (activeHintId === "word") {
      practiceTools.querySelector('.filter-btn[data-hint="word"]')?.classList.add("active");
      practiceTools.querySelector('.filter-btn[data-hint="hidden"]')?.classList.remove("active");
    }

    const view3dBtn = el("a", "btn btn-ghost", "✦ 3D View");
    view3dBtn.href = `#/visualise/${ch}`;
    view3dBtn.title = "Explore this chapter's verses in the 3D Cosmos visualiser";
    view3dBtn.style.textDecoration = "none";

    controls.append(reciterLabel, repeatLabel, gapLabel, playBtn, chAudioHolder, arBtn, translitBtn, enBtn, wordsBtn, practiceBtn, view3dBtn);
    head.append(controls, practiceTools);

    // Memorisation parts (long surahs only): a strip of chips plus a tick per part.
    // Display state always derives from verse ticks so parts and verses agree.
    const parts = computeParts(data.verses);
    const partVerseCount = (p) => p.end - p.start + 1;
    const partComplete = (p) => {
      const m = verseStore.read(ch);
      for (let i = p.start; i <= p.end; i++) if (!m[data.verses[i].n]) return false;
      return true;
    };
    let strip = null;
    let partProgress = null;
    if (parts.length) {
      const stripWrap = el("div", "parts-wrap");
      const doneCount = parts.filter((p) => partComplete(p)).length;
      partProgress = el("div", "parts-progress",
        `Memorisation parts: <b>${doneCount}/${parts.length}</b> done · ~${PART_TARGET_WORDS} words each`);
      strip = el("div", "parts-strip");
      for (const p of parts) {
        const chip = el("button", "part-chip" + (partComplete(p) ? " done" : ""),
          `${partComplete(p) ? "✓ " : ""}${p.from}–${p.to}`);
        chip.title = `Part ${p.i + 1}: verses ${ch}:${p.from}–${p.to} · ${p.words} words`;
        chip.dataset.part = p.i;
        chip.addEventListener("click", () => {
          const header = document.querySelector(`.part-header[data-part="${p.i}"]`);
          if (header) header.scrollIntoView({ block: "start", behavior: "smooth" });
        });
        strip.append(chip);
      }
      stripWrap.append(partProgress, strip);
      head.append(stripWrap);
    }
    view.append(head);
    refreshChAudioControl();

    const headerAt = {};
    for (const p of parts) headerAt[p.start] = p;

    // ---- verse/part/chapter roll-up machinery ----
    const partOfVerse = {};
    for (const p of parts) {
      for (let i = p.start; i <= p.end; i++) partOfVerse[data.verses[i].n] = p;
    }
    const setVerseRowUi = (row, on) => {
      row.classList.toggle("memorised", on);
      const t = row.querySelector(".verse-tick");
      if (t) {
        t.classList.toggle("on", on);
        t.title = on ? "Memorised — click to clear" : "Mark this verse memorised";
      }
    };
    const refreshPartUi = (p) => {
      const m = verseStore.read(ch);
      let done = 0;
      for (let i = p.start; i <= p.end; i++) if (m[data.verses[i].n]) done++;
      const on = done === partVerseCount(p);
      const ph = view.querySelector(`.part-header[data-part="${p.i}"]`);
      if (ph) {
        const tickBtn = ph.querySelector(".part-tick");
        tickBtn.classList.toggle("on", on);
        tickBtn.textContent = on ? "✓ Memorised" : "Mark memorised";
        const countEl = ph.querySelector(".part-verse-count");
        if (countEl) countEl.textContent = `${done}/${partVerseCount(p)} verses ✓`;
      }
      if (strip) {
        const chip = strip.querySelector(`.part-chip[data-part="${p.i}"]`);
        if (chip) {
          chip.classList.toggle("done", on);
          chip.textContent = `${on ? "✓ " : ""}${p.from}–${p.to}`;
        }
      }
      if (partProgress) {
        const dn = parts.filter((q) => partComplete(q)).length;
        partProgress.innerHTML = `Memorisation parts: <b>${dn}/${parts.length}</b> done · ~${PART_TARGET_WORDS} words each`;
      }
    };
    const applyChapterRollup = () => {
      rollupChapterStatus(ch);
      refreshChapterMeta();
    };
    const toggleVerseMemorised = (v, row) => {
      const on = !verseStore.get(ch, v.n);
      verseStore.set(ch, v.n, on);
      setVerseRowUi(row, on);
      const p = partOfVerse[v.n];
      if (p) refreshPartUi(p);
      applyChapterRollup();
    };

    activeChapterRefresh = () => {
      const m = verseStore.read(ch);
      view.querySelectorAll(".verse").forEach((r) => {
        setVerseRowUi(r, !!m[+r.dataset.v]);
      });
      for (const p of parts) refreshPartUi(p);
      refreshChapterMeta();
    };

    for (let idx = 0; idx < data.verses.length; idx++) {
      const v = data.verses[idx];
      const p = headerAt[idx];
      if (p) {
        const ph = el("div", "part-header");
        ph.dataset.part = p.i;
        const initialDone = data.verses.slice(p.start, p.end + 1).filter((q) => verseStore.get(ch, q.n)).length;
        const label = el("div", "part-label",
          `<span class="part-no">Part ${p.i + 1} of ${parts.length}</span>
           <span class="part-range">verses ${ch}:${p.from}–${p.to}</span>
           <span class="part-words">${p.words} words</span>
           <span class="part-verse-count part-words">${initialDone}/${partVerseCount(p)} verses ✓</span>`);
        const actions = el("div", "part-actions");
        const tick = el("button", "part-tick" + (partComplete(p) ? " on" : ""),
          partComplete(p) ? "✓ Memorised" : "Mark memorised");
        tick.addEventListener("click", () => {
          // ticking a part ticks every verse inside it (and vice versa)
          const targetOn = !partComplete(p);
          for (let i = p.start; i <= p.end; i++) {
            const vv = data.verses[i];
            verseStore.set(ch, vv.n, targetOn);
            const r = view.querySelector(`.verse[data-v="${vv.n}"]`);
            if (r) setVerseRowUi(r, targetOn);
          }
          refreshPartUi(p);
          applyChapterRollup();
        });
        const playPart = el("button", "part-play", "▶ Play part");
        playPart.dataset.partPlay = p.i;
        playPart.addEventListener("click", () => {
          if (player.continuous && player.partIndex === p.i && player.chapter === ch) {
            stopPlayback();
            return;
          }
          startContinuous(ch, p.start, p.end, p.i);
        });
        const practicePart = el("button", "part-play", "◔ Practice part");
        practicePart.addEventListener("click", () => {
          practice = { on: true, from: p.from, to: p.to };
          applyPracticeToDom();
          ph.scrollIntoView({ block: "start", behavior: "smooth" });
        });
        actions.append(tick, playPart, practicePart);
        ph.append(label, actions);
        view.append(ph);
      }

      const row = el("div", "verse");
      row.dataset.v = v.n;
      row.dataset.ch = ch;
      row.dataset.ar = v.ar;
      if (verseStore.get(ch, v.n)) row.classList.add("memorised");

      const top = el("div", "verse-top");
      const tickBtn = el("button", "verse-tick" + (verseStore.get(ch, v.n) ? " on" : ""), "✓");
      tickBtn.title = verseStore.get(ch, v.n) ? "Memorised — click to clear" : "Mark this verse memorised";
      tickBtn.addEventListener("click", () => toggleVerseMemorised(v, row));

      const play = el("button", "verse-play", "▶");
      play.title = `Play ${ch}:${v.n}`;
      play.addEventListener("click", () => {
        if ((player.audio || player.gapTimer) && player.currentCh === ch && player.currentV === v.n) {
          stopPlayback();
          return;
        }
        // a single-verse drill session: honours Repeat ×N and the recite pause
        startContinuous(ch, idx, idx, null);
      });
      top.append(play, tickBtn, el("span", "verse-ref", `${ch}:${v.n}`));
      row.append(top);

      row.append(el("div", "verse-ar", esc(v.ar)));
      const tl = translitCache[ch]?.byVerse?.[v.n];
      if (tl) row.append(el("div", "verse-tl", esc(tl)));
      row.append(el("div", "verse-en", v.en ? rich(v.en) : "—"));
      const words = (v.w || []).filter(Boolean);
      if (words.length) row.append(el("div", "verse-words", esc(words.join(" · "))));
      view.append(row);
    }
    // re-entering a chapter returns to where you left it
    window.scrollTo({ top: chapterScrollY[ch] || 0, behavior: "instant" });
    renderChips();
  }

  // ---------- Salaat memorisation page ----------
  let salatData = null;
  let salatPractice = { on: false };

  function applySalatPracticeToDom() {
    if (salatPractice.on && !document.body.classList.contains("show-ar")) {
      document.body.classList.add("show-ar");
      document.getElementById("salat-ar-btn")?.classList.add("on");
      syncLayerClasses();
    }
    document.querySelectorAll(".verse[data-salat-id]").forEach((row) => {
      if (salatPractice.on) maskVerse(row);
      else unmaskVerse(row);
    });
    const btn = document.getElementById("salat-practice-btn");
    if (btn) {
      btn.textContent = salatPractice.on ? "✕ Exit practice" : "◔ Practice";
      btn.classList.toggle("btn-ghost", !salatPractice.on);
    }
    const tools = document.getElementById("salat-practice-tools");
    if (tools) tools.classList.toggle("hidden", !salatPractice.on);
  }

  function remaskAllSalat() {
    document.querySelectorAll(".verse[data-salat-id]").forEach((row) => {
      if (salatPractice.on) {
        unmaskVerse(row);
        maskVerse(row);
      }
    });
  }

  async function renderSalat() {
    stopPlayback();
    activeChapterRefresh = null;
    const view = document.getElementById("view");
    view.innerHTML = `<div class="loading-note">Loading Salaat…</div>`;

    if (!salatData) {
      try {
        salatData = await fetchJSON("data/salat.json");
      } catch (e) {
        view.innerHTML = `
          <a class="crumb" href="#/">← Quran</a>
          <div class="error-note">Could not load Salaat data (${esc(e.message)}).</div>`;
        return;
      }
    }

    view.innerHTML = "";
    const crumb = el("a", "crumb", "← Quran");
    crumb.href = "#/";
    view.append(crumb);

    const head = el("div", "chapter-head");
    const titleRow = el("div", "chapter-title-row");
    const title = el("div", "chapter-title",
      `<span class="en">The Complete Salat</span><span class="ar">الصَّلَاة</span>`);
    titleRow.append(title);

    const totalItems = salatData.length;
    const metaEl = el("div", "chapter-meta", "");
    const refreshSalatMeta = () => {
      const done = salatStore.count();
      metaEl.innerHTML =
        `From <i>Salat – The Muslim Prayer Book</i> (alislam.org) · ${totalItems} steps` +
        (done > 0 ? ` · <b class="verse-progress">${done}/${totalItems} items memorised</b>` : "");
    };
    refreshSalatMeta();
    head.append(titleRow, metaEl);

    // Controls: layer toggles and practice mode
    const controls = el("div", "controls");

    const arBtn = el("button", "btn btn-ghost" + (document.body.classList.contains("show-ar") ? " on" : ""), "Arabic");
    arBtn.id = "salat-ar-btn";
    arBtn.title = "Toggle Arabic text";
    arBtn.addEventListener("click", () => {
      document.body.classList.toggle("show-ar");
      arBtn.classList.toggle("on", document.body.classList.contains("show-ar"));
      syncLayerClasses();
    });

    const translitBtn = el("button", "btn btn-ghost" + (document.body.classList.contains("show-translit") ? " on" : ""), "Transliteration");
    translitBtn.title = "Toggle Latin transliteration";
    translitBtn.addEventListener("click", () => {
      document.body.classList.toggle("show-translit");
      translitBtn.classList.toggle("on", document.body.classList.contains("show-translit"));
      syncLayerClasses();
    });

    const enBtn = el("button", "btn btn-ghost" + (document.body.classList.contains("show-en") ? " on" : ""), "English");
    enBtn.title = "Toggle English translation";
    enBtn.addEventListener("click", () => {
      document.body.classList.toggle("show-en");
      enBtn.classList.toggle("on", document.body.classList.contains("show-en"));
      syncLayerClasses();
    });

    salatPractice = { on: false };
    const practiceBtn = el("button", "btn btn-ghost", "◔ Practice");
    practiceBtn.id = "salat-practice-btn";
    practiceBtn.addEventListener("click", () => {
      salatPractice.on = !salatPractice.on;
      applySalatPracticeToDom();
    });

    const practiceTools = el("div", "practice-tools hidden");
    practiceTools.id = "salat-practice-tools";
    const hintLabel = el("span", "label", "Prompt:");
    const mkHint = (id, label) => {
      const b = el("button", "filter-btn" + (prefs.get("hintLevel", "hidden") === id ? " active" : ""), label);
      b.addEventListener("click", () => {
        prefs.set("hintLevel", id);
        practiceTools.querySelectorAll(".filter-btn[data-hint]").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        remaskAllSalat();
      });
      b.dataset.hint = id;
      return b;
    };
    const resetMasks = el("button", "filter-btn", "Reset masks");
    resetMasks.addEventListener("click", remaskAllSalat);
    const currentHint = prefs.get("hintLevel", "hidden");
    const activeHintId = (currentHint === "word" || currentHint === "letters") ? "word" : "hidden";
    practiceTools.append(hintLabel, mkHint("hidden", "Blank"), mkHint("word", "First word"), resetMasks);
    if (activeHintId === "word") {
      practiceTools.querySelector('.filter-btn[data-hint="word"]')?.classList.add("active");
      practiceTools.querySelector('.filter-btn[data-hint="hidden"]')?.classList.remove("active");
    }

    controls.append(arBtn, translitBtn, enBtn, practiceBtn);
    head.append(controls, practiceTools);
    view.append(head);

    let lastPart = null;
    salatData.forEach((item) => {
      if (item.part !== lastPart) {
        lastPart = item.part;
        const banner = el("div", "part-header");
        const bLabel = el("div", "part-label");
        bLabel.append(
          el("span", "part-no", item.part === "prayer" ? "The Daily Prayer (Salat)" : "Remembrance after Prayer (Dhikr)"),
          el("span", "part-words", item.part === "prayer" ? "From Takbir-i-Tahrimah to Salam" : "Supplications and Tasbih after conclusion")
        );
        banner.append(bLabel);
        view.append(banner);
      }

      const row = el("div", "verse");
      row.dataset.salatId = item.id;
      row.dataset.ar = item.ar;
      if (salatStore.get(item.id)) row.classList.add("memorised");

      const top = el("div", "verse-top");
      const tickBtn = el("button", "verse-tick" + (salatStore.get(item.id) ? " on" : ""), "✓");
      tickBtn.title = salatStore.get(item.id) ? "Memorised — click to clear" : "Mark this step memorised";
      tickBtn.addEventListener("click", () => {
        const next = !salatStore.get(item.id);
        salatStore.set(item.id, next);
        tickBtn.classList.toggle("on", next);
        row.classList.toggle("memorised", next);
        refreshSalatMeta();
      });

      const ref = el("span", "verse-ref", `Step ${item.step}`);
      const titleSpan = el("span", "part-range", esc(item.title));
      const postureSpan = el("span", "salat-posture", esc(item.posture));
      top.append(tickBtn, ref, titleSpan, postureSpan);
      row.append(top);

      if (item.instruction) {
        row.append(el("div", "verse-instruction", esc(item.instruction)));
      }

      row.append(el("div", "verse-ar", esc(item.ar)));
      if (item.tl) row.append(el("div", "verse-tl", esc(item.tl)));
      if (item.en) row.append(el("div", "verse-en", esc(item.en)));
      if (item.note) row.append(el("div", "verse-note", `Ref: ${esc(item.note)}`));

      view.append(row);
    });

    window.scrollTo({ top: 0, behavior: "instant" });
    renderChips();
  }

  // ---------- router ----------
  let gridScrollY = 0;          // grid scroll to restore when returning from a chapter
  let chapterScrollY = {};      // per-chapter scroll to restore when re-entering
  let viewIsGrid = true;
  let currentChapter = null;

  function launchVisualiser(ch = null) {
    if (!window.QuranVisualiser) return;
    visHooks = window.QuranVisualiser.mount({
      surahs,
      statusStore,
      verseStore,
      chapterCache,
      translitCache,
      fetchJSON,
      loadTranslit,
      playVerse,
      stopPlayback,
      startContinuous,
      rollupChapterStatus,
      renderChips,
      getLast21: () => last21Only,
      toggleLast21,
      getPlayingState: () => ({
        currentCh: player.currentCh,
        currentV: player.currentV,
        continuous: player.continuous,
      }),
      el,
      esc,
    }, ch);
  }

  function updateTopbarNav(hash) {
    const salatBtn = document.getElementById("salat-btn");
    if (salatBtn) {
      if (hash === "#/salat") {
        salatBtn.href = "#/";
        salatBtn.textContent = "📖 Quran";
        salatBtn.title = "Return to the Holy Quran chapters";
      } else {
        salatBtn.href = "#/salat";
        salatBtn.textContent = "🕌 Salaat";
        salatBtn.title = "Memorise the Salat (Arabic prayer, translations, and post-prayer remembrances)";
      }
    }
    const qiblaBtn = document.getElementById("qibla-btn");
    if (qiblaBtn) {
      if (hash === "#/qibla") {
        qiblaBtn.href = "#/";
        qiblaBtn.textContent = "📖 Quran";
        qiblaBtn.title = "Return to the Holy Quran chapters";
      } else {
        qiblaBtn.href = "#/qibla";
        qiblaBtn.textContent = "🧭 Qibla";
        qiblaBtn.title = "Find Qibla direction using smartphone GPS and compass";
      }
    }
  }

  function renderQibla() {
    stopPlayback();
    activeChapterRefresh = null;
    const view = document.getElementById("view");
    if (window.QuranQibla) {
      window.QuranQibla.mount(view);
    }
    renderChips();
  }

  function route() {
    updateTopbarNav(location.hash);

    if (location.hash !== "#/qibla" && window.QuranQibla) {
      window.QuranQibla.unmount();
    }

    const vMatch = location.hash.match(/^#\/(?:visualise|cosmos)(?:\/(\d+))?$/);
    if (vMatch) {
      if (viewIsGrid) gridScrollY = window.scrollY;
      else if (currentChapter != null) chapterScrollY[currentChapter] = window.scrollY;
      viewIsGrid = false;
      currentChapter = null;
      const initCh = vMatch[1] ? parseInt(vMatch[1], 10) : null;
      launchVisualiser(initCh);
      return;
    }

    if (window.QuranVisualiser) {
      window.QuranVisualiser.unmount();
      visHooks = null;
    }

    const m = location.hash.match(/^#\/ch\/(\d+)$/);
    if (m) {
      if (viewIsGrid) gridScrollY = window.scrollY;
      else if (currentChapter != null) chapterScrollY[currentChapter] = window.scrollY;
      viewIsGrid = false;
      currentChapter = parseInt(m[1], 10);
      renderChapter(currentChapter);
    } else if (location.hash === "#/salat") {
      if (viewIsGrid) gridScrollY = window.scrollY;
      else if (currentChapter != null) chapterScrollY[currentChapter] = window.scrollY;
      viewIsGrid = false;
      currentChapter = null;
      renderSalat();
    } else if (location.hash === "#/qibla") {
      if (viewIsGrid) gridScrollY = window.scrollY;
      else if (currentChapter != null) chapterScrollY[currentChapter] = window.scrollY;
      viewIsGrid = false;
      currentChapter = null;
      renderQibla();
    } else if (location.hash === "#/about") {
      if (viewIsGrid) gridScrollY = window.scrollY;
      else if (currentChapter != null) chapterScrollY[currentChapter] = window.scrollY;
      viewIsGrid = false;
      currentChapter = null;
      renderAbout();
    } else {
      if (!viewIsGrid && currentChapter != null) chapterScrollY[currentChapter] = window.scrollY;
      const y = viewIsGrid ? undefined : gridScrollY;
      viewIsGrid = true;
      currentChapter = null;
      renderGrid(y);
    }
  }

  window.addEventListener("hashchange", route);
  window.addEventListener("beforeunload", stopPlayback);

  // ---------- theme (Auto / Light / Night) ----------
  const themeManager = {
    key: "qm.theme.v1",
    modes: ["auto", "light", "dark"],
    labels: { auto: "◐ Auto", light: "☀ Light", dark: "☾ Night" },
    get() {
      const m = localStorage.getItem(this.key);
      return this.modes.includes(m) ? m : "auto";
    },
    resolved() {
      const mode = this.get();
      return mode === "dark" || (mode === "auto" && matchMedia("(prefers-color-scheme: dark)").matches)
        ? "dark" : "light";
    },
    apply() {
      const dark = this.resolved() === "dark";
      document.documentElement.dataset.theme = dark ? "dark" : "light";
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = dark ? "#201b16" : "#f9f3e1";
      const btn = document.getElementById("theme-btn");
      if (btn) btn.textContent = this.labels[this.get()];
    },
    cycle() {
      const order = this.modes;
      localStorage.setItem(this.key, order[(order.indexOf(this.get()) + 1) % order.length]);
      this.apply();
    },
  };
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => themeManager.apply());

  // ---------- boot ----------
  document.body.classList.add("show-ar", "show-en");
  syncLayerClasses();
  themeManager.apply();
  document.getElementById("theme-btn")?.addEventListener("click", () => themeManager.cycle());
  document.getElementById("export-btn")?.addEventListener("click", renderExportPanel);
  const offlineBtn = document.getElementById("offline-audio-btn");
  if (offlineBtn) offlineBtn.addEventListener("click", renderOfflinePanel);
  const last21Btn = document.getElementById("last21-btn");
  if (last21Btn) {
    last21Btn.addEventListener("click", toggleLast21);
    updateLast21Buttons();
  }
  const qiblaBtn = document.getElementById("qibla-btn");
  if (qiblaBtn) {
    qiblaBtn.addEventListener("click", () => {
      if (qiblaBtn.getAttribute("href") === "#/qibla" && window.QuranQibla?.requestPermissionFromGesture) {
        window.QuranQibla.requestPermissionFromGesture();
      }
    });
  }
  window.__qm = { statusStore, verseStore, salatStore, snapshots }; // debug/verification hook

  // Service worker makes the app installable and fully offline (needs a
  // secure context: https or localhost — silently skipped on plain LAN IPs).
  if ("serviceWorker" in navigator && (location.protocol === "https:" || ["localhost", "127.0.0.1"].includes(location.hostname))) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      for (const k of Object.keys(translitCache)) delete translitCache[k];
      if (currentChapter != null && document.body.classList.contains("show-translit")) {
        loadTranslit(currentChapter).then((ok) => {
          if (ok) injectTranslitInDom(currentChapter);
        });
      }
    });
  }

  fetchJSON("data/surahs.json")
    .then((list) => {
      surahs = list;
      renderChips();
      route();
      // save every chapter to the device (first launch) / pull changed files
      offlineSync();
    })
    .catch(() => {
      document.getElementById("view").innerHTML =
        '<div class="error-note">Could not load <code>data/surahs.json</code>.</div>';
    });
  window.addEventListener("online", () => offlineSync());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && navigator.onLine) offlineSync();
  });
})();
