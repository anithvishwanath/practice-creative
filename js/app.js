    const CONFIG = {
      user: "anith-vishwanath",
      slug: "practice-creative",
      per: 100,
      channelUrl: "https://www.are.na/anith-vishwanath/practice-creative",
      channelLabel: "Practice / Creative",
    };

    const API_BASE = "https://api.are.na/v2";
    const START_DATE = "2026-10-03";
    // Exceptions to the daily pick: local date -> Are.na block id. Wins over the formula and any pinned pick.
    const OVERRIDES = {
      "2026-11-21": 21940737,
    };
    const CACHE_KEY = "pc:channel";
    const CACHE_MAX_AGE = 12 * 60 * 60 * 1000;
    const PIN_PREFIX = "pc:day:";
    const PIN_MAX_DAYS = 60;

    let blocks = null;
    let hasPlayedArrival = false;
    let lightboxLoadId = 0;
    let renderToken = 0;
    let renderedDay = null;
    let renderedBlockId = null;
    let midnightTimer = null;
    let needsRender = false;

    const pageTitle = document.getElementById("page-title");
    const blockSlot = document.getElementById("block-slot");
    const creditEl = document.getElementById("credit");
    const noteEl = document.getElementById("note");
    const dayNavEl = document.getElementById("daynav");
    let lastRoute = null;
    let savedArchiveScroll = null;
    let loadFailed = false;
    history.scrollRestoration = "manual";
    const archiveEl = document.getElementById("archive");
    const sidebarEl = document.getElementById("sidebar");
    const previewEl = document.getElementById("side-preview");
    let currentKey = null;
    let pageReady = false;
    const navLink = document.getElementById("nav-link");
    const imageLightbox = document.getElementById("image-lightbox");
    const imageLightboxImg = document.getElementById("image-lightbox-img");
    const imageLightboxClose = document.getElementById("image-lightbox-close");
    const imageLightboxError = document.getElementById("image-lightbox-error");

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const weekdayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long" });
    const dayMonthFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long" });
    // Dates outside the current year carry it, so an old day isn't ambiguous.
    const yearSuffix = (d) => (d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`);
    const dateFormat = {
      // Always "Saturday, 3 October" / "Saturday, October 3": comma after the weekday in every locale.
      format: (d) => `${weekdayFormat.format(d)}, ${dayMonthFormat.format(d)}`,
    };

    /* ---------- helpers ---------- */

    function stripHtml(html) {
      const tmp = document.createElement("div");
      tmp.innerHTML = html || "";
      return tmp.textContent.trim();
    }

    function blockImageUrl(block) {
      if (!block.image) return null;
      return block.image.display?.url || block.image.large?.url || block.image.original?.url;
    }

    function blockImageFullUrl(block) {
      if (!block.image) return null;
      return block.image.original?.url || block.image.large?.url || block.image.display?.url;
    }

    // Alt text: the block's description, else a title someone actually wrote (never a generated filename).
    function blockAlt(block) {
      return stripHtml(block.description_html) || block.title || "";
    }

    function expandLabel(block) {
      const alt = blockAlt(block);
      return alt ? `${alt} (view full size)` : "View full size";
    }

    function blockTitle(block) {
      return block.title || block.generated_title || "Untitled";
    }

    function blockText(block) {
      return stripHtml(block.content_html) || block.content || "";
    }

    function blockSourceUrl(block) {
      return block.source?.url || null;
    }

    function escapeHtml(str) {
      return String(str)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function escapeAttr(str) {
      return escapeHtml(str).replace(/'/g, "&#39;");
    }

    function domainFromUrl(url) {
      try {
        return new URL(url).hostname.replace(/^www\./, "");
      } catch {
        return url;
      }
    }

    function blockAuthor(block) {
      return block.user?.full_name || block.user?.username || "Unknown";
    }

    function isPdf(block) {
      return block.class === "Attachment" && (block.attachment?.extension || "").toLowerCase() === "pdf";
    }

    function blockTypeLabel(block) {
      switch (block.class) {
        case "Image": return "Image";
        case "Text": return "Text";
        case "Link": return "Link";
        case "Media": return "Video";
        case "Attachment": {
          const ext = block.attachment?.extension;
          return !ext || isPdf(block) ? "PDF" : ext.toUpperCase();
        }
        default: return block.class;
      }
    }

    function isQuote(text) {
      return !/\n\s*\n/.test(text.trim()) && text.trim().length <= 280;
    }

    /* ---------- dates ---------- */

    function pad(n) {
      return String(n).padStart(2, "0");
    }

    function dateKey(d) {
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }

    function parseKey(key) {
      const [y, m, d] = key.split("-").map(Number);
      return new Date(y, m - 1, d);
    }

    function addDays(d, n) {
      return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
    }

    function dayIndex(key) {
      const a = parseKey(START_DATE);
      const b = parseKey(key);
      return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) -
        Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
    }

    function todayKey() {
      return dateKey(new Date());
    }

    // The pick indexes the full position-ordered channel (Channel blocks included as
    // stubs) and steps past any Channel block, so one block can be fetched on its own.
    function pickFrom(list, key) {
      if (!list || !list.length) return null;
      if (OVERRIDES[key]) {
        const forced = list.find((b) => b.id === OVERRIDES[key]);
        if (forced) return forced;
      }
      const start = dayIndex(key) % list.length;
      for (let i = 0; i < list.length; i++) {
        const b = list[(start + i) % list.length];
        if (isEligible(b)) return b;
      }
      return null;
    }

    function blockFor(key) {
      return pickFrom(blocks, key);
    }

    /* ---------- storage ---------- */

    function lsGet(key) {
      try { return localStorage.getItem(key); } catch { return null; }
    }

    function lsSet(key, value) {
      try { localStorage.setItem(key, value); } catch { /* ignore */ }
    }

    function pruneOldPins() {
      try {
        const cutoff = dateKey(addDays(new Date(), -PIN_MAX_DAYS));
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.startsWith(PIN_PREFIX) && k.slice(PIN_PREFIX.length) < cutoff) localStorage.removeItem(k);
        }
      } catch { /* ignore */ }
    }

    function resolveBlock(key) {
      if (key !== todayKey()) return blockFor(key);
      const pinned = OVERRIDES[key] ? null : lsGet(PIN_PREFIX + key);
      if (pinned) {
        const found = blocks.find((b) => String(b.id) === pinned);
        if (found && isEligible(found)) return found;
      }
      const block = blockFor(key);
      if (block) lsSet(PIN_PREFIX + key, String(block.id));
      return block;
    }

    /* ---------- channel data ---------- */

    function isDisplayableBlock(block) {
      return block.class !== "Channel";
    }

    // The daily pick skips Channel blocks, and Link blocks (the site never sends anyone off-site as the day's block).
    function isEligible(block) {
      return isDisplayableBlock(block) && block.class !== "Link";
    }

    function filterDisplayableBlocks(contents) {
      return (contents || []).filter(isDisplayableBlock);
    }

    function slimBlock(b) {
      if (b.class === "Channel") return { id: b.id, class: "Channel", position: b.position };
      const img = (i) => (i ? { url: i.url } : undefined);
      return {
        id: b.id,
        class: b.class,
        position: b.position,
        title: b.title,
        generated_title: b.generated_title,
        content: b.content,
        content_html: b.content_html,
        description_html: b.description_html,
        source: b.source ? { url: b.source.url } : null,
        image: b.image
          ? { thumb: img(b.image.thumb), large: img(b.image.large), display: img(b.image.display), original: img(b.image.original) }
          : null,
        attachment: b.attachment ? { url: b.attachment.url, extension: b.attachment.extension } : null,
        embed: b.embed ? { type: b.embed.type } : null,
        user: b.user ? { full_name: b.user.full_name, username: b.user.username } : null,
      };
    }

    async function fetchChannelBlocks() {
      const pageUrl = (page) =>
        `${API_BASE}/channels/${CONFIG.slug}/contents?per=${CONFIG.per}&page=${page}&sort=position&direction=asc`;
      // Parallel requests can trip Are.na's rate limit (the error reply has no CORS
      // headers, so it surfaces as a network failure); retry each page with a short backoff.
      const fetchPage = async (page) => {
        let lastErr;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const res = await fetch(pageUrl(page));
            if (!res.ok) throw new Error(`Are.na API returned ${res.status}`);
            return (await res.json()).contents || [];
          } catch (err) {
            lastErr = err;
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
          }
        }
        throw lastErr;
      };

      // Page 1 and the channel length in parallel, then every other page at once.
      const [first, length] = await Promise.all([
        fetchPage(1),
        fetch(`${API_BASE}/channels/${CONFIG.slug}?user=${CONFIG.user}&per=1`)
          .then((r) => (r.ok ? r.json() : null))
          .then((d) => d?.length ?? null)
          .catch(() => null),
      ]);
      const all = [...first];
      if (first.length >= CONFIG.per) {
        if (length) {
          const pages = [];
          for (let p = 2; p <= Math.ceil(length / CONFIG.per); p++) pages.push(fetchPage(p));
          (await Promise.all(pages)).forEach((c) => all.push(...c));
        } else {
          for (let p = 2; p < 100; p++) {
            const c = await fetchPage(p);
            all.push(...c);
            if (c.length < CONFIG.per) break;
          }
        }
      }
      // Oldest first: position 1 is the earliest block added.
      all.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      return all.map(slimBlock);
    }

    let loadPromise = null;

    function loadBlocks() {
      if (blocks) return Promise.resolve(blocks);
      if (!loadPromise) loadPromise = loadBlocksOnce().finally(() => { loadPromise = null; });
      return loadPromise;
    }

    async function loadBlocksOnce() {
      let cached = null;
      try { cached = JSON.parse(lsGet(CACHE_KEY)); } catch { /* ignore */ }
      const hasCache = cached && cached.v === 2 && Array.isArray(cached.blocks) && cached.blocks.length;
      const stale = !hasCache || Date.now() - cached.fetchedAt >= CACHE_MAX_AGE;
      const refresh = async () => {
        const list = await fetchChannelBlocks();
        if (!list.some(isDisplayableBlock)) throw new Error("No displayable blocks in channel");
        lsSet(CACHE_KEY, JSON.stringify({ v: 2, fetchedAt: Date.now(), blocks: list }));
        return list;
      };
      if (hasCache) {
        // Show the cached channel immediately; refresh in the background when stale.
        blocks = cached.blocks;
        if (stale) refresh().catch((err) => console.error(err));
        return blocks;
      }
      blocks = await refresh();
      return blocks;
    }

    /* ---------- rendering ---------- */

    function renderBlock(block) {
      const type = block.class;
      const imgUrl = blockImageUrl(block);
      const text = blockText(block);
      const source = blockSourceUrl(block);

      if (type === "Image" && imgUrl) {
        const fullUrl = blockImageFullUrl(block) || imgUrl;
        return `<button type="button" class="image-expand" data-full-url="${escapeAttr(fullUrl)}" aria-label="${escapeAttr(expandLabel(block))}">
          <img src="${escapeAttr(imgUrl)}" alt="${escapeAttr(blockAlt(block))}" />
        </button>`;
      }

      if (type === "Text" && text) {
        if (isQuote(text)) {
          const t = text.trim();
          const quoted = /^["“]/.test(t) ? t.replace(/^"/, "“").replace(/"$/, "”") : `“${t}”`;
          return `<blockquote class="block-quote">${escapeHtml(quoted)}</blockquote>`;
        }
        const paras = text.split(/\n\n+/).map((p) => `<p>${escapeHtml(p)}</p>`).join("");
        return `<div class="block-text">${paras}</div>`;
      }

      if (type === "Link" && source) {
        const preview = imgUrl ? `<img src="${escapeAttr(imgUrl)}" alt="" />` : "";
        return `
          <a class="block-link${imgUrl ? " has-preview" : ""}" href="${escapeAttr(source)}" target="_blank" rel="noopener">
            ${preview}
            <div class="link-body">
              <div class="link-title">${escapeHtml(blockTitle(block))}</div>
              <p class="link-domain">${escapeHtml(domainFromUrl(source))} ↗</p>
            </div>
          </a>`;
      }

      if (type === "Media" && (imgUrl || source)) {
        if (imgUrl && source) {
          return `<a class="block-thumb is-video" href="${escapeAttr(source)}" target="_blank" rel="noopener" aria-label="${escapeAttr(blockTitle(block))}">
            <img src="${escapeAttr(imgUrl)}" alt="" />
            <span class="play-mark" aria-hidden="true"></span>
          </a>`;
        }
        if (imgUrl) {
          return `<div class="block-thumb is-video"><img src="${escapeAttr(imgUrl)}" alt="" /><span class="play-mark" aria-hidden="true"></span></div>`;
        }
      }

      if (type === "Attachment" && imgUrl) {
        const href = block.attachment?.url;
        const img = `<img src="${escapeAttr(imgUrl)}" alt="${escapeAttr(blockAlt(block))}" />`;
        return href
          ? `<a class="block-thumb is-pdf" href="${escapeAttr(href)}" target="_blank" rel="noopener">${img}</a>`
          : `<div class="block-thumb is-pdf">${img}</div>`;
      }

      if (imgUrl) {
        const fullUrl = blockImageFullUrl(block) || imgUrl;
        return `<button type="button" class="image-expand" data-full-url="${escapeAttr(fullUrl)}" aria-label="${escapeAttr(expandLabel(block))}">
          <img src="${escapeAttr(imgUrl)}" alt="${escapeAttr(blockAlt(block))}" />
        </button>`;
      }

      return `<p class="block-title">${escapeHtml(blockTitle(block))}</p>`;
    }

    function renderCredit(block) {
      const blockUrl = `https://www.are.na/block/${block.id}`;
      const link = (href, label) =>
        `<a href="${escapeAttr(href)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`;
      const parts = [
        `<span class="author">${escapeHtml(blockAuthor(block))}</span>`,
        `<span>${escapeHtml(blockTypeLabel(block))}</span>`,
      ];
      const source = blockSourceUrl(block);
      if (block.class === "Media" && source) {
        parts.push(link(source, `${domainFromUrl(source)} ↗`));
      } else if (block.class === "Attachment" && block.attachment?.url) {
        parts.push(link(block.attachment.url, isPdf(block) ? "Open PDF ↗" : "Open file ↗"));
      }
      parts.push(link(blockUrl, "Open block"));
      return parts.join('<span aria-hidden="true">·</span>');
    }

    function archiveThumb(block) {
      if (block.class === "Text") {
        const t = blockText(block).slice(0, 120);
        return `<div class="archive-thumb is-text" aria-hidden="true">${escapeHtml(t)}</div>`;
      }
      const url = block.image?.thumb?.url || block.image?.square?.url || blockImageUrl(block);
      return url
        ? `<div class="archive-thumb"><img src="${escapeAttr(url)}" alt="" loading="lazy" /></div>`
        : `<div class="archive-thumb"></div>`;
    }

    // The sidebar is static chrome, present with the wordmark. Only when its data arrives
    // late (first visit, nothing cached) does it fade in, briefly.
    function renderSidebar({ late = false } = {}) {
      if (!blocks || !currentKey) return;
      const firstShow = sidebarEl.hidden;
      const today = parseKey(todayKey());
      const monthFmt = new Intl.DateTimeFormat(undefined, { month: "long" });
      const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
      let html = "";
      let lastMonth = null;
      let i = 0;
      for (let d = today; dateKey(d) >= START_DATE; d = addDays(d, -1), i++) {
        const key = dateKey(d);
        const block = blockFor(key);
        if (!block) continue;
        const monthId = `${d.getFullYear()}-${d.getMonth()}`;
        if (monthId !== lastMonth) {
          lastMonth = monthId;
          const label = d.getFullYear() === today.getFullYear() ? monthFmt.format(d) : monthYearFmt.format(d);
          html += `<div class="side-month">${escapeHtml(label)}</div>`;
        }
        const href = i === 0 ? "#/" : `#/${key}`;
        const current = key === currentKey ? ' aria-current="page"' : "";
        const label = `${dateFormat.format(d)} · ${blockAuthor(block)} · ${blockTypeLabel(block)}`;
        html += `<a class="side-row${i === 0 ? " is-today" : ""}" href="${href}" data-key="${key}" aria-label="${escapeAttr(label)}" style="--i:${i}"${current}>
          <span class="side-day">${d.getDate()}</span><span class="side-rule"></span><span class="side-type">${escapeHtml(blockTypeLabel(block))}</span>
        </a>`;
      }
      const keepTop = sidebarEl.scrollTop;
      sidebarEl.innerHTML = html;
      sidebarEl.hidden = false;
      sidebarEl.scrollTop = keepTop;
      // Keep the day on screen in view (e.g. a deep link to an older day).
      const active = sidebarEl.querySelector('[aria-current="page"]');
      if (active && sidebarEl.clientHeight) {
        const top = active.offsetTop, h = sidebarEl.clientHeight;
        if (top < sidebarEl.scrollTop + 28 || top > sidebarEl.scrollTop + h - 56) {
          sidebarEl.scrollTop = Math.max(0, top - h / 2);
        }
      }
      if (late && firstShow && !reducedMotion.matches) {
        sidebarEl.classList.remove("is-in");
        sidebarEl.classList.add("fade");
        fadeIn(sidebarEl, 0.3);
      }
    }

    function previewHtml(block) {
      const thumb = block.image?.thumb?.url || blockImageUrl(block);
      const meta = `<div class="side-preview__meta">${escapeHtml(blockAuthor(block))}</div>`;
      if (block.class === "Text") {
        const t = blockText(block).trim();
        return `<div class="side-preview__text">${escapeHtml(t.length > 140 ? t.slice(0, 140).trimEnd() + "…" : t)}</div>${meta}`;
      }
      if (thumb) return `<img src="${escapeAttr(thumb)}" alt="" />${meta}`;
      return `<div class="side-preview__text">${escapeHtml(blockTitle(block))}</div>${meta}`;
    }

    let previewToken = 0;

    function placePreview(row, block) {
      previewEl.innerHTML = previewHtml(block);
      previewEl.hidden = false;
      const r = row.getBoundingClientRect();
      const side = sidebarEl.getBoundingClientRect();
      previewEl.style.left = `${side.right + 12}px`;
      const h = previewEl.offsetHeight;
      previewEl.style.top = `${Math.max(12, Math.min(r.top - 6, innerHeight - h - 12))}px`;
    }

    function showPreview(row) {
      // Nothing to preview until the page has arrived, and never an empty image box.
      if (!pageReady) return;
      const block = blockFor(row.dataset.key);
      if (!block) return;
      const token = ++previewToken;
      const thumb = block.class !== "Text" && (block.image?.thumb?.url || blockImageUrl(block));
      if (!thumb) return placePreview(row, block);
      const loader = new Image();
      loader.onload = () => { if (token === previewToken) placePreview(row, block); };
      loader.src = thumb;
    }

    function hidePreview() {
      previewToken++;
      previewEl.hidden = true;
      previewEl.innerHTML = "";
    }

    sidebarEl.addEventListener("mouseover", (e) => {
      const row = e.target.closest(".side-row");
      if (row) showPreview(row); else hidePreview();
    });
    sidebarEl.addEventListener("mouseleave", hidePreview);
    sidebarEl.addEventListener("focusin", (e) => {
      const row = e.target.closest(".side-row");
      if (row) showPreview(row);
    });
    sidebarEl.addEventListener("focusout", hidePreview);
    sidebarEl.addEventListener("scroll", hidePreview);

    function renderArchive() {
      const today = parseKey(todayKey());
      const rows = [];
      for (let d = addDays(today, -1); dateKey(d) >= START_DATE; d = addDays(d, -1)) rows.push(d);

      if (!rows.length) {
        archiveEl.innerHTML = `<p class="archive-empty">Past days will appear here.</p>`;
        return;
      }

      const monthFmt = new Intl.DateTimeFormat(undefined, { month: "long" });
      const monthYearFmt = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" });
      let html = "";
      let lastMonth = null;
      for (const [i, d] of rows.entries()) {
        const monthId = `${d.getFullYear()}-${d.getMonth()}`;
        if (monthId !== lastMonth) {
          lastMonth = monthId;
          const label = d.getFullYear() === today.getFullYear() ? monthFmt.format(d) : monthYearFmt.format(d);
          html += `<h2 class="archive-month">${escapeHtml(label)}</h2>`;
        }
        const key = dateKey(d);
        const block = blockFor(key);
        if (!block) continue;
        html += `<a class="archive-row" href="#/${key}" style="--i:${i}">
          <div class="archive-text">
            <div class="archive-date">${escapeHtml(dateFormat.format(d))}</div>
            <div class="archive-meta">${escapeHtml(blockAuthor(block))} · ${escapeHtml(blockTypeLabel(block))}</div>
          </div>
          ${archiveThumb(block)}
        </a>`;
      }
      archiveEl.innerHTML = html;
    }

    /* ---------- lightbox ---------- */

    function closeImageLightbox() {
      lightboxLoadId += 1;
      if (imageLightbox.open) imageLightbox.close();
      imageLightboxImg.removeAttribute("src");
      imageLightboxImg.alt = "";
      imageLightboxImg.classList.remove("is-ready");
      imageLightboxError.hidden = true;
    }

    function openImageLightbox(fullUrl, alt) {
      const loadId = ++lightboxLoadId;
      imageLightboxImg.classList.remove("is-ready");
      imageLightboxImg.removeAttribute("src");
      imageLightboxImg.alt = alt;
      imageLightboxError.hidden = true;
      imageLightbox.showModal();

      const loader = new Image();
      const reveal = () => {
        if (loadId !== lightboxLoadId) return;
        imageLightboxImg.src = fullUrl;
        imageLightboxImg.classList.add("is-ready");
      };
      loader.onload = reveal;
      loader.onerror = () => {
        if (loadId !== lightboxLoadId) return;
        imageLightboxError.hidden = false;
      };
      loader.src = fullUrl;
    }

    /* ---------- routing ---------- */

    function parseRoute() {
      const h = location.hash.replace(/^#\/?/, "");
      if (h === "archive") return { name: "archive" };
      const m = /^(\d{4}-\d{2}-\d{2})$/.exec(h);
      if (m) {
        const key = m[1];
        const valid = !isNaN(parseKey(key).getTime()) && dateKey(parseKey(key)) === key;
        if (!valid || key < START_DATE || key >= todayKey()) return { name: "redirect" };
        return { name: "day", key };
      }
      return { name: "today" };
    }

    function wait(ms) {
      return new Promise((r) => setTimeout(r, ms));
    }

    // Put an element in its hidden start state instantly and commit it, so the later
    // fadeIn() has something real to transition from (reused elements keep their old style otherwise).
    function hideForFade(el, blur) {
      if (blur) el.style.setProperty("--blur", `${blur}px`);
      el.style.transition = "none";
      el.classList.remove("is-in");
      el.classList.add("fade");
      void el.offsetWidth;
      el.style.transition = "";
    }

    function fadeIn(el, seconds, blur) {
      el.style.setProperty("--dur", `${seconds}s`);
      if (blur) el.style.setProperty("--blur", `${blur}px`);
      // Force the starting opacity to be committed before toggling.
      void el.offsetWidth;
      el.classList.add("is-in");
    }

    // Images fade in when they actually arrive, so a slow download still shows a fade
    // (the block's own fade may be long over by then).
    function revealImages(root, seconds) {
      root.style.setProperty("--img-dur", `${seconds}s`);
      for (const img of root.querySelectorAll("img")) {
        const show = () => img.classList.add("is-loaded");
        if (img.complete && img.naturalWidth) {
          requestAnimationFrame(() => requestAnimationFrame(show));
        } else {
          img.addEventListener("load", show, { once: true });
          img.addEventListener("error", show, { once: true });
        }
      }
    }

    function resetPage() {
      pageTitle.hidden = false;
      blockSlot.innerHTML = "";
      blockSlot.hidden = false;
      creditEl.hidden = true;
      creditEl.innerHTML = "";
      noteEl.hidden = true;
      noteEl.innerHTML = "";
      archiveEl.hidden = true;
      archiveEl.innerHTML = "";
      dayNavEl.hidden = true;
      dayNavEl.innerHTML = "";
      pageTitle.classList.remove("fade", "is-in");
      blockSlot.classList.remove("fade", "is-in");
      creditEl.classList.remove("fade", "is-in");
      for (const el of [pageTitle, blockSlot, creditEl]) el.style.removeProperty("--blur");
    }

    function showError() {
      loadFailed = true;
      noteEl.innerHTML = `This day’s block couldn’t be loaded. <button type="button" data-retry>Try again</button> · <a href="${escapeAttr(CONFIG.channelUrl)}" target="_blank" rel="noopener">Open the channel on Are.na</a>`;
      noteEl.hidden = false;
    }

    function renderDayNav(key) {
      const d = parseKey(key);
      const prevKey = dateKey(addDays(d, -1));
      const nextKey = dateKey(addDays(d, 1));
      const today = todayKey();
      const prev = prevKey >= START_DATE ? `<a rel="prev" href="#/${prevKey}">← Earlier</a>` : "<span></span>";
      const next = nextKey === today ? `<a rel="next" href="#/">Later →</a>`
        : nextKey < today ? `<a rel="next" href="#/${nextKey}">Later →</a>` : "<span></span>";
      dayNavEl.innerHTML = prev + next;
    }

    function stepDay(rel) {
      const a = dayNavEl.querySelector(`a[rel="${rel}"]`);
      if (a) location.hash = a.getAttribute("href");
    }

    // First visit (no cached channel): fetch just today's block (two tiny requests)
    // instead of the whole channel. Uses the same pick rule as the full list.
    async function fetchTodayBlockFast(key) {
      try {
        if (OVERRIDES[key]) {
          const res = await fetch(`${API_BASE}/blocks/${OVERRIDES[key]}`);
          if (res.ok) return slimBlock(await res.json());
        }
        const meta = await fetch(`${API_BASE}/channels/${CONFIG.slug}?user=${CONFIG.user}&per=1`).then((r) => r.json());
        const length = meta?.length;
        if (!length) return null;
        const start = dayIndex(key) % length;
        for (let i = 0; i < 8; i++) {
          const page = ((start + i) % length) + 1;
          const res = await fetch(`${API_BASE}/channels/${CONFIG.slug}/contents?per=1&page=${page}&sort=position&direction=asc`);
          if (!res.ok) return null;
          const item = (await res.json()).contents?.[0];
          if (item && isEligible(item)) return slimBlock(item);
        }
      } catch (err) {
        console.error(err);
      }
      return null;
    }

    function hasCachedChannel() {
      try { return JSON.parse(lsGet(CACHE_KEY))?.v === 2; } catch { return false; }
    }

    async function render({ animate = false, focus = false } = {}) {
      const token = ++renderToken;
      const route = parseRoute();

      if (route.name === "redirect") {
        location.replace("#/");
        return;
      }

      // Remember where the archive was scrolled, so coming back lands in the same place.
      const restoreArchive = route.name === "archive" && lastRoute !== "archive" ? savedArchiveScroll : null;
      if (lastRoute === "archive" && route.name !== "archive") savedArchiveScroll = window.scrollY;
      if (route.name === "today") savedArchiveScroll = null;
      lastRoute = route.name;
      loadFailed = false;

      closeImageLightbox();
      needsRender = false;
      const isToday = route.name === "today";
      const key = route.name === "day" ? route.key : todayKey();
      renderedDay = todayKey();
      currentKey = route.name === "archive" ? null : key;
      pageReady = false;
      hidePreview();
      document.body.dataset.route = route.name;

      resetPage();
      window.scrollTo(0, 0);
      navLink.textContent = route.name === "archive" ? "Today" : "Archive";
      navLink.href = route.name === "archive" ? "#/" : "#/archive";

      if (route.name === "archive") {
        sidebarEl.hidden = true;
        pageTitle.textContent = "Archive";
        if (focus) pageTitle.focus({ preventScroll: true });
        document.title = "Archive · Practice / Creative";
        blockSlot.hidden = true;
        try { await loadBlocks(); } catch (err) { console.error(err); }
        if (token !== renderToken) return;
        archiveEl.hidden = false;
        if (blocks) {
          renderArchive();
          if (restoreArchive) window.scrollTo(0, restoreArchive);
        } else {
          loadFailed = true;
          archiveEl.innerHTML = `<p class="archive-empty">The archive couldn’t be loaded. <button type="button" data-retry>Try again</button></p>`;
        }
        return;
      }

      const keyDate = parseKey(key);
      pageTitle.innerHTML = `<span class="date-day">${escapeHtml(weekdayFormat.format(keyDate))}<span class="sr-only">,</span></span> <span class="date-main">${escapeHtml(dayMonthFormat.format(keyDate) + yearSuffix(keyDate))}</span>`;
      document.title = `${dateFormat.format(keyDate)}${yearSuffix(keyDate)} · Practice / Creative`;
      if (focus) pageTitle.focus({ preventScroll: true });

      const doAnimate = isToday && animate && !reducedMotion.matches;
      if (doAnimate) {
        for (const el of [pageTitle, blockSlot, creditEl]) hideForFade(el);
        fadeIn(pageTitle, 1.0);
      }
      // Any other day (or returning to today) resolves from blur too, but briefly.
      const quick = !doAnimate && !reducedMotion.matches;
      if (quick) {
        hideForFade(pageTitle, 6);
        hideForFade(blockSlot, 8);
        hideForFade(creditEl, 4);
      }
      sidebarEl.classList.remove("fade", "is-in");
      const started = performance.now();

      let block = null;
      try {
        if (isToday && !hasCachedChannel() && !blocks) {
          const pinnedId = OVERRIDES[key] ? null : lsGet(PIN_PREFIX + key);
          block = await fetchTodayBlockFast(key);
          if (block && pinnedId && String(block.id) !== pinnedId) block = null; // keep a pinned pick stable
          if (block) lsSet(PIN_PREFIX + key, String(block.id));
        }
        if (!block) {
          await loadBlocks();
          block = resolveBlock(key);
        }
      } catch (err) {
        console.error(err);
      }
      if (token !== renderToken) return;

      if (!block) {
        pageTitle.classList.add("is-in");
        showError();
        return;
      }

      renderedBlockId = block.id;
      renderSidebar();
      blockSlot.innerHTML = renderBlock(block);
      revealImages(blockSlot, doAnimate ? 1.3 : 0.7);
      creditEl.innerHTML = renderCredit(block);
      renderDayNav(key);

      // Fill the channel cache once the image is out of the way, so it doesn't compete for bandwidth.
      if (!blocks) {
        const img = blockSlot.querySelector("img");
        const warm = () => loadBlocks().then(() => renderSidebar({ late: true })).catch((err) => {
          console.error(err);
          setTimeout(() => loadBlocks().then(() => renderSidebar({ late: true })).catch(() => {}), 5000);
        });
        if (img && !img.complete) {
          img.addEventListener("load", warm, { once: true });
          img.addEventListener("error", warm, { once: true });
          setTimeout(warm, 6000);
        } else {
          warm();
        }
      }

      // The credit sits under the block, so it waits for the image; otherwise it would
      // show up under the date and then jump down when the image arrives.
      const imageReady = new Promise((resolve) => {
        const img = blockSlot.querySelector("img");
        if (!img || (img.complete && img.naturalWidth)) return resolve();
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
        setTimeout(resolve, 8000);
      });

      if (!doAnimate) {
        if (quick) {
          fadeIn(pageTitle, 0.6, 6);
          fadeIn(blockSlot, 0.7, 8);
        }
        await Promise.all([imageReady, wait(quick ? 350 : 0)]);
        if (token !== renderToken) return;
        creditEl.hidden = false;
        dayNavEl.hidden = false;
        if (quick) fadeIn(creditEl, 0.4, 4);
        pageReady = true;
        return;
      }

      // Date, then the block; the credit follows as it settles. The sidebar is static.
      await wait(Math.max(0, 900 - (performance.now() - started)));
      if (token !== renderToken) return;
      fadeIn(blockSlot, 1.6);
      hasPlayedArrival = true;
      await Promise.all([wait(1100), imageReady]);
      if (token !== renderToken) return;
      creditEl.hidden = false;
      dayNavEl.hidden = false;
      fadeIn(creditEl, 0.9);
      await wait(900);
      if (token !== renderToken) return;
      pageReady = true;
    }

    /* ---------- midnight ---------- */

    function scheduleMidnight() {
      clearTimeout(midnightTimer);
      const now = new Date();
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      midnightTimer = setTimeout(checkDayChange, next - now + 250);
    }

    function checkDayChange() {
      scheduleMidnight();
      if (renderedDay === todayKey()) return;
      if (document.hidden) {
        needsRender = true;
        return;
      }
      const route = parseRoute();
      render({ animate: route.name === "today" });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      if (needsRender || renderedDay !== todayKey()) {
        needsRender = false;
        const route = parseRoute();
        render({ animate: route.name === "today" });
      }
      scheduleMidnight();
    });

    /* ---------- events ---------- */

    blockSlot.addEventListener("click", (e) => {
      const btn = e.target.closest(".image-expand");
      if (!btn) return;
      const img = btn.querySelector("img");
      openImageLightbox(btn.dataset.fullUrl, img?.alt || "");
    });

    imageLightboxClose.addEventListener("click", closeImageLightbox);
    imageLightbox.addEventListener("click", (e) => {
      // Backdrop or image: anywhere outside the close button's own handler.
      closeImageLightbox();
    });
    imageLightbox.addEventListener("cancel", (e) => {
      e.preventDefault();
      closeImageLightbox();
    });

    document.querySelector(".logo").addEventListener("click", (e) => {
      // Already on today: the hash won't change, so just scroll back up.
      if (parseRoute().name !== "today") return;
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: reducedMotion.matches ? "auto" : "smooth" });
    });

    window.addEventListener("hashchange", () => render({ animate: false, focus: true }));

    // Retry after a failed load, by button or when the connection comes back.
    const retry = (e) => { if (e.target.closest("[data-retry]")) render({ animate: false }); };
    noteEl.addEventListener("click", retry);
    archiveEl.addEventListener("click", retry);
    window.addEventListener("online", () => { if (loadFailed) render({ animate: false }); });

    // ← earlier day, → later day.
    document.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      if (imageLightbox.open || dayNavEl.hidden) return;
      if (e.target.closest("input, textarea, select, [contenteditable]")) return;
      stepDay(e.key === "ArrowLeft" ? "prev" : "next");
    });

    // Swipe right for the earlier day, left for the later one.
    let swipeStart = null;
    document.addEventListener("touchstart", (e) => {
      swipeStart = null;
      if (e.touches.length !== 1 || imageLightbox.open || dayNavEl.hidden) return;
      if (window.visualViewport?.scale > 1.01) return; // panning a zoomed page
      const { clientX: x, clientY: y } = e.touches[0];
      if (x < 24 || x > innerWidth - 24) return; // leave the browser's edge gestures alone
      swipeStart = { x, y, t: e.timeStamp };
    }, { passive: true });
    document.addEventListener("touchmove", (e) => {
      if (e.touches.length > 1) swipeStart = null;
    }, { passive: true });
    document.addEventListener("touchcancel", () => { swipeStart = null; });
    document.addEventListener("touchend", (e) => {
      if (!swipeStart) return;
      const dx = e.changedTouches[0].clientX - swipeStart.x;
      const dy = e.changedTouches[0].clientY - swipeStart.y;
      const quick = e.timeStamp - swipeStart.t < 600;
      swipeStart = null;
      if (quick && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) stepDay(dx > 0 ? "prev" : "next");
    }, { passive: true });

    // Warm visit: start downloading today's image before the render pipeline runs.
    function preloadTodayImage() {
      if (parseRoute().name !== "today") return;
      try {
        const cached = JSON.parse(lsGet(CACHE_KEY));
        const pinned = OVERRIDES[todayKey()] ? null : lsGet(PIN_PREFIX + todayKey());
        const list = cached?.blocks;
        if (cached?.v !== 2 || !Array.isArray(list) || !list.length) return;
        const block = pinned
          ? list.find((b) => String(b.id) === pinned)
          : pickFrom(list, todayKey());
        const url = block && blockImageUrl(block);
        if (url) new Image().src = url;
      } catch { /* ignore */ }
    }

    preloadTodayImage();
    pruneOldPins();
    scheduleMidnight();
    render({ animate: !hasPlayedArrival });
