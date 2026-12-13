/* Popup UI controller for ERP Smart Pricing Price Clipper v1.5.2. */
(function () {
  "use strict";

  const H = globalThis.ErpClipperHelpers;
  let currentState = null;
  let platformFilter = "";
  let matchedOnly = false;
  let liveRefreshTimer = null;
  let clearConfirmTimer = null;
  let tabIsScrolling = false;
  let dismissedRunnerAt = null;

  const els = {
    authStatusText: document.getElementById("authStatusText"),
    autoSyncToggle: document.getElementById("autoSyncToggle"),
    logoutBtn: document.getElementById("logoutBtn"),
    loginPanel: document.getElementById("loginPanel"),
    apiBaseUrlInput: document.getElementById("apiBaseUrlInput"),
    emailInput: document.getElementById("emailInput"),
    passwordInput: document.getElementById("passwordInput"),
    loginBtn: document.getElementById("loginBtn"),
    loginError: document.getElementById("loginError"),
    statCaptured: document.getElementById("statCaptured"),
    statSynced: document.getElementById("statSynced"),
    statPending: document.getElementById("statPending"),
    syncBanner: document.getElementById("syncBanner"),
    autoRunnerBar: document.getElementById("autoRunnerBar"),
    autoRunnerText: document.getElementById("autoRunnerText"),
    pauseAutoBtn: document.getElementById("pauseAutoBtn"),
    resumeAutoBtn: document.getElementById("resumeAutoBtn"),
    stopAutoBtn: document.getElementById("stopAutoBtn"),
    dismissAutoBtn: document.getElementById("dismissAutoBtn"),
    autoSettingsSummary: document.getElementById("autoSettingsSummary"),
    cfgMaxPages: document.getElementById("cfgMaxPages"),
    cfgDelaySec: document.getElementById("cfgDelaySec"),
    cfgPdpMode: document.getElementById("cfgPdpMode"),
    cfgConcurrency: document.getElementById("cfgConcurrency"),
    cfgTabStaggerSec: document.getElementById("cfgTabStaggerSec"),
    cfgMaxPdpPerPage: document.getElementById("cfgMaxPdpPerPage"),
    cfgOpenPdp: document.getElementById("cfgOpenPdp"),
    skuTabCount: document.getElementById("skuTabCount"),
    capturedTabCount: document.getElementById("capturedTabCount"),
    countAll: document.getElementById("countAll"),
    countShopee: document.getElementById("countShopee"),
    countTiktok: document.getElementById("countTiktok"),
    countLazada: document.getElementById("countLazada"),
    matchedOnlyPill: document.getElementById("matchedOnlyPill"),
    categoryFilter: document.getElementById("categoryFilter"),
    reloadSkusBtn: document.getElementById("reloadSkusBtn"),
    skuSearchInput: document.getElementById("skuSearchInput"),
    nextPlatformSelect: document.getElementById("nextPlatformSelect"),
    openNextSkuBtn: document.getElementById("openNextSkuBtn"),
    batchSkuCountSelect: document.getElementById("batchSkuCountSelect"),
    startSkuBatchBtn: document.getElementById("startSkuBatchBtn"),
    skuList: document.getElementById("skuList"),
    scanNowBtn: document.getElementById("scanNowBtn"),
    syncNowBtn: document.getElementById("syncNowBtn"),
    exportJsonBtn: document.getElementById("exportJsonBtn"),
    clearBtn: document.getElementById("clearBtn"),
    smoothScrollBtn: document.getElementById("smoothScrollBtn"),
    closePdpTabsBtn: document.getElementById("closePdpTabsBtn"),
    startAutoTabBtn: document.getElementById("startAutoTabBtn"),
    capturedList: document.getElementById("capturedList"),
  };

  function sendBg(payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
          return;
        }
        if (!resp || !resp.ok) {
          reject(new Error((resp && resp.error) || "Lỗi xử lý Extension"));
          return;
        }
        resolve(resp);
      });
    });
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderHeaderAndStats(state) {
    els.autoSyncToggle.checked = Boolean(state.autoSync);
    if (state.apiBaseUrl) {
      els.apiBaseUrlInput.value = state.apiBaseUrl;
    }

    if (state.token && state.user) {
      els.authStatusText.textContent = `Đã kết nối: ${state.user.email || "ERP"}`;
      els.loginPanel.classList.add("hidden");
      els.logoutBtn.classList.remove("hidden");
      els.loginError.classList.add("hidden");
    } else {
      els.authStatusText.textContent = state.sessionExpired
        ? "Phiên đã hết hạn — cần đăng nhập lại"
        : "Chưa đăng nhập ERP (chỉ lưu nội bộ)";
      els.loginPanel.classList.remove("hidden");
      els.logoutBtn.classList.add("hidden");
      if (state.sessionExpired) {
        els.loginError.textContent =
          "Phiên đăng nhập đã hết hạn. Bấm 'Kết nối & Tải 65 SKU gợi ý' để đăng nhập lại và tự đẩy tiếp dữ liệu chờ.";
        els.loginError.classList.remove("hidden");
      }
    }

    const values = Object.values(state.capturedMap || {});
    const keys = Object.keys(state.capturedMap || {});
    const synced = keys.filter((k) => Boolean(state.syncedKeys && state.syncedKeys[k])).length;
    const pending = keys.length - synced;
    const pruned = Number(state.prunedSyncedCount || 0);

    els.statCaptured.textContent = String(keys.length + pruned);
    els.statSynced.textContent = String(synced + pruned);
    els.statPending.textContent = String(pending);
    els.skuTabCount.textContent = String((state.erpSkus || []).length);
    els.capturedTabCount.textContent = String(keys.length);
    els.countAll.textContent = String(keys.length);
    els.countShopee.textContent = String(values.filter((v) => v.platform === "shopee").length);
    els.countTiktok.textContent = String(values.filter((v) => v.platform === "tiktok_shop").length);
    els.countLazada.textContent = String(values.filter((v) => v.platform === "lazada").length);
    els.syncNowBtn.disabled = !state.token || keys.length === 0;
    els.syncNowBtn.textContent = pending > 0 ? `Đẩy ERP (${pending})` : "Đồng bộ lại";
    els.exportJsonBtn.disabled = keys.length === 0;
    els.clearBtn.disabled = keys.length === 0;
    els.reloadSkusBtn.disabled = !state.token;
    const pdpTabCount = Object.keys(state.capturedPdpTabs || {}).length;
    if (els.closePdpTabsBtn) {
      els.closePdpTabsBtn.disabled = pdpTabCount === 0;
      els.closePdpTabsBtn.textContent = `Đóng tab SP xong (${pdpTabCount})`;
    }
    if (els.smoothScrollBtn) {
      els.smoothScrollBtn.textContent = tabIsScrolling ? "Dừng cuộn" : "Cuộn trang này";
    }

    const sum = state.lastSyncSummary;
    if (sum && (sum.error || sum.syncedCount > 0)) {
      els.syncBanner.classList.remove("hidden");
      if (sum.error) {
        els.syncBanner.classList.add("error");
        const isAuthErr = state.sessionExpired || /token|hết hạn|401/i.test(sum.error);
        els.syncBanner.innerHTML =
          `<span>Lỗi đồng bộ: ${escapeHtml(sum.error)}</span>` +
          (isAuthErr
            ? ' <button id="quickReloginBtn" class="btn btn-primary" style="margin-left:6px;padding:2px 8px;font-size:11px">Đăng nhập lại</button>'
            : "");
        const reloginBtn = document.getElementById("quickReloginBtn");
        if (reloginBtn) {
          reloginBtn.addEventListener("click", () => {
            els.loginPanel.classList.remove("hidden");
            els.loginBtn.click();
          });
        }
      } else {
        els.syncBanner.classList.remove("error");
        els.syncBanner.textContent =
          `Đồng bộ gần nhất: ${sum.syncedCount} sp (+${sum.rowsCreated} mới, ` +
          `${sum.rowsUpdated} cập nhật, +${sum.historyRowsCreated} lịch sử giá).`;
      }
    } else {
      els.syncBanner.classList.add("hidden");
    }
  }

  function populateCategories(skus) {
    const prev = els.categoryFilter.value;
    const cats = Array.from(
      new Set((skus || []).map((s) => s.categoryName).filter(Boolean))
    ).sort();
    els.categoryFilter.innerHTML = '<option value="">Tất cả danh mục</option>';
    for (const c of cats) {
      const opt = document.createElement("option");
      opt.value = c;
      opt.textContent = c;
      els.categoryFilter.appendChild(opt);
    }
    if (cats.includes(prev)) els.categoryFilter.value = prev;
  }

  function getFilteredSkus(state) {
    const skus = state.erpSkus || [];
    const cat = els.categoryFilter.value;
    const q = H.normalizeText(els.skuSearchInput.value);
    return skus.filter((s) => {
      if (cat && s.categoryName !== cat) return false;
      if (q) {
        const hay = H.normalizeText(`${s.skuCode} ${s.name} ${s.brand} ${s.modelCode}`);
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  async function openSkuSearch(sku, platform) {
    const kw = H.buildSmartKeyword(sku);
    const url = H.buildSearchUrl(platform, kw);
    if (!url) return;
    await sendBg({ type: "MARK_VISITED", skuCode: sku.skuCode, platform });
    currentState = (await sendBg({ type: "GET_STATE" })).state;
    renderSkuList(currentState);
    chrome.tabs.create({ url });
  }

  function renderSkuList(state) {
    const list = getFilteredSkus(state);
    if ((state.erpSkus || []).length === 0) {
      els.skuList.innerHTML =
        '<div class="empty">Đăng nhập ở trên để tải danh sách 65 SKU gợi ý từ ERP.</div>';
      return;
    }
    if (list.length === 0) {
      els.skuList.innerHTML = '<div class="empty">Không có SKU nào khớp bộ lọc.</div>';
      return;
    }

    const visitedMap = state.visitedSkus || {};
    const selectedPlat = els.nextPlatformSelect ? els.nextPlatformSelect.value : "shopee";
    const isRunnerBusy = Boolean(state.autoRunner && state.autoRunner.running);
    els.skuList.innerHTML = list
      .map((sku) => {
        const visited = new Set(visitedMap[sku.skuCode] || []);
        const kw = H.buildSmartKeyword(sku);
        const unmarkBtnHtml = visited.has(selectedPlat)
          ? `<button class="mini-btn mini-unmark" data-unmark-one="${escapeHtml(sku.skuCode)}" title="Bỏ dấu ✓ của riêng ${escapeHtml(sku.skuCode)} trên ${escapeHtml(selectedPlat.toUpperCase())}">↺</button>`
          : "";
        return `
          <div class="item-card" data-sku="${escapeHtml(sku.skuCode)}">
            <div class="item-head">
              <span class="sku-code">${escapeHtml(sku.skuCode)}</span>
              <div class="sku-head-right">
                <span class="sku-cat" title="${escapeHtml(sku.categoryName || "")}">${escapeHtml(sku.categoryName || "")}</span>
                ${unmarkBtnHtml}
                <button class="mini-btn mini-run-one" data-run-one="${escapeHtml(sku.skuCode)}" ${isRunnerBusy ? "disabled" : ""} title="Chỉ tự chạy riêng 1 SKU này trên ${escapeHtml(selectedPlat.toUpperCase())}">▶ 1 SKU</button>
                <button class="mini-btn mini-run" data-run-from="${escapeHtml(sku.skuCode)}" ${isRunnerBusy ? "disabled" : ""} title="Chạy loạt SKU từ mã này trở xuống (giữ nguyên tick các mã khác)">▶ Từ đây</button>
              </div>
            </div>
            <div class="item-title">${escapeHtml(sku.name)}</div>
            <div class="item-meta">
              <span>Từ khóa: <b>${escapeHtml(kw)}</b></span>
              <span>Giá ERP: <b>${escapeHtml(H.formatVnd(sku.currentPrice))}</b></span>
            </div>
            <div class="sku-actions">
              <button class="plat-btn ${visited.has("shopee") ? "visited" : ""}" data-plat="shopee">
                ${visited.has("shopee") ? "✓ " : ""}Shopee
              </button>
              <button class="plat-btn ${visited.has("tiktok_shop") ? "visited" : ""}" data-plat="tiktok_shop">
                ${visited.has("tiktok_shop") ? "✓ " : ""}TikTok
              </button>
              <button class="plat-btn ${visited.has("lazada") ? "visited" : ""}" data-plat="lazada">
                ${visited.has("lazada") ? "✓ " : ""}Lazada
              </button>
            </div>
          </div>
        `;
      })
      .join("");

    els.skuList.querySelectorAll(".plat-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const card = btn.closest(".item-card");
        const skuCode = card && card.getAttribute("data-sku");
        const plat = btn.getAttribute("data-plat");
        const sku = (state.erpSkus || []).find((s) => s.skuCode === skuCode);
        if (sku && plat) await openSkuSearch(sku, plat);
      });
    });

    els.skuList.querySelectorAll("[data-run-one]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!currentState) return;
        const oneCode = btn.getAttribute("data-run-one");
        const plat = els.nextPlatformSelect ? els.nextPlatformSelect.value : "shopee";
        if (!oneCode) return;
        dismissedRunnerAt = null;
        btn.disabled = true;
        try {
          const res = await sendBg({
            type: "START_AUTO_SKU_BATCH",
            platform: plat,
            skuCodes: [oneCode],
            autoConfig: collectAutoConfigPatch(),
          });
          renderAll(res.state);
        } catch (err) {
          showBannerMessage(err.message || "Không thể chạy SKU này.", true);
          if (currentState) renderAll(currentState);
        }
      });
    });

    els.skuList.querySelectorAll("[data-run-from]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!currentState) return;
        const fromCode = btn.getAttribute("data-run-from");
        const plat = els.nextPlatformSelect ? els.nextPlatformSelect.value : "shopee";
        const filtered = getFilteredSkus(currentState);
        const startIdx = filtered.findIndex((s) => s.skuCode === fromCode);
        if (startIdx < 0) return;
        const countLimit = Number(els.batchSkuCountSelect ? els.batchSkuCountSelect.value : 5);
        const picked =
          countLimit > 0 ? filtered.slice(startIdx, startIdx + countLimit) : filtered.slice(startIdx);
        if (picked.length === 0) return;
        const codes = picked.map((s) => s.skuCode);
        dismissedRunnerAt = null;
        btn.disabled = true;
        try {
          const res = await sendBg({
            type: "START_AUTO_SKU_BATCH",
            platform: plat,
            skuCodes: codes,
            autoConfig: collectAutoConfigPatch(),
          });
          renderAll(res.state);
        } catch (err) {
          showBannerMessage(err.message || "Không thể chạy từ SKU này.", true);
          if (currentState) renderAll(currentState);
        }
      });
    });

    els.skuList.querySelectorAll("[data-unmark-one]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!currentState) return;
        const oneCode = btn.getAttribute("data-unmark-one");
        const plat = els.nextPlatformSelect ? els.nextPlatformSelect.value : "shopee";
        if (!oneCode) return;
        const res = await sendBg({ type: "UNMARK_VISITED", skuCodes: [oneCode], platform: plat });
        renderAll(res.state);
        showBannerMessage(`Đã bỏ dấu ✓ của ${oneCode}.`, false);
      });
    });
  }

  function platformBadge(platform) {
    if (platform === "shopee") return '<span class="badge badge-shopee">SHOPEE</span>';
    if (platform === "lazada") return '<span class="badge badge-lazada">LAZADA</span>';
    return '<span class="badge badge-tiktok">TIKTOK</span>';
  }

  function renderCapturedList(state) {
    const entries = Object.entries(state.capturedMap || {})
      .map(([key, item]) => ({
        key,
        item,
        synced: Boolean(state.syncedKeys && state.syncedKeys[key]),
      }))
      .filter((entry) => (!platformFilter || entry.item.platform === platformFilter))
      .filter((entry) => (!matchedOnly || Boolean(entry.item.matchedSku)))
      .sort((a, b) =>
        String(b.item.capturedAtUtc || "").localeCompare(String(a.item.capturedAtUtc || ""))
      );

    if (entries.length === 0) {
      els.capturedList.innerHTML =
        '<div class="empty">Chưa có sản phẩm phù hợp. Hãy mở Shopee, TikTok Shop hoặc Lazada rồi cuộn xem tự nhiên!</div>';
      return;
    }

    els.capturedList.innerHTML = entries
      .slice(0, 150)
      .map(({ item, synced }) => {
        const rangeHtml =
          item.priceMaxVnd && item.priceMaxVnd > item.priceVnd
            ? ` – <b>${escapeHtml(H.formatVnd(item.priceMaxVnd))}</b>`
            : "";
        const origHtml =
          item.originalPriceVnd && item.originalPriceVnd > item.priceVnd
            ? ` <s>${escapeHtml(H.formatVnd(item.originalPriceVnd))}</s>`
            : "";
        const fakeWarn =
          item.originalPriceVnd && item.originalPriceVnd >= item.priceVnd * 2
            ? '<span class="badge badge-warn">Sale ảo ≥50%</span>'
            : "";
        const variantHtml = item.variantName
          ? `<span class="badge badge-variant">${escapeHtml(item.variantName)}</span>`
          : item.hasVariants
            ? '<span class="badge badge-variant">Nhiều phân loại</span>'
            : "";
        const matchHtml = item.matchedSku
          ? `<span class="sku-code">→ ${escapeHtml(item.matchedSku.skuCode)}</span>`
          : "";
        const srcTag = `<span class="badge badge-src">${escapeHtml((item.captureSource || "dom").toUpperCase())}</span>`;

        const titleHtml = item.url
          ? `<a class="item-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">${escapeHtml(item.name)}</a>`
          : escapeHtml(item.name);

        const statsParts = [];
        if (typeof item.sold === "number") statsParts.push(`Đã bán ${item.sold.toLocaleString("vi-VN")}`);
        if (typeof item.ratingStar === "number") statsParts.push(`★ ${item.ratingStar}`);
        const statsHtml = statsParts.join(" • ");

        const shopStar = typeof item.shopRating === "number" ? ` • ★ ${item.shopRating}` : "";
        const shopHtml = item.shopName
          ? `🏪 ${escapeHtml(item.shopName)}${escapeHtml(shopStar)}`
          : `ID: ${escapeHtml(item.itemId)}${escapeHtml(shopStar)}`;
        const openLinkHtml = item.url
          ? `<a class="ext-link" href="${escapeHtml(item.url)}" target="_blank" rel="noopener">Mở SP ↗</a>`
          : "";

        return `
          <div class="item-card">
            <div class="item-head">
              <div class="head-tags">${platformBadge(item.platform)}${srcTag}${matchHtml}${variantHtml}${fakeWarn}</div>
              <span class="badge ${synced ? "badge-synced" : "badge-pending"}">
                ${synced ? "Đã đẩy" : "Chờ đẩy"}
              </span>
            </div>
            <div class="item-title">${titleHtml}</div>
            <div class="item-meta">
              <span><b>${escapeHtml(H.formatVnd(item.priceVnd))}</b>${rangeHtml}${origHtml}</span>
              <span>${escapeHtml(statsHtml)}</span>
            </div>
            <div class="item-submeta">
              <span>${shopHtml}</span>
              ${openLinkHtml}
            </div>
          </div>
        `;
      })
      .join("");
  }

  function syncAutoConfigUI(state) {
    const cfg = state.autoConfig || {};
    const setIfIdle = (el, val) => {
      if (el && document.activeElement !== el) el.value = String(val);
    };
    setIfIdle(els.cfgMaxPages, cfg.maxPages ?? 2);
    setIfIdle(els.cfgDelaySec, cfg.delaySec ?? 3.5);
    setIfIdle(els.cfgPdpMode, cfg.pdpMode || "smart");
    setIfIdle(els.cfgConcurrency, cfg.concurrency ?? 2);
    setIfIdle(els.cfgTabStaggerSec, cfg.tabStaggerSec ?? 1.5);
    setIfIdle(els.cfgMaxPdpPerPage, cfg.maxPdpPerPage ?? 20);
    setIfIdle(els.batchSkuCountSelect, cfg.batchSkuCount ?? 5);
    if (els.cfgOpenPdp && document.activeElement !== els.cfgOpenPdp) {
      els.cfgOpenPdp.checked = cfg.openPdp !== false;
    }
    if (els.autoSettingsSummary) {
      const pdpText =
        cfg.openPdp === false
          ? "không mở SP"
          : cfg.pdpMode === "all"
            ? "tất cả SP"
            : "SP thông minh";
      els.autoSettingsSummary.textContent =
        `Cấu hình tự động (${cfg.maxPages ?? 2} trang · giãn tab ${cfg.tabStaggerSec ?? 1.5}s · ${pdpText})`;
    }
  }

  function renderAutoRunner(state) {
    const runner = state.autoRunner || {};
    const isRunning = Boolean(runner.running);
    const canResume =
      !isRunning &&
      Boolean(state.resumeContext && state.resumeContext.mode) &&
      (runner.phase === "paused" || runner.phase === "paused_challenge");

    if (els.startAutoTabBtn) els.startAutoTabBtn.disabled = isRunning;
    if (els.startSkuBatchBtn) {
      els.startSkuBatchBtn.disabled = isRunning || (state.erpSkus || []).length === 0;
    }

    if (!els.autoRunnerBar || !els.autoRunnerText) return;
    const hasStatus = isRunning || (runner.phase && runner.phase !== "idle");
    if (!hasStatus || (!isRunning && dismissedRunnerAt && runner.updatedAt === dismissedRunnerAt)) {
      els.autoRunnerBar.classList.add("hidden");
      return;
    }

    els.autoRunnerBar.classList.remove("hidden", "running", "done", "error", "stopped", "paused");
    if (isRunning) {
      els.autoRunnerBar.classList.add("running");
      if (els.pauseAutoBtn) els.pauseAutoBtn.classList.remove("hidden");
      if (els.resumeAutoBtn) els.resumeAutoBtn.classList.add("hidden");
      els.stopAutoBtn.textContent = "Dừng";
      els.stopAutoBtn.classList.remove("hidden");
      els.dismissAutoBtn.classList.add("hidden");
    } else if (canResume) {
      if (els.pauseAutoBtn) els.pauseAutoBtn.classList.add("hidden");
      if (els.resumeAutoBtn) els.resumeAutoBtn.classList.remove("hidden");
      els.stopAutoBtn.textContent = "Hủy";
      els.stopAutoBtn.classList.remove("hidden");
      els.dismissAutoBtn.classList.add("hidden");
      els.autoRunnerBar.classList.add(runner.phase === "paused_challenge" ? "error" : "paused");
    } else {
      if (els.pauseAutoBtn) els.pauseAutoBtn.classList.add("hidden");
      if (els.resumeAutoBtn) els.resumeAutoBtn.classList.add("hidden");
      els.stopAutoBtn.classList.add("hidden");
      els.dismissAutoBtn.classList.remove("hidden");
      if (runner.phase === "paused_challenge" || runner.phase === "error" || runner.error) {
        els.autoRunnerBar.classList.add("error");
      } else if (runner.phase === "stopped") {
        els.autoRunnerBar.classList.add("stopped");
      } else {
        els.autoRunnerBar.classList.add("done");
      }
    }

    const parts = [];
    if (runner.skuTotal > 1) {
      parts.push(`SKU ${runner.skuIndex}/${runner.skuTotal}`);
    }
    if (runner.currentPage > 0 && runner.maxPages > 0) {
      parts.push(`Trang ${runner.currentPage}/${runner.maxPages}`);
    }
    if (runner.pdpTotal > 0) {
      parts.push(`SP ${runner.pdpDone}/${runner.pdpTotal}`);
    }
    if (runner.tabsClosed > 0) {
      parts.push(`Đóng ${runner.tabsClosed} tab`);
    }
    const header = parts.length > 0 ? `[${parts.join(" · ")}] ` : "";
    const bodyText = runner.error || runner.message || "Đang xử lý tự động...";
    els.autoRunnerText.textContent = `${header}${bodyText}`;
  }

  function renderAll(state) {
    currentState = state;
    renderHeaderAndStats(state);
    syncAutoConfigUI(state);
    renderAutoRunner(state);
    populateCategories(state.erpSkus || []);
    renderSkuList(state);
    renderCapturedList(state);
  }

  async function refresh() {
    const res = await sendBg({ type: "GET_STATE" });
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (tab && tab.id) {
        chrome.tabs.sendMessage(tab.id, { type: "GET_SCROLL_STATUS" }, (stResp) => {
          tabIsScrolling = Boolean(!chrome.runtime.lastError && stResp && stResp.scrolling);
          renderAll(res.state);
        });
      } else {
        renderAll(res.state);
      }
    });
  }

  function scheduleLiveRefresh() {
    window.clearTimeout(liveRefreshTimer);
    liveRefreshTimer = window.setTimeout(() => {
      refresh().catch(() => {});
    }, 150);
  }

  function showBannerMessage(text, isError = false) {
    els.syncBanner.classList.remove("hidden");
    els.syncBanner.classList.toggle("error", Boolean(isError));
    els.syncBanner.textContent = text;
  }

  chrome.storage.onChanged.addListener((_changes, area) => {
    if (area === "local") {
      scheduleLiveRefresh();
    }
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.getAttribute("data-tab") === "skus" ? "tabSkus" : "tabCaptured";
      document.getElementById(target).classList.add("active");
    });
  });

  document.querySelectorAll(".pill[data-platform]").forEach((pill) => {
    pill.addEventListener("click", () => {
      document.querySelectorAll(".pill[data-platform]").forEach((p) => p.classList.remove("active"));
      pill.classList.add("active");
      platformFilter = pill.getAttribute("data-platform") || "";
      if (currentState) renderCapturedList(currentState);
    });
  });

  els.matchedOnlyPill.addEventListener("click", () => {
    matchedOnly = !matchedOnly;
    els.matchedOnlyPill.classList.toggle("active", matchedOnly);
    if (currentState) renderCapturedList(currentState);
  });

  els.loginBtn.addEventListener("click", async () => {
    els.loginError.classList.add("hidden");
    els.loginBtn.disabled = true;
    try {
      const res = await sendBg({
        type: "LOGIN",
        apiBaseUrl: els.apiBaseUrlInput.value.trim(),
        email: els.emailInput.value.trim(),
        password: els.passwordInput.value,
      });
      renderAll(res.state);
    } catch (err) {
      els.loginError.textContent = err.message;
      els.loginError.classList.remove("hidden");
    } finally {
      els.loginBtn.disabled = false;
    }
  });

  els.logoutBtn.addEventListener("click", async () => {
    const res = await sendBg({ type: "LOGOUT" });
    renderAll(res.state);
  });

  els.autoSyncToggle.addEventListener("change", async () => {
    const res = await sendBg({ type: "SET_CONFIG", autoSync: els.autoSyncToggle.checked });
    renderAll(res.state);
  });

  els.reloadSkusBtn.addEventListener("click", async () => {
    els.reloadSkusBtn.disabled = true;
    try {
      const res = await sendBg({ type: "LOAD_SKUS" });
      renderAll(res.state);
    } catch (err) {
      els.syncBanner.classList.remove("hidden");
      els.syncBanner.classList.add("error");
      els.syncBanner.textContent = err.message;
    } finally {
      els.reloadSkusBtn.disabled = false;
    }
  });

  els.categoryFilter.addEventListener("change", () => {
    if (currentState) renderSkuList(currentState);
  });
  els.skuSearchInput.addEventListener("input", () => {
    if (currentState) renderSkuList(currentState);
  });
  if (els.nextPlatformSelect) {
    els.nextPlatformSelect.addEventListener("change", () => {
      if (currentState) renderSkuList(currentState);
    });
  }

  els.openNextSkuBtn.addEventListener("click", async () => {
    if (!currentState) return;
    const plat = els.nextPlatformSelect.value;
    const visitedMap = currentState.visitedSkus || {};
    const list = getFilteredSkus(currentState);
    const nextSku =
      list.find((s) => !(visitedMap[s.skuCode] || []).includes(plat)) || list[0];
    if (nextSku) await openSkuSearch(nextSku, plat);
  });

  els.scanNowBtn.addEventListener("click", () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) {
        showBannerMessage("Không tìm thấy tab đang mở.", true);
        return;
      }
      chrome.tabs.sendMessage(tab.id, { type: "SCAN_NOW" }, (resp) => {
        if (chrome.runtime.lastError) {
          showBannerMessage(
            "Tab hiện tại chưa sẵn sàng quét — mở Shopee/Lazada/TikTok Shop hoặc bấm F5 tải lại tab.",
            true
          );
          return;
        }
        const cnt = resp && typeof resp.count === "number" ? resp.count : 0;
        showBannerMessage(
          cnt > 0
            ? `Đã quét tab hiện tại (+${cnt} mục).`
            : "Đã quét tab hiện tại (không có dữ liệu mới).",
          false
        );
        window.setTimeout(() => refresh().catch(() => {}), 350);
      });
    });
  });

  els.syncNowBtn.addEventListener("click", async () => {
    els.syncNowBtn.disabled = true;
    try {
      const hasPending = Object.keys(currentState?.capturedMap || {}).some(
        (k) => !(currentState?.syncedKeys && currentState.syncedKeys[k])
      );
      const res = await sendBg({ type: hasPending ? "SYNC_NOW" : "FORCE_RESYNC_ALL" });
      renderAll(res.state);
    } catch (err) {
      els.syncBanner.classList.remove("hidden");
      els.syncBanner.classList.add("error");
      els.syncBanner.textContent = err.message;
    } finally {
      els.syncNowBtn.disabled = false;
    }
  });

  els.exportJsonBtn.addEventListener("click", async () => {
    const res = await sendBg({ type: "EXPORT_DATA" });
    const blob = new Blob([JSON.stringify(res.bundle, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const ts = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 16);
    const a = document.createElement("a");
    a.href = url;
    a.download = `erp-extension-capture-${ts}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  function resetClearConfirm() {
    window.clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
    delete els.clearBtn.dataset.confirming;
    els.clearBtn.classList.remove("confirming");
    els.clearBtn.textContent = "Xóa";
  }

  els.clearBtn.addEventListener("click", async () => {
    if (els.clearBtn.dataset.confirming !== "1") {
      els.clearBtn.dataset.confirming = "1";
      els.clearBtn.classList.add("confirming");
      els.clearBtn.textContent = "Xác nhận?";
      window.clearTimeout(clearConfirmTimer);
      clearConfirmTimer = window.setTimeout(resetClearConfirm, 3000);
      return;
    }
    resetClearConfirm();
    const res = await sendBg({ type: "CLEAR_CAPTURED" });
    renderAll(res.state);
  });

  if (els.smoothScrollBtn) {
    els.smoothScrollBtn.addEventListener("click", () => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs && tabs[0];
        if (!tab || !tab.id) {
          showBannerMessage("Không tìm thấy tab đang mở.", true);
          return;
        }
        const msgType = tabIsScrolling ? "SMOOTH_SCROLL_STOP" : "SMOOTH_SCROLL_START";
        chrome.tabs.sendMessage(tab.id, { type: msgType }, (resp) => {
          if (chrome.runtime.lastError) {
            showBannerMessage(
              "Chỉ cuộn tự động được trên tab Shopee/Lazada/TikTok Shop đang mở (hãy F5 nếu vừa nạp lại Extension).",
              true
            );
            return;
          }
          tabIsScrolling = Boolean(resp && resp.scrolling);
          els.smoothScrollBtn.textContent = tabIsScrolling ? "Dừng cuộn" : "Cuộn trang này";
          showBannerMessage(
            tabIsScrolling
              ? "Đang cuộn mượt trang hiện tại — chạm chuột/phím là dừng ngay."
              : "Đã dừng cuộn trang hiện tại.",
            false
          );
        });
      });
    });
  }

  if (els.closePdpTabsBtn) {
    els.closePdpTabsBtn.addEventListener("click", async () => {
      els.closePdpTabsBtn.disabled = true;
      try {
        const res = await sendBg({ type: "CLOSE_CAPTURED_PDP_TABS" });
        renderAll(res.state);
        showBannerMessage(
          res.closedCount > 0
            ? `Đã đóng ${res.closedCount} tab sản phẩm đã bắt xong dữ liệu.`
            : "Không có tab sản phẩm nền nào đang mở để đóng.",
          false
        );
      } catch (err) {
        showBannerMessage(err.message || "Lỗi đóng tab sản phẩm.", true);
      }
    });
  }

  function collectAutoConfigPatch() {
    return {
      maxPages: Number(els.cfgMaxPages ? els.cfgMaxPages.value : 2),
      delaySec: Number(els.cfgDelaySec ? els.cfgDelaySec.value : 3.5),
      tabStaggerSec: Number(els.cfgTabStaggerSec ? els.cfgTabStaggerSec.value : 1.5),
      pdpMode: els.cfgPdpMode ? els.cfgPdpMode.value : "smart",
      concurrency: Number(els.cfgConcurrency ? els.cfgConcurrency.value : 2),
      maxPdpPerPage: Number(els.cfgMaxPdpPerPage ? els.cfgMaxPdpPerPage.value : 20),
      openPdp: els.cfgOpenPdp ? els.cfgOpenPdp.checked : true,
      batchSkuCount: Number(els.batchSkuCountSelect ? els.batchSkuCountSelect.value : 5),
    };
  }

  [
    els.cfgMaxPages,
    els.cfgDelaySec,
    els.cfgTabStaggerSec,
    els.cfgPdpMode,
    els.cfgConcurrency,
    els.cfgMaxPdpPerPage,
    els.cfgOpenPdp,
    els.batchSkuCountSelect,
  ].forEach((inputEl) => {
    if (!inputEl) return;
    inputEl.addEventListener("change", async () => {
      try {
        const res = await sendBg({
          type: "SET_AUTO_CONFIG",
          autoConfig: collectAutoConfigPatch(),
        });
        renderAll(res.state);
      } catch (_) {}
    });
  });

  if (els.startAutoTabBtn) {
    els.startAutoTabBtn.addEventListener("click", async () => {
      dismissedRunnerAt = null;
      els.startAutoTabBtn.disabled = true;
      try {
        const res = await sendBg({
          type: "START_AUTO_CURRENT_TAB",
          autoConfig: collectAutoConfigPatch(),
        });
        renderAll(res.state);
      } catch (err) {
        showBannerMessage(err.message || "Không thể bắt đầu tự chạy tab này.", true);
        if (currentState) renderAll(currentState);
      }
    });
  }

  if (els.startSkuBatchBtn) {
    els.startSkuBatchBtn.addEventListener("click", async () => {
      if (!currentState) return;
      dismissedRunnerAt = null;
      const plat = els.nextPlatformSelect ? els.nextPlatformSelect.value : "shopee";
      const visitedMap = currentState.visitedSkus || {};
      const filteredUnvisited = getFilteredSkus(currentState).filter(
        (s) => !(visitedMap[s.skuCode] || []).includes(plat)
      );
      const countLimit = Number(els.batchSkuCountSelect ? els.batchSkuCountSelect.value : 5);
      const picked =
        countLimit > 0 ? filteredUnvisited.slice(0, countLimit) : filteredUnvisited;
      if (picked.length === 0) {
        showBannerMessage(
          `Tất cả SKU trong bộ lọc hiện tại đã duyệt trên ${plat.toUpperCase()} rồi.`,
          true
        );
        return;
      }
      els.startSkuBatchBtn.disabled = true;
      try {
        const res = await sendBg({
          type: "START_AUTO_SKU_BATCH",
          platform: plat,
          skuCodes: picked.map((s) => s.skuCode),
          autoConfig: collectAutoConfigPatch(),
        });
        renderAll(res.state);
      } catch (err) {
        showBannerMessage(err.message || "Không thể chạy loạt SKU tự động.", true);
        if (currentState) renderAll(currentState);
      }
    });
  }

  if (els.pauseAutoBtn) {
    els.pauseAutoBtn.addEventListener("click", async () => {
      els.pauseAutoBtn.disabled = true;
      try {
        const res = await sendBg({ type: "PAUSE_AUTO_RUNNER" });
        renderAll(res.state);
      } catch (err) {
        showBannerMessage(err.message || "Không thể tạm dừng.", true);
      } finally {
        els.pauseAutoBtn.disabled = false;
      }
    });
  }

  if (els.resumeAutoBtn) {
    els.resumeAutoBtn.addEventListener("click", async () => {
      dismissedRunnerAt = null;
      els.resumeAutoBtn.disabled = true;
      try {
        const res = await sendBg({
          type: "RESUME_AUTO_RUNNER",
          autoConfig: collectAutoConfigPatch(),
        });
        renderAll(res.state);
      } catch (err) {
        showBannerMessage(err.message || "Không thể tiếp tục phiên tự chạy.", true);
      } finally {
        els.resumeAutoBtn.disabled = false;
      }
    });
  }

  if (els.stopAutoBtn) {
    els.stopAutoBtn.addEventListener("click", async () => {
      els.stopAutoBtn.disabled = true;
      try {
        const res = await sendBg({ type: "STOP_AUTO_RUNNER" });
        renderAll(res.state);
      } finally {
        els.stopAutoBtn.disabled = false;
      }
    });
  }

  if (els.dismissAutoBtn) {
    els.dismissAutoBtn.addEventListener("click", () => {
      dismissedRunnerAt = (currentState && currentState.autoRunner && currentState.autoRunner.updatedAt) || "dismissed";
      if (els.autoRunnerBar) els.autoRunnerBar.classList.add("hidden");
    });
  }

  refresh().catch(() => {});
})();
