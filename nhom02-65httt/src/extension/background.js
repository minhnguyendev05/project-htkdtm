/* MV3 service worker: state store, SKU suggestion cache, smart merge, and ERP ingest sync. */
importScripts("helpers.js");

const H = globalThis.ErpClipperHelpers;

const DEFAULT_STATE = {
  apiBaseUrl: "http://localhost:8000/api/v1",
  token: null,
  user: null,
  sessionExpired: false,
  erpSkus: [],
  capturedMap: {},
  syncedKeys: {},
  visitedSkus: {},
  capturedPdpTabs: {},
  pdpVisitedIds: {},
  prunedSyncedCount: 0,
  resumeContext: null,
  autoSync: true,
  lastSyncSummary: null,
  autoConfig: {
    maxPages: 2,
    openPdp: true,
    pdpMode: "smart",
    delaySec: 3.5,
    tabStaggerSec: 1.5,
    concurrency: 2,
    maxPdpPerPage: 20,
    batchSkuCount: 5,
  },
  autoRunner: {
    running: false,
    mode: null,
    phase: "idle",
    skuCode: "",
    skuIndex: 0,
    skuTotal: 0,
    currentPage: 0,
    maxPages: 0,
    pdpDone: 0,
    pdpTotal: 0,
    tabsClosed: 0,
    message: "",
    error: null,
    updatedAt: null,
  },
};

function normalizeAutoConfig(raw) {
  const base = DEFAULT_STATE.autoConfig;
  const src = raw && typeof raw === "object" ? raw : {};
  const clamp = (val, min, max, fallback) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    maxPages: Math.round(clamp(src.maxPages, 1, 30, base.maxPages)),
    openPdp: src.openPdp === undefined ? base.openPdp : Boolean(src.openPdp),
    pdpMode: src.pdpMode === "all" ? "all" : "smart",
    delaySec: Math.round(clamp(src.delaySec, 0.5, 30, base.delaySec) * 10) / 10,
    tabStaggerSec: Math.round(clamp(src.tabStaggerSec, 0, 15, base.tabStaggerSec) * 10) / 10,
    concurrency: Math.round(clamp(src.concurrency, 1, 10, base.concurrency)),
    maxPdpPerPage: Math.round(clamp(src.maxPdpPerPage, 1, 100, base.maxPdpPerPage)),
    batchSkuCount: Math.round(clamp(src.batchSkuCount, 0, 100, base.batchSkuCount)),
  };
}

function mergeRunnerCfg(baseCfg, override) {
  const clean = normalizeAutoConfig({ ...baseCfg, ...(override || {}) });
  if (override && typeof override === "object") {
    for (const k of [
      "_pdpTimeoutMs",
      "_pdpApiGraceMs",
      "_pdpDomGraceMs",
      "_postNavWaitMs",
      "_reloadDelayMs",
      "_emptyRetryMs",
      "_tabStaggerMs",
      "_scrollOptions",
    ]) {
      if (override[k] !== undefined) clean[k] = override[k];
    }
  }
  return clean;
}

function isChallengeOrLoginUrl(urlStr) {
  return /(\/verify\/|\/captcha|\/buyer\/login|\/punish|x5secdata|login\?next=)/i.test(
    String(urlStr || "")
  );
}

function isSupportedMarketplaceUrl(urlStr) {
  try {
    const u = new URL(String(urlStr || ""));
    if (u.protocol !== "https:") return false;
    return Boolean(H.detectPlatformFromHost(u.hostname));
  } catch (_) {
    return false;
  }
}

function isPdpUrl(urlStr) {
  const s = String(urlStr || "");
  if (!s.startsWith("https://")) return false;
  if (/shopee\.vn\/.*(?:-i\.\d+\.\d+|product\/\d+\/\d+)/i.test(s)) return true;
  if (/lazada\.vn\/products\/.*-i\d+.*\.html/i.test(s)) return true;
  if (/tiktok\.com\/(?:view\/)?product\/\d{8,}/i.test(s)) return true;
  return false;
}

let autoSyncTimer = null;
let storageQueue = Promise.resolve();
let activeSyncPromise = null;
let resyncRequested = false;

let activeRunnerPromise = null;
let runnerStopRequested = false;
let runnerPauseRequested = false;
let activeSearchTabId = null;
const pdpWaiters = new Map();

function isRunnerInterrupted() {
  return runnerStopRequested || runnerPauseRequested;
}

function interruptOutcome(extra = {}) {
  if (runnerPauseRequested && !runnerStopRequested) {
    return { paused: true, ...extra };
  }
  return { stopped: true, ...extra };
}

function enqueueMutation(fn) {
  const next = storageQueue.then(fn, fn);
  storageQueue = next.catch(() => {});
  return next;
}

async function getState() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_STATE));
  return {
    ...DEFAULT_STATE,
    ...stored,
    autoConfig: normalizeAutoConfig(stored.autoConfig),
    autoRunner: { ...DEFAULT_STATE.autoRunner, ...(stored.autoRunner || {}) },
  };
}

function pruneSyncedEntries(capturedMap, syncedKeys, keepSyncedMax = 2000) {
  const srcCaptured = capturedMap || {};
  const srcSynced = syncedKeys || {};
  const syncedEntryKeys = Object.keys(srcCaptured).filter((k) => Boolean(srcSynced[k]));
  if (syncedEntryKeys.length <= keepSyncedMax) {
    return { capturedMap: srcCaptured, syncedKeys: srcSynced, pruned: 0 };
  }
  syncedEntryKeys.sort((a, b) => {
    const ta = String((srcCaptured[a] && srcCaptured[a].capturedAtUtc) || srcSynced[a] || "");
    const tb = String((srcCaptured[b] && srcCaptured[b].capturedAtUtc) || srcSynced[b] || "");
    return ta.localeCompare(tb);
  });
  const dropCount = syncedEntryKeys.length - keepSyncedMax;
  const nextCaptured = { ...srcCaptured };
  const nextSynced = { ...srcSynced };
  for (let i = 0; i < dropCount; i++) {
    const k = syncedEntryKeys[i];
    delete nextCaptured[k];
    delete nextSynced[k];
  }
  return { capturedMap: nextCaptured, syncedKeys: nextSynced, pruned: dropCount };
}

async function saveState(patch) {
  try {
    await chrome.storage.local.set(patch);
  } catch (err) {
    const msg = String((err && err.message) || err || "");
    if (!/quota|kQuotaBytes/i.test(msg)) throw err;
    const cur = await getState();
    const mergedCaptured = patch.capturedMap !== undefined ? patch.capturedMap : cur.capturedMap;
    const mergedSynced = patch.syncedKeys !== undefined ? patch.syncedKeys : cur.syncedKeys;
    const prevPruned =
      patch.prunedSyncedCount !== undefined ? patch.prunedSyncedCount : cur.prunedSyncedCount || 0;
    const trimmed = pruneSyncedEntries(mergedCaptured, mergedSynced, 400);
    await chrome.storage.local.set({
      ...patch,
      capturedMap: trimmed.capturedMap,
      syncedKeys: trimmed.syncedKeys,
      prunedSyncedCount: prevPruned + trimmed.pruned,
    });
  }
  await updateBadge();
}

async function updateBadge() {
  const state = await getState();
  const keys = Object.keys(state.capturedMap || {});
  const unsyncedCount = keys.filter((k) => !state.syncedKeys[k]).length;
  const totalCount = keys.length;

  if (totalCount === 0) {
    await chrome.action.setBadgeText({ text: "" });
    return;
  }
  const text = unsyncedCount > 0 ? String(unsyncedCount) : String(totalCount);
  await chrome.action.setBadgeText({ text: text.length > 4 ? "99+" : text });
  await chrome.action.setBadgeBackgroundColor({
    color: unsyncedCount > 0 ? "#d97706" : "#0f766e",
  });
}

async function apiRequest(apiBaseUrl, path, { method = "GET", token = null, body = null } = {}) {
  const base = String(apiBaseUrl || DEFAULT_STATE.apiBaseUrl).replace(/\/+$/, "");
  const headers = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;

  const resp = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await resp.json();
  } catch (_) {
    data = null;
  }
  if (!resp.ok) {
    const msg =
      (data && (data.detail || (data.error && data.error.message) || data.message)) ||
      `HTTP ${resp.status}`;
    const err = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    err.status = resp.status;
    throw err;
  }
  return data;
}

async function loginToErp({ apiBaseUrl, email, password }) {
  const res = await apiRequest(apiBaseUrl, "/auth/login", {
    method: "POST",
    body: { email, password },
  });
  const loginData = res && res.data ? res.data : {};
  if (!loginData.token) {
    throw new Error("Không nhận được token đăng nhập từ ERP.");
  }
  await enqueueMutation(() =>
    saveState({
      apiBaseUrl: String(apiBaseUrl || DEFAULT_STATE.apiBaseUrl).replace(/\/+$/, ""),
      token: loginData.token,
      user: loginData.user || { email },
      sessionExpired: false,
      lastSyncSummary: null,
    })
  );
  const skus = await loadErpSkus();
  const afterLogin = await getState();
  const hasPending = Object.keys(afterLogin.capturedMap || {}).some(
    (k) => !(afterLogin.syncedKeys && afterLogin.syncedKeys[k])
  );
  if (afterLogin.autoSync && hasPending) {
    await syncUnsyncedItems(false).catch(() => {});
  }
  return skus;
}

async function handleAuthError(err) {
  if (err && err.status === 401) {
    await enqueueMutation(() =>
      saveState({
        token: null,
        user: null,
        sessionExpired: true,
      })
    );
  }
}

async function loadErpSkus() {
  const state = await getState();
  if (!state.token) {
    throw new Error("Cần đăng nhập ERP trước khi tải danh sách SKU.");
  }
  let res;
  try {
    res = await apiRequest(state.apiBaseUrl, "/products?page=1&pageSize=100", {
      token: state.token,
    });
  } catch (err) {
    await handleAuthError(err);
    throw err;
  }
  const skus = Array.isArray(res && res.data) ? res.data : [];
  await enqueueMutation(async () => {
    const fresh = await getState();
    const capturedMap = recomputeMatchesOnMap(fresh.capturedMap || {}, skus);
    await saveState({ erpSkus: skus, capturedMap });
  });
  return skus;
}

function recomputeMatchesOnMap(capturedMap, erpSkus) {
  const next = {};
  for (const [k, item] of Object.entries(capturedMap || {})) {
    next[k] = {
      ...item,
      matchedSku: H.guessMatchedSku(item.name, erpSkus, item.priceVnd),
    };
  }
  return next;
}

function isBetterShopName(incoming, existing) {
  if (!incoming) return false;
  if (!existing) return true;
  if (existing.startsWith("Shopee (") && !incoming.startsWith("Shopee (")) return true;
  return incoming.length > existing.length && existing.toUpperCase() === existing;
}

function mergeCapturedRecord(existing, clean, matched, hasSkus = false) {
  const preferIncomingApi = clean.captureSource === "api" && existing.captureSource !== "api";
  const ratingZero = Boolean(
    clean.ratingZeroConfirmed ||
      (existing.ratingZeroConfirmed && clean.ratingStar === undefined)
  );
  const merged = {
    ...existing,
    ...(preferIncomingApi ? clean : {}),
    priceVnd: clean.priceVnd || existing.priceVnd,
    priceMaxVnd: clean.priceMaxVnd ?? existing.priceMaxVnd,
    originalPriceVnd: clean.originalPriceVnd ?? existing.originalPriceVnd,
    hasVariants: Boolean(clean.hasVariants || existing.hasVariants),
    variantName: clean.variantName || existing.variantName,
    sold: clean.sold !== undefined ? clean.sold : existing.sold,
    ratingStar: ratingZero
      ? undefined
      : clean.ratingStar !== undefined
        ? clean.ratingStar
        : existing.ratingStar,
    ratingZeroConfirmed: ratingZero || undefined,
    shopRating: clean.shopRating !== undefined ? clean.shopRating : existing.shopRating,
    shopName: isBetterShopName(clean.shopName, existing.shopName)
      ? clean.shopName
      : existing.shopName,
    brand: clean.brand || existing.brand,
    url: clean.url || existing.url,
    captureSource: preferIncomingApi ? clean.captureSource : existing.captureSource,
    matchedSku: hasSkus ? matched : existing.matchedSku,
  };

  const changed =
    merged.priceVnd !== existing.priceVnd ||
    merged.originalPriceVnd !== existing.originalPriceVnd ||
    merged.sold !== existing.sold ||
    merged.ratingStar !== existing.ratingStar ||
    Boolean(merged.ratingZeroConfirmed) !== Boolean(existing.ratingZeroConfirmed) ||
    merged.shopRating !== existing.shopRating ||
    merged.shopName !== existing.shopName ||
    merged.brand !== existing.brand;

  if (changed) {
    merged.capturedAtUtc = clean.capturedAtUtc || new Date().toISOString();
  } else {
    merged.capturedAtUtc = existing.capturedAtUtc;
  }
  return { merged, changed };
}

async function ingestCapturedItems(incomingItems) {
  const outcome = await enqueueMutation(async () => {
    const state = await getState();
    const capturedMap = { ...(state.capturedMap || {}) };
    const syncedKeys = { ...(state.syncedKeys || {}) };
    const erpSkus = state.erpSkus || [];
    const hasSkus = erpSkus.length > 0;

    let addedCount = 0;
    let updatedCount = 0;

    for (const raw of incomingItems || []) {
      const clean = H.sanitizeCapturedItem(raw);
      if (!clean) continue;

      // Inherit parent listing metadata into variant entries when missing
      const baseItemId = String(clean.itemId).split("_v")[0];
      if (clean.itemId !== baseItemId) {
        const parent = capturedMap[`${clean.platform}:${baseItemId}`];
        if (parent) {
          if (clean.sold === undefined && parent.sold !== undefined) clean.sold = parent.sold;
          if (clean.shopRating === undefined && parent.shopRating !== undefined) {
            clean.shopRating = parent.shopRating;
          }
          if (isBetterShopName(parent.shopName, clean.shopName)) {
            clean.shopName = parent.shopName;
          }
          if (!clean.brand && parent.brand) clean.brand = parent.brand;
          if (clean.ratingZeroConfirmed === undefined && parent.ratingZeroConfirmed) {
            clean.ratingZeroConfirmed = true;
            clean.ratingStar = undefined;
          } else if (
            !clean.ratingZeroConfirmed &&
            clean.ratingStar === undefined &&
            parent.ratingStar !== undefined
          ) {
            clean.ratingStar = parent.ratingStar;
          }
        }
      }

      const key = `${clean.platform}:${clean.itemId}`;
      const existing = capturedMap[key];
      const matched = H.guessMatchedSku(clean.name, erpSkus, clean.priceVnd);

      if (!existing) {
        addedCount += 1;
        capturedMap[key] = { ...clean, matchedSku: hasSkus ? matched : undefined };
      } else {
        const { merged, changed } = mergeCapturedRecord(existing, clean, matched, hasSkus);
        capturedMap[key] = merged;
        if (changed) {
          updatedCount += 1;
          delete syncedKeys[key];
        }
      }

      // Propagate parent listing metadata to existing variant rows when missing/better
      if (clean.itemId === baseItemId) {
        const parentRec = capturedMap[key];
        const variantPrefix = `${clean.platform}:${baseItemId}_v`;
        for (const [vKey, vItem] of Object.entries(capturedMap)) {
          if (!vKey.startsWith(variantPrefix)) continue;
          const vNext = { ...vItem };
          let vChanged = false;
          if (vNext.sold === undefined && parentRec.sold !== undefined) {
            vNext.sold = parentRec.sold;
            vChanged = true;
          }
          if (vNext.shopRating === undefined && parentRec.shopRating !== undefined) {
            vNext.shopRating = parentRec.shopRating;
            vChanged = true;
          }
          if (isBetterShopName(parentRec.shopName, vNext.shopName)) {
            vNext.shopName = parentRec.shopName;
            vChanged = true;
          }
          if (!vNext.brand && parentRec.brand) {
            vNext.brand = parentRec.brand;
            vChanged = true;
          }
          if (parentRec.ratingZeroConfirmed && (!vNext.ratingZeroConfirmed || vNext.ratingStar !== undefined)) {
            vNext.ratingZeroConfirmed = true;
            delete vNext.ratingStar;
            vChanged = true;
          } else if (
            !parentRec.ratingZeroConfirmed &&
            !vNext.ratingZeroConfirmed &&
            vNext.ratingStar === undefined &&
            parentRec.ratingStar !== undefined
          ) {
            vNext.ratingStar = parentRec.ratingStar;
            vChanged = true;
          }
          if (vChanged) {
            vNext.capturedAtUtc = new Date().toISOString();
            capturedMap[vKey] = vNext;
            updatedCount += 1;
            delete syncedKeys[vKey];
          }
        }
      }
    }

    let prunedDelta = 0;
    let finalCaptured = capturedMap;
    let finalSynced = syncedKeys;
    if (Object.keys(capturedMap).length > 3000) {
      const trimmed = pruneSyncedEntries(capturedMap, syncedKeys, 2000);
      finalCaptured = trimmed.capturedMap;
      finalSynced = trimmed.syncedKeys;
      prunedDelta = trimmed.pruned;
    }

    await saveState({
      capturedMap: finalCaptured,
      syncedKeys: finalSynced,
      prunedSyncedCount: (state.prunedSyncedCount || 0) + prunedDelta,
    });

    const unsyncedTotal = Object.keys(finalCaptured).filter((k) => !finalSynced[k]).length;
    return {
      addedCount,
      updatedCount,
      totalCaptured: Object.keys(finalCaptured).length,
      autoSync: Boolean(state.autoSync),
      hasToken: Boolean(state.token),
      unsyncedTotal,
    };
  });

  if (outcome.autoSync && outcome.hasToken && (outcome.addedCount > 0 || outcome.updatedCount > 0)) {
    if (outcome.unsyncedTotal >= 15) {
      syncUnsyncedItems(false).catch(() => {});
    } else {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = setTimeout(() => {
        syncUnsyncedItems(false).catch(() => {});
      }, 2500);
    }
  }

  return {
    addedCount: outcome.addedCount,
    updatedCount: outcome.updatedCount,
    totalCaptured: outcome.totalCaptured,
  };
}

async function runSyncBatch(forceAll = false) {
  const state = await getState();
  if (!state.token) {
    throw new Error("Chưa đăng nhập ERP. Vui lòng đăng nhập trong popup Extension.");
  }
  const capturedMap = state.capturedMap || {};
  const syncedKeys = state.syncedKeys || {};
  const targetEntries = forceAll
    ? Object.entries(capturedMap)
    : Object.entries(capturedMap).filter(([k]) => !syncedKeys[k]);

  if (targetEntries.length === 0) {
    return { syncedCount: 0, rowsCreated: 0, rowsUpdated: 0, historyRowsCreated: 0 };
  }

  const forceStamp = forceAll ? new Date().toISOString() : null;
  const sentTimestamps = new Map();
  const items = targetEntries.map(([k, v]) => {
    const stamped = forceStamp ? { ...v, capturedAtUtc: forceStamp } : v;
    sentTimestamps.set(k, stamped.capturedAtUtc);
    return stamped;
  });
  const batches = H.buildCdpIngestBatches(items, 50);

  let rowsCreated = 0;
  let rowsUpdated = 0;
  let historyRowsCreated = 0;

  try {
    for (const payload of batches) {
      const res = await apiRequest(state.apiBaseUrl, "/crawler/ingest-cdp", {
        method: "POST",
        token: state.token,
        body: payload,
      });
      const data = (res && res.data) || {};
      rowsCreated += data.rowsCreated || 0;
      rowsUpdated += data.rowsUpdated || 0;
      historyRowsCreated += data.historyRowsCreated || 0;
    }

    const nowIso = new Date().toISOString();
    const summary = {
      syncedAt: nowIso,
      syncedCount: targetEntries.length,
      rowsCreated,
      rowsUpdated,
      historyRowsCreated,
      error: null,
    };

    await enqueueMutation(async () => {
      const fresh = await getState();
      const freshCaptured = { ...(fresh.capturedMap || {}) };
      const freshSynced = { ...(fresh.syncedKeys || {}) };
      for (const [k, origVal] of targetEntries) {
        const cur = freshCaptured[k];
        if (!cur) continue;
        if (forceStamp && cur.capturedAtUtc === origVal.capturedAtUtc) {
          freshCaptured[k] = { ...cur, capturedAtUtc: forceStamp };
          freshSynced[k] = nowIso;
        } else if (cur.capturedAtUtc === sentTimestamps.get(k)) {
          freshSynced[k] = nowIso;
        }
      }
      const trimmed = pruneSyncedEntries(freshCaptured, freshSynced, 2000);
      await saveState({
        capturedMap: trimmed.capturedMap,
        syncedKeys: trimmed.syncedKeys,
        prunedSyncedCount: (fresh.prunedSyncedCount || 0) + trimmed.pruned,
        lastSyncSummary: summary,
      });
    });

    return summary;
  } catch (err) {
    await handleAuthError(err);
    const summary = {
      syncedAt: new Date().toISOString(),
      syncedCount: 0,
      rowsCreated,
      rowsUpdated,
      historyRowsCreated,
      error:
        err && err.status === 401
          ? "Phiên đăng nhập đã hết hạn (401). Bấm 'Đăng nhập lại' để tiếp tục đẩy dữ liệu."
          : err.message || "Lỗi đồng bộ về ERP",
    };
    await enqueueMutation(() => saveState({ lastSyncSummary: summary }));
    throw err;
  }
}

async function syncUnsyncedItems(forceAll = false) {
  if (activeSyncPromise) {
    if (forceAll) {
      await activeSyncPromise.catch(() => {});
      return syncUnsyncedItems(true);
    }
    resyncRequested = true;
    return activeSyncPromise;
  }

  activeSyncPromise = runSyncBatch(forceAll);
  try {
    return await activeSyncPromise;
  } finally {
    activeSyncPromise = null;
    if (resyncRequested) {
      resyncRequested = false;
      syncUnsyncedItems(false).catch(() => {});
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  enqueueMutation(async () => {
    const state = await getState();
    const keepPaused =
      state.resumeContext &&
      state.autoRunner &&
      (state.autoRunner.phase === "paused" || state.autoRunner.phase === "paused_challenge");
    const patch = {
      autoRunner: keepPaused
        ? { ...state.autoRunner, running: false }
        : { ...DEFAULT_STATE.autoRunner },
    };
    let nextCaptured = state.capturedMap || {};
    const nextSynced = state.syncedKeys || {};
    if ((state.erpSkus || []).length > 0 && Object.keys(nextCaptured).length > 0) {
      nextCaptured = recomputeMatchesOnMap(nextCaptured, state.erpSkus);
      patch.capturedMap = nextCaptured;
    }
    const trimmed = pruneSyncedEntries(nextCaptured, nextSynced, 2000);
    if (trimmed.pruned > 0) {
      patch.capturedMap = trimmed.capturedMap;
      patch.syncedKeys = trimmed.syncedKeys;
      patch.prunedSyncedCount = (state.prunedSyncedCount || 0) + trimmed.pruned;
    }
    if (
      state.lastSyncSummary &&
      state.lastSyncSummary.error &&
      /quota|kQuotaBytes/i.test(state.lastSyncSummary.error)
    ) {
      patch.lastSyncSummary = null;
    }
    await saveState(patch);
    const afterMap = patch.capturedMap || nextCaptured;
    const afterSynced = patch.syncedKeys || nextSynced;
    const hasPending = Object.keys(afterMap).some((k) => !afterSynced[k]);
    return { autoSync: Boolean(state.autoSync), hasToken: Boolean(state.token), hasPending };
  })
    .then((info) => {
      if (info && info.autoSync && info.hasToken && info.hasPending) {
        syncUnsyncedItems(false).catch(() => {});
      }
    })
    .catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  enqueueMutation(async () => {
    const state = await getState();
    const keepPaused =
      state.resumeContext &&
      state.autoRunner &&
      (state.autoRunner.phase === "paused" || state.autoRunner.phase === "paused_challenge");
    if (keepPaused) {
      await saveState({ autoRunner: { ...state.autoRunner, running: false } });
    } else {
      await saveState({ autoRunner: { ...DEFAULT_STATE.autoRunner } });
    }
  }).catch(() => {});
});

if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    const urlStr = changeInfo.url || (tab && tab.url) || "";
    if (urlStr && isChallengeOrLoginUrl(urlStr) && pdpWaiters.has(tabId)) {
      resolvePdpWaiter(tabId, { challengeDetected: true, url: urlStr });
    }
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (pdpWaiters.has(tabId)) {
      resolvePdpWaiter(tabId, { closedManually: true });
    }
    enqueueMutation(async () => {
      const state = await getState();
      const map = state.capturedPdpTabs || {};
      const key = String(tabId);
      if (!Object.prototype.hasOwnProperty.call(map, key)) return;
      const next = { ...map };
      delete next[key];
      await saveState({ capturedPdpTabs: next });
    }).catch(() => {});
  });
}

function resolvePdpWaiter(tabId, outcome) {
  const waiter = pdpWaiters.get(tabId);
  if (!waiter) return;
  clearTimeout(waiter.graceTimer);
  clearTimeout(waiter.hardTimer);
  pdpWaiters.delete(tabId);
  waiter.resolve(outcome);
}

function notifyPdpWaiterCaptured(tabId, incoming) {
  const waiter = pdpWaiters.get(tabId);
  if (!waiter) return;
  const hasApi = (incoming || []).some((it) => it && it.captureSource === "api");
  if (hasApi) {
    if (waiter.hasApi) return;
    waiter.hasApi = true;
    clearTimeout(waiter.graceTimer);
    waiter.graceTimer = setTimeout(() => {
      resolvePdpWaiter(tabId, { captured: true, source: "api" });
    }, waiter.apiGraceMs);
    return;
  }
  if (!waiter.hasAny) {
    waiter.hasAny = true;
    clearTimeout(waiter.graceTimer);
    waiter.graceTimer = setTimeout(() => {
      resolvePdpWaiter(tabId, { captured: true, source: "dom" });
    }, waiter.domGraceMs);
  }
}

async function updateRunnerState(patch) {
  return enqueueMutation(async () => {
    const state = await getState();
    const nextRunner = {
      ...state.autoRunner,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    await saveState({ autoRunner: nextRunner });
    return nextRunner;
  });
}

async function markSkuVisited(skuCode, platform) {
  if (!skuCode || !platform) return;
  await enqueueMutation(async () => {
    const state = await getState();
    const visitedSkus = { ...(state.visitedSkus || {}) };
    const cur = new Set(visitedSkus[skuCode] || []);
    cur.add(platform);
    visitedSkus[skuCode] = Array.from(cur);
    await saveState({ visitedSkus });
  });
}

async function unmarkSkusVisited(skuCodes, platform) {
  if (!Array.isArray(skuCodes) || skuCodes.length === 0 || !platform) return;
  await enqueueMutation(async () => {
    const state = await getState();
    const visitedSkus = { ...(state.visitedSkus || {}) };
    for (const code of skuCodes) {
      if (!code || !visitedSkus[code]) continue;
      const filtered = visitedSkus[code].filter((p) => p !== platform);
      if (filtered.length > 0) visitedSkus[code] = filtered;
      else delete visitedSkus[code];
    }
    await saveState({ visitedSkus });
  });
}

async function markPdpVisitedIds(keys) {
  if (!Array.isArray(keys) || keys.length === 0) return;
  await enqueueMutation(async () => {
    const state = await getState();
    const next = { ...(state.pdpVisitedIds || {}) };
    const now = new Date().toISOString();
    for (const k of keys) next[k] = now;
    const allKeys = Object.keys(next);
    if (allKeys.length > 2500) {
      const sorted = allKeys.sort((a, b) => String(next[a]).localeCompare(String(next[b])));
      for (const oldKey of sorted.slice(0, allKeys.length - 2500)) {
        delete next[oldKey];
      }
    }
    await saveState({ pdpVisitedIds: next });
  });
}

async function sleepWithStop(ms) {
  const total = Math.max(0, Number(ms) || 0);
  if (total === 0) return !isRunnerInterrupted();
  const endAt = Date.now() + total;
  while (Date.now() < endAt) {
    if (isRunnerInterrupted()) return false;
    const step = Math.min(250, Math.max(20, endAt - Date.now()));
    await new Promise((r) => setTimeout(r, step));
  }
  return !isRunnerInterrupted();
}

function jitterMs(baseMs) {
  const factor = 0.85 + Math.random() * 0.3;
  return Math.round(Math.max(100, baseMs * factor));
}

async function sendTabMessageSafe(tabId, payload, retries = 3) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (isRunnerInterrupted()) return { ok: false, stopped: true };
    const res = await new Promise((resolve) => {
      try {
        chrome.tabs.sendMessage(tabId, payload, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ _transportError: chrome.runtime.lastError.message || "transport_error" });
            return;
          }
          resolve(resp || { ok: false });
        });
      } catch (err) {
        resolve({ _transportError: err.message || String(err) });
      }
    });
    if (!res._transportError) return res;
    if (attempt < retries) {
      const ok = await sleepWithStop(850);
      if (!ok) return { ok: false, stopped: true };
    } else {
      return { ok: false, error: res._transportError };
    }
  }
  return { ok: false, error: "Tab không phản hồi." };
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  try {
    const current = await chrome.tabs.get(tabId);
    if (!current) return { ok: false, error: "Tab đã đóng." };
    if (isChallengeOrLoginUrl(current.url)) {
      return { ok: false, challengeDetected: true, url: current.url };
    }
    if (current.status === "complete" && isSupportedMarketplaceUrl(current.url)) {
      return { ok: true, tab: current };
    }
  } catch (_) {
    return { ok: false, error: "Không tìm thấy tab." };
  }

  return new Promise((resolve) => {
    let done = false;
    const finish = (outcome) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(stopCheck);
      if (chrome.tabs && chrome.tabs.onUpdated && chrome.tabs.onUpdated.removeListener) {
        chrome.tabs.onUpdated.removeListener(onUpd);
      }
      resolve(outcome);
    };

    const onUpd = (id, changeInfo, tab) => {
      if (id !== tabId) return;
      const urlStr = changeInfo.url || (tab && tab.url) || "";
      if (urlStr && isChallengeOrLoginUrl(urlStr)) {
        finish({ ok: false, challengeDetected: true, url: urlStr });
        return;
      }
      if (changeInfo.status === "complete") {
        finish({ ok: true, tab });
      }
    };

    if (chrome.tabs && chrome.tabs.onUpdated && chrome.tabs.onUpdated.addListener) {
      chrome.tabs.onUpdated.addListener(onUpd);
    }

    const stopCheck = setInterval(() => {
      if (isRunnerInterrupted()) {
        finish({ ok: false, stopped: true });
      }
    }, 250);

    const timer = setTimeout(async () => {
      try {
        const cur = await chrome.tabs.get(tabId);
        if (cur && isChallengeOrLoginUrl(cur.url)) {
          finish({ ok: false, challengeDetected: true, url: cur.url });
          return;
        }
        finish({ ok: true, timedOut: true, tab: cur });
      } catch (_) {
        finish({ ok: false, error: "Tab không phản hồi." });
      }
    }, timeoutMs);
  });
}

function selectPdpLinks(links, state, cfg) {
  const visitedPdp = state.pdpVisitedIds || {};
  const capturedMap = state.capturedMap || {};
  const erpSkus = state.erpSkus || [];

  const fresh = (links || []).filter((l) => l && l.key && l.url && !visitedPdp[l.key]);
  if (cfg.pdpMode === "all") {
    return fresh.slice(0, cfg.maxPdpPerPage);
  }

  const prioritized = [];
  for (const link of fresh) {
    const matched = H.guessMatchedSku(link.name, erpSkus, link.priceVnd);
    const existing = capturedMap[link.key];
    const existingShop = (existing && existing.shopName) || link.shopName || "";
    const missingShop = !existingShop || existingShop.startsWith("Shopee (");
    const hasVar = Boolean(link.hasVariants || (existing && existing.hasVariants));

    let priority = 0;
    if (matched) priority = 3;
    else if (hasVar) priority = 2;
    else if (missingShop) priority = 1;

    if (priority > 0) {
      prioritized.push({ link, priority });
    }
  }
  prioritized.sort((a, b) => b.priority - a.priority);
  return prioritized.slice(0, cfg.maxPdpPerPage).map((x) => x.link);
}

async function openCaptureAndClosePdp(link, cfg) {
  if (runnerStopRequested) return { stopped: true };
  let tab;
  try {
    tab = await chrome.tabs.create({ url: link.url, active: false });
  } catch (err) {
    return { error: err.message || String(err), closed: false };
  }
  if (!tab || !tab.id) return { closed: false };

  const pdpTimeoutMs = Number(cfg._pdpTimeoutMs) > 0 ? Number(cfg._pdpTimeoutMs) : 10000;
  const apiGraceMs = Number(cfg._pdpApiGraceMs) >= 0 ? Number(cfg._pdpApiGraceMs) : 650;
  const domGraceMs = Number(cfg._pdpDomGraceMs) >= 0 ? Number(cfg._pdpDomGraceMs) : 2100;

  const outcome = await new Promise((resolve) => {
    const hardTimer = setTimeout(() => {
      resolvePdpWaiter(tab.id, { timedOut: true });
    }, pdpTimeoutMs);
    pdpWaiters.set(tab.id, {
      hasApi: false,
      hasAny: false,
      apiGraceMs,
      domGraceMs,
      graceTimer: null,
      hardTimer,
      resolve,
    });
  });

  if (outcome.challengeDetected) {
    return { challengeDetected: true, url: outcome.url, closed: false };
  }
  if (outcome.stopped || runnerStopRequested) {
    try {
      const info = await chrome.tabs.get(tab.id);
      if (info && !info.active) await chrome.tabs.remove(tab.id);
    } catch (_) {}
    return { stopped: true, closed: false };
  }

  let tabAfter = null;
  try {
    tabAfter = await chrome.tabs.get(tab.id);
  } catch (_) {
    tabAfter = null;
  }

  if (tabAfter && isChallengeOrLoginUrl(tabAfter.url)) {
    return { challengeDetected: true, url: tabAfter.url, closed: false };
  }

  let closed = false;
  if (tabAfter && !tabAfter.active) {
    try {
      await chrome.tabs.remove(tab.id);
      closed = true;
    } catch (_) {}
  }

  if (outcome.captured || outcome.timedOut) {
    await markPdpVisitedIds([link.key]);
  }
  return { captured: Boolean(outcome.captured), closed };
}

async function runAutoBrowseOnTab(
  searchTabId,
  cfg,
  { skuLabel = "", skuIndex = 1, skuTotal = 1, startPage = 1, resumePageData = null } = {}
) {
  const prefix = skuTotal > 1 ? `SKU ${skuIndex}/${skuTotal} (${skuLabel}) · ` : "";
  let effectiveMaxPages = Math.max(
    cfg.maxPages,
    startPage,
    (resumePageData && resumePageData.effectiveMaxPages) || 0
  );
  let reloadedSinglePageOnce = startPage > 1 || Boolean(resumePageData);
  let prevPageSig = "";
  let pagesCompleted = Math.max(0, startPage - 1);
  let totalLinksFound = 0;
  let pendingResumeData = resumePageData;

  for (let page = startPage; page <= effectiveMaxPages; page++) {
    if (isRunnerInterrupted()) return interruptOutcome({ lastPage: page });

    let tabInfo;
    try {
      tabInfo = await chrome.tabs.get(searchTabId);
    } catch (_) {
      return interruptOutcome({ reason: "Tab tìm kiếm đã bị đóng.", lastPage: page });
    }
    if (!tabInfo) return interruptOutcome({ reason: "Tab tìm kiếm đã bị đóng.", lastPage: page });
    if (isChallengeOrLoginUrl(tabInfo.url)) {
      return { challengeDetected: true, url: tabInfo.url, lastPage: page };
    }

    // Keep the search tab active inside its window so Chrome doesn't throttle DOM/scroll timers
    if (!tabInfo.active && chrome.tabs && chrome.tabs.update) {
      await chrome.tabs.update(searchTabId, { active: true }).catch(() => {});
    }

    let links = [];
    let pageReachedEnd = false;
    let basePdpDone = 0;
    let basePdpTotal = 0;

    if (
      page === startPage &&
      pendingResumeData &&
      Array.isArray(pendingResumeData.remainingLinks) &&
      pendingResumeData.remainingLinks.length > 0
    ) {
      links = pendingResumeData.remainingLinks;
      pageReachedEnd = Boolean(pendingResumeData.reachedEnd);
      basePdpDone = Math.max(0, Number(pendingResumeData.pdpDone) || 0);
      basePdpTotal = Math.max(links.length, Number(pendingResumeData.pdpTotal) || links.length);
      pendingResumeData = null;
    } else {
      pendingResumeData = null;
      await updateRunnerState({
        phase: "scrolling",
        skuCode: skuLabel,
        skuIndex,
        skuTotal,
        currentPage: page,
        maxPages: effectiveMaxPages,
        pdpDone: 0,
        pdpTotal: 0,
        message: `${prefix}Trang ${page}/${effectiveMaxPages} — đang cuộn thu thập danh sách...`,
      });

      let scrollRes = await sendTabMessageSafe(searchTabId, {
        type: "AUTO_SCROLL_AND_COLLECT",
        options: cfg._scrollOptions || {},
      });
      if (scrollRes.challengeDetected) {
        return { challengeDetected: true, reason: scrollRes.reason, lastPage: page };
      }
      if (isRunnerInterrupted() || scrollRes.stopped) {
        return interruptOutcome({ lastPage: page });
      }
      if (!scrollRes.ok) {
        return {
          error: scrollRes.error || "Tab tìm kiếm chưa sẵn sàng (hãy F5 tab Shopee).",
          lastPage: page,
        };
      }

      if (page === 1 && (!Array.isArray(scrollRes.links) || scrollRes.links.length === 0)) {
        const emptyRetryMs = Number(cfg._emptyRetryMs) >= 0 ? Number(cfg._emptyRetryMs) : 1800;
        if (emptyRetryMs > 0) {
          await updateRunnerState({
            message: `${prefix}Chưa thấy SP trên trang 1 — chờ ${Math.round(emptyRetryMs / 100) / 10}s quét lại...`,
          });
          if (!(await sleepWithStop(emptyRetryMs))) return interruptOutcome({ lastPage: page });
          if (chrome.tabs && chrome.tabs.update) {
            await chrome.tabs.update(searchTabId, { active: true }).catch(() => {});
          }
          scrollRes = await sendTabMessageSafe(searchTabId, {
            type: "AUTO_SCROLL_AND_COLLECT",
            options: cfg._scrollOptions || {},
          });
          if (scrollRes.challengeDetected) {
            return { challengeDetected: true, reason: scrollRes.reason, lastPage: page };
          }
          if (isRunnerInterrupted() || scrollRes.stopped) {
            return interruptOutcome({ lastPage: page });
          }
          if (!scrollRes.ok) {
            return {
              error: scrollRes.error || "Tab tìm kiếm chưa sẵn sàng khi quét lại.",
              lastPage: page,
            };
          }
        }
      }

      if (
        page === 1 &&
        cfg.maxPages > 1 &&
        !reloadedSinglePageOnce &&
        (scrollRes.totalPages === 1 || scrollRes.reachedEnd)
      ) {
        reloadedSinglePageOnce = true;
        await updateRunnerState({
          message: `${prefix}Chỉ thấy 1 trang — tải lại 1 lần để kiểm tra số trang thực...`,
        });
        const reloadDelay = Number(cfg._reloadDelayMs) >= 0 ? Number(cfg._reloadDelayMs) : 1200;
        if (!(await sleepWithStop(reloadDelay))) return interruptOutcome({ lastPage: page });

        await chrome.tabs.reload(searchTabId);
        const loadRes = await waitForTabComplete(searchTabId, 15000);
        if (loadRes.challengeDetected) {
          return { challengeDetected: true, url: loadRes.url, lastPage: page };
        }
        if (loadRes.stopped || isRunnerInterrupted()) return interruptOutcome({ lastPage: page });
        const postNavWait = Number(cfg._postNavWaitMs) >= 0 ? Number(cfg._postNavWaitMs) : 2200;
        if (!(await sleepWithStop(postNavWait))) return interruptOutcome({ lastPage: page });

        try {
          tabInfo = await chrome.tabs.get(searchTabId);
        } catch (_) {
          return interruptOutcome({ reason: "Tab tìm kiếm đã bị đóng.", lastPage: page });
        }
        if (!tabInfo) return interruptOutcome({ reason: "Tab tìm kiếm đã bị đóng.", lastPage: page });
        if (isChallengeOrLoginUrl(tabInfo.url)) {
          return { challengeDetected: true, url: tabInfo.url, lastPage: page };
        }

        scrollRes = await sendTabMessageSafe(searchTabId, {
          type: "AUTO_SCROLL_AND_COLLECT",
          options: cfg._scrollOptions || {},
        });
        if (scrollRes.challengeDetected) {
          return { challengeDetected: true, reason: scrollRes.reason, lastPage: page };
        }
        if (isRunnerInterrupted() || scrollRes.stopped) {
          return interruptOutcome({ lastPage: page });
        }
        if (!scrollRes.ok) {
          return {
            error: scrollRes.error || "Tab tìm kiếm chưa sẵn sàng sau khi tải lại.",
            lastPage: page,
          };
        }
      }

      if (typeof scrollRes.totalPages === "number" && scrollRes.totalPages >= 1) {
        effectiveMaxPages = Math.max(page, Math.min(cfg.maxPages, scrollRes.totalPages));
        await updateRunnerState({ maxPages: effectiveMaxPages });
      } else if (scrollRes.reachedEnd) {
        effectiveMaxPages = page;
        await updateRunnerState({ maxPages: effectiveMaxPages });
      }

      links = Array.isArray(scrollRes.links) ? scrollRes.links : [];
      totalLinksFound += links.length;
      pageReachedEnd = Boolean(scrollRes.reachedEnd);
      const pageSig = `${tabInfo.url || ""}|${links.slice(0, 5).map((l) => l.itemId).join(",")}`;
      if (page > startPage && prevPageSig && pageSig === prevPageSig) {
        effectiveMaxPages = page - 1;
        await updateRunnerState({ maxPages: effectiveMaxPages });
        break;
      }
      prevPageSig = pageSig;
    }

    if (cfg.openPdp && links.length > 0) {
      const freshState = await getState();
      const queue = selectPdpLinks(links, freshState, cfg);
      if (queue.length > 0) {
        let pdpDone = basePdpDone;
        const totalPdpTarget = Math.max(queue.length + basePdpDone, basePdpTotal || queue.length);
        await updateRunnerState({
          phase: "pdp",
          pdpDone,
          pdpTotal: totalPdpTarget,
          message: `${prefix}Trang ${page}/${effectiveMaxPages} — mở nền SP ${pdpDone}/${totalPdpTarget}...`,
        });

        for (let i = 0; i < queue.length; i += cfg.concurrency) {
          if (isRunnerInterrupted()) {
            return interruptOutcome({
              lastPage: page,
              resumePageData: {
                remainingLinks: queue.slice(i),
                effectiveMaxPages,
                reachedEnd: pageReachedEnd,
                pdpDone,
                pdpTotal: totalPdpTarget,
              },
            });
          }

          const chunk = queue.slice(i, i + cfg.concurrency);
          let chunkChallenge = null;
          const inFlight = [];

          for (let j = 0; j < chunk.length; j++) {
            if (isRunnerInterrupted() || chunkChallenge) break;
            const p = openCaptureAndClosePdp(chunk[j], cfg).then((r) => {
              if (r && r.challengeDetected) chunkChallenge = r;
              return r;
            });
            inFlight.push(p);

            if (j + 1 < chunk.length) {
              const staggerMs =
                cfg._tabStaggerMs !== undefined
                  ? Number(cfg._tabStaggerMs)
                  : cfg.tabStaggerSec > 0
                    ? jitterMs(cfg.tabStaggerSec * 1000)
                    : 0;
              if (staggerMs > 0) {
                const staggerEnd = Date.now() + staggerMs;
                while (Date.now() < staggerEnd) {
                  if (isRunnerInterrupted() || chunkChallenge) break;
                  await new Promise((res) =>
                    setTimeout(res, Math.min(100, Math.max(15, staggerEnd - Date.now())))
                  );
                }
              }
            }
          }

          const results = await Promise.all(inFlight);
          let closedInChunk = 0;
          let challengeUrl = null;
          const unfinishedInChunk = [];

          for (let k = 0; k < chunk.length; k++) {
            if (k >= results.length) {
              unfinishedInChunk.push(chunk[k]);
              continue;
            }
            const r = results[k];
            if (r && r.challengeDetected) {
              if (!challengeUrl) challengeUrl = r.url;
              unfinishedInChunk.push(chunk[k]);
              continue;
            }
            if (r && r.stopped) {
              unfinishedInChunk.push(chunk[k]);
              continue;
            }
            if (r && r.closed) closedInChunk += 1;
            pdpDone += 1;
          }

          if (closedInChunk > 0 || pdpDone > basePdpDone) {
            const curState = await getState();
            await updateRunnerState({
              pdpDone,
              pdpTotal: totalPdpTarget,
              tabsClosed: (curState.autoRunner.tabsClosed || 0) + closedInChunk,
              message: `${prefix}Trang ${page}/${effectiveMaxPages} — mở/đóng SP ${pdpDone}/${totalPdpTarget}`,
            });
          }

          const remainingAfterChunk = [...unfinishedInChunk, ...queue.slice(i + chunk.length)];
          if (challengeUrl) {
            return {
              challengeDetected: true,
              url: challengeUrl,
              lastPage: page,
              resumePageData: {
                remainingLinks: remainingAfterChunk,
                effectiveMaxPages,
                reachedEnd: pageReachedEnd,
                pdpDone,
                pdpTotal: totalPdpTarget,
              },
            };
          }

          if (isRunnerInterrupted()) {
            return interruptOutcome({
              lastPage: page,
              resumePageData: {
                remainingLinks: remainingAfterChunk,
                effectiveMaxPages,
                reachedEnd: pageReachedEnd,
                pdpDone,
                pdpTotal: totalPdpTarget,
              },
            });
          }

          if (i + cfg.concurrency < queue.length) {
            const okDelay = await sleepWithStop(jitterMs(cfg.delaySec * 1000));
            if (!okDelay) {
              return interruptOutcome({
                lastPage: page,
                resumePageData: {
                  remainingLinks: queue.slice(i + chunk.length),
                  effectiveMaxPages,
                  reachedEnd: pageReachedEnd,
                  pdpDone,
                  pdpTotal: totalPdpTarget,
                },
              });
            }
          }
        }
      }
    }

    const curAfterPdp = await getState();
    if (curAfterPdp.autoSync && curAfterPdp.token) {
      await updateRunnerState({
        phase: "syncing",
        message: `${prefix}Trang ${page}/${effectiveMaxPages} — đồng bộ dữ liệu về ERP...`,
      });
      await syncUnsyncedItems(false).catch(() => {});
    }

    pagesCompleted = page;

    if (page < effectiveMaxPages && !isRunnerInterrupted()) {
      if (pageReachedEnd || links.length === 0) {
        effectiveMaxPages = page;
        await updateRunnerState({ maxPages: effectiveMaxPages });
        break;
      }
      await updateRunnerState({
        phase: "next_page",
        message: `${prefix}Chờ chuyển sang trang ${page + 1}/${effectiveMaxPages}...`,
      });
      const okWait = await sleepWithStop(jitterMs(cfg.delaySec * 1000));
      if (!okWait) return interruptOutcome({ lastPage: page + 1 });

      const navRes = await sendTabMessageSafe(searchTabId, { type: "GO_NEXT_PAGE" }, 1);
      if (navRes.challengeDetected) {
        return { challengeDetected: true, reason: navRes.reason, lastPage: page + 1 };
      }
      if (!navRes.ok) {
        effectiveMaxPages = page;
        await updateRunnerState({ maxPages: effectiveMaxPages });
        break;
      }

      const postNavWait = Number(cfg._postNavWaitMs) >= 0 ? Number(cfg._postNavWaitMs) : 2500;
      if (navRes.method === "url" && navRes.nextUrl) {
        await chrome.tabs.update(searchTabId, { url: navRes.nextUrl });
        const loadRes = await waitForTabComplete(searchTabId, 15000);
        if (loadRes.challengeDetected) {
          return { challengeDetected: true, url: loadRes.url, lastPage: page + 1 };
        }
        if (loadRes.stopped || isRunnerInterrupted()) {
          return interruptOutcome({ lastPage: page + 1 });
        }
        if (!(await sleepWithStop(postNavWait))) {
          return interruptOutcome({ lastPage: page + 1 });
        }
      } else {
        if (!(await sleepWithStop(postNavWait + 500))) {
          return interruptOutcome({ lastPage: page + 1 });
        }
      }
    }
  }
  return { ok: true, pagesCompleted, effectiveMaxPages, totalLinksFound };
}

async function finishRunnerOutcome(outcome, successMsg) {
  activeSearchTabId = null;
  runnerStopRequested = false;
  runnerPauseRequested = false;
  const curState = await getState();
  const closed = (curState.autoRunner && curState.autoRunner.tabsClosed) || 0;

  if (outcome && outcome.challengeDetected) {
    await updateRunnerState({
      running: false,
      phase: "paused_challenge",
      error:
        "Đã tự động tạm dừng: phát hiện trang yêu cầu đăng nhập hoặc xác minh (CAPTCHA). Vui lòng tự kiểm tra/đăng nhập trên trình duyệt rồi bấm Tiếp tục.",
      message: outcome.reason || "Tạm dừng an toàn do gặp trang xác minh.",
    });
    return;
  }
  if (outcome && outcome.paused) {
    await updateRunnerState({
      running: false,
      phase: "paused",
      error: null,
      message: outcome.reason || `Đã tạm dừng (đã đóng ${closed} tab SP) — bấm 'Tiếp tục' để chạy tiếp.`,
    });
    return;
  }
  if (outcome && outcome.stopped) {
    await updateRunnerState({
      running: false,
      phase: "stopped",
      error: null,
      message: outcome.reason || `Đã dừng hẳn phiên tự động (đã đóng ${closed} tab SP).`,
    });
    return;
  }
  if (outcome && outcome.error) {
    await updateRunnerState({
      running: false,
      phase: "error",
      error: outcome.error,
      message: outcome.error,
    });
    return;
  }
  await updateRunnerState({
    running: false,
    phase: "done",
    error: null,
    message: `${successMsg} · Đã đóng ${closed} tab SP.`,
  });
}

async function startAutoCurrentTab(configOverride, resumeOpts = null) {
  if (activeRunnerPromise) {
    throw new Error("Đang có phiên tự động chạy. Hãy bấm 'Tạm dừng' hoặc 'Dừng' trước.");
  }
  let targetTab = null;
  if (resumeOpts && resumeOpts.searchTabId) {
    try {
      targetTab = await chrome.tabs.get(resumeOpts.searchTabId);
    } catch (_) {
      targetTab = null;
    }
  }
  if (!targetTab) {
    const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
    targetTab = activeTabs && activeTabs[0];
  }
  if (!targetTab || !targetTab.id || !isSupportedMarketplaceUrl(targetTab.url)) {
    throw new Error("Hãy mở trang tìm kiếm Shopee, Lazada hoặc TikTok Shop rồi mới bấm Tự chạy.");
  }
  if (isChallengeOrLoginUrl(targetTab.url)) {
    throw new Error("Trang hiện tại vẫn là trang đăng nhập/xác minh — vui lòng tự xử lý xong rồi bấm Tiếp tục.");
  }

  const state = await getState();
  const cfg = mergeRunnerCfg(state.autoConfig, configOverride);
  const startPage = Math.max(1, (resumeOpts && resumeOpts.startPage) || 1);
  const initialClosed = Math.max(0, (resumeOpts && resumeOpts.initialTabsClosed) || 0);
  const resumePageData = (resumeOpts && resumeOpts.resumePageData) || null;

  runnerStopRequested = false;
  runnerPauseRequested = false;
  activeSearchTabId = targetTab.id;
  await saveState({ autoConfig: normalizeAutoConfig(cfg), resumeContext: null });
  await updateRunnerState({
    running: true,
    mode: "current_tab",
    phase: "scrolling",
    skuCode: "",
    skuIndex: 1,
    skuTotal: 1,
    currentPage: startPage,
    maxPages: Math.max(cfg.maxPages, startPage, (resumePageData && resumePageData.effectiveMaxPages) || 0),
    pdpDone: (resumePageData && resumePageData.pdpDone) || 0,
    pdpTotal: (resumePageData && resumePageData.pdpTotal) || 0,
    tabsClosed: initialClosed,
    error: null,
    message: resumeOpts
      ? `Tiếp tục duyệt từ trang ${startPage}/${cfg.maxPages}...`
      : `Bắt đầu tự chạy tab hiện tại (tối đa ${cfg.maxPages} trang)...`,
  });

  activeRunnerPromise = (async () => {
    try {
      const outcome = await runAutoBrowseOnTab(targetTab.id, cfg, {
        skuIndex: 1,
        skuTotal: 1,
        startPage,
        resumePageData,
      });
      const stAfter = await getState();
      const closedTotal = (stAfter.autoRunner && stAfter.autoRunner.tabsClosed) || initialClosed;
      if (outcome && (outcome.paused || outcome.challengeDetected)) {
        await enqueueMutation(() =>
          saveState({
            resumeContext: {
              mode: "current_tab",
              searchTabId: targetTab.id,
              page: outcome.lastPage || startPage,
              tabsClosed: closedTotal,
              resumePageData: outcome.resumePageData || null,
            },
          })
        );
      } else {
        await enqueueMutation(() => saveState({ resumeContext: null }));
      }
      const donePages = (outcome && outcome.pagesCompleted) || cfg.maxPages;
      const totalPagesShown = (outcome && outcome.effectiveMaxPages) || cfg.maxPages;
      await finishRunnerOutcome(
        outcome,
        `Hoàn thành duyệt tab hiện tại (${donePages}/${totalPagesShown} trang)`
      );
    } catch (err) {
      await finishRunnerOutcome({ error: err.message || String(err) }, "");
    } finally {
      activeRunnerPromise = null;
    }
  })();

  return getState();
}

function appendPageToSearchUrl(baseUrl, platform, pageNum) {
  if (!pageNum || pageNum <= 1) return baseUrl;
  try {
    const u = new URL(baseUrl);
    if (platform === "shopee") u.searchParams.set("page", String(pageNum - 1));
    else if (platform === "lazada") u.searchParams.set("page", String(pageNum));
    return u.toString();
  } catch (_) {
    return baseUrl;
  }
}

async function startAutoSkuBatch({
  platform = "shopee",
  skuCodes = null,
  config = null,
  resumeOpts = null,
} = {}) {
  if (activeRunnerPromise) {
    throw new Error("Đang có phiên tự động chạy. Hãy bấm 'Tạm dừng' hoặc 'Dừng' trước.");
  }
  const state = await getState();
  const cfg = mergeRunnerCfg(state.autoConfig, config);

  const allSkus = state.erpSkus || [];
  if (allSkus.length === 0) {
    throw new Error("Chưa có danh sách SKU từ ERP. Hãy đăng nhập hoặc bấm 'Làm mới' SKU.");
  }

  const visitedMap = state.visitedSkus || {};
  let selectedSkus;
  if (Array.isArray(skuCodes) && skuCodes.length > 0) {
    const byCode = new Map(allSkus.map((s) => [s.skuCode, s]));
    selectedSkus = skuCodes.map((c) => byCode.get(c)).filter(Boolean);
  } else {
    const unvisited = allSkus.filter((s) => !(visitedMap[s.skuCode] || []).includes(platform));
    selectedSkus = cfg.batchSkuCount > 0 ? unvisited.slice(0, cfg.batchSkuCount) : unvisited;
  }

  if (selectedSkus.length === 0) {
    throw new Error("Không còn SKU nào chưa duyệt trong bộ lọc hiện tại.");
  }

  const startSkuIdx = Math.min(
    selectedSkus.length - 1,
    Math.max(0, (resumeOpts && resumeOpts.startSkuIndex) || 0)
  );
  const startPageForFirst = Math.max(1, (resumeOpts && resumeOpts.startPage) || 1);
  const initialClosed = Math.max(0, (resumeOpts && resumeOpts.initialTabsClosed) || 0);
  const firstResumePageData = (resumeOpts && resumeOpts.resumePageData) || null;
  const savedCodes = selectedSkus.map((s) => s.skuCode);

  runnerStopRequested = false;
  runnerPauseRequested = false;
  await saveState({ autoConfig: normalizeAutoConfig(cfg), resumeContext: null });
  await updateRunnerState({
    running: true,
    mode: "sku_batch",
    phase: "scrolling",
    skuCode: selectedSkus[startSkuIdx].skuCode,
    skuIndex: startSkuIdx + 1,
    skuTotal: selectedSkus.length,
    currentPage: startPageForFirst,
    maxPages: Math.max(
      cfg.maxPages,
      startPageForFirst,
      (firstResumePageData && firstResumePageData.effectiveMaxPages) || 0
    ),
    pdpDone: (firstResumePageData && firstResumePageData.pdpDone) || 0,
    pdpTotal: (firstResumePageData && firstResumePageData.pdpTotal) || 0,
    tabsClosed: initialClosed,
    error: null,
    message: resumeOpts
      ? `Tiếp tục SKU ${startSkuIdx + 1}/${selectedSkus.length} (${selectedSkus[startSkuIdx].skuCode}) · Trang ${startPageForFirst}...`
      : `Bắt đầu tự chạy ${selectedSkus.length} SKU trên ${platform.toUpperCase()}...`,
  });

  activeRunnerPromise = (async () => {
    let completedSkus = startSkuIdx;
    const saveResume = async (skuIdx, pageNum, tabId, resumePageData = null) => {
      const curSt = await getState();
      const closedNow = (curSt.autoRunner && curSt.autoRunner.tabsClosed) || initialClosed;
      await enqueueMutation(() =>
        saveState({
          resumeContext: {
            mode: "sku_batch",
            platform,
            skuCodes: savedCodes,
            skuIndex: skuIdx,
            page: pageNum,
            searchTabId: tabId,
            tabsClosed: closedNow,
            resumePageData: resumePageData || null,
          },
        })
      );
    };

    try {
      for (let idx = startSkuIdx; idx < selectedSkus.length; idx++) {
        const isFirstResumed = Boolean(resumeOpts && idx === startSkuIdx);
        const pageForSku = isFirstResumed ? startPageForFirst : 1;

        if (isRunnerInterrupted()) {
          if (runnerPauseRequested && !runnerStopRequested) {
            await saveResume(idx, pageForSku, activeSearchTabId, isFirstResumed ? firstResumePageData : null);
          } else {
            await enqueueMutation(() => saveState({ resumeContext: null }));
          }
          await finishRunnerOutcome(interruptOutcome(), "");
          return;
        }

        const sku = selectedSkus[idx];
        const kw = H.buildSmartKeyword(sku);
        const baseSearchUrl = H.buildSearchUrl(platform, kw);
        if (!baseSearchUrl) continue;
        const navUrl = appendPageToSearchUrl(baseSearchUrl, platform, pageForSku);

        await updateRunnerState({
          phase: "scrolling",
          skuCode: sku.skuCode,
          skuIndex: idx + 1,
          skuTotal: selectedSkus.length,
          currentPage: pageForSku,
          pdpDone: isFirstResumed && firstResumePageData ? firstResumePageData.pdpDone || 0 : 0,
          pdpTotal: isFirstResumed && firstResumePageData ? firstResumePageData.pdpTotal || 0 : 0,
          message: isFirstResumed
            ? `Tiếp tục SKU ${idx + 1}/${selectedSkus.length}: ${sku.skuCode} (Trang ${pageForSku})...`
            : `SKU ${idx + 1}/${selectedSkus.length}: mở tìm kiếm ${sku.skuCode} (${kw})...`,
        });

        let reusedExistingPage = false;
        if (isFirstResumed && resumeOpts.searchTabId) {
          try {
            const curTab = await chrome.tabs.get(resumeOpts.searchTabId);
            if (curTab && curTab.id && !isChallengeOrLoginUrl(curTab.url) && isSupportedMarketplaceUrl(curTab.url)) {
              activeSearchTabId = curTab.id;
              reusedExistingPage = true;
            }
          } catch (_) {}
        }

        if (!reusedExistingPage) {
          let searchTabStillExists = false;
          if (activeSearchTabId) {
            try {
              const existing = await chrome.tabs.get(activeSearchTabId);
              searchTabStillExists = Boolean(existing && existing.id);
            } catch (_) {
              searchTabStillExists = false;
            }
          }

          if (!searchTabStillExists) {
            const created = await chrome.tabs.create({ url: navUrl, active: true });
            activeSearchTabId = created && created.id ? created.id : null;
          } else {
            await chrome.tabs.update(activeSearchTabId, { url: navUrl });
          }

          if (!activeSearchTabId) {
            await finishRunnerOutcome({ error: "Không mở được tab tìm kiếm." }, "");
            return;
          }

          const loadRes = await waitForTabComplete(activeSearchTabId, 15000);
          if (loadRes.challengeDetected) {
            await saveResume(idx, pageForSku, activeSearchTabId);
            await finishRunnerOutcome({ challengeDetected: true, url: loadRes.url }, "");
            return;
          }
          if (loadRes.stopped || isRunnerInterrupted()) {
            if (runnerPauseRequested && !runnerStopRequested) {
              await saveResume(idx, pageForSku, activeSearchTabId);
            } else {
              await enqueueMutation(() => saveState({ resumeContext: null }));
            }
            await finishRunnerOutcome(interruptOutcome(), "");
            return;
          }

          const settleAfterNav =
            Number(cfg._postNavWaitMs) >= 0 ? Number(cfg._postNavWaitMs) : 2000;
          if (!(await sleepWithStop(settleAfterNav))) {
            if (runnerPauseRequested && !runnerStopRequested) {
              await saveResume(idx, pageForSku, activeSearchTabId);
            } else {
              await enqueueMutation(() => saveState({ resumeContext: null }));
            }
            await finishRunnerOutcome(interruptOutcome(), "");
            return;
          }
        }

        const outcome = await runAutoBrowseOnTab(activeSearchTabId, cfg, {
          skuLabel: sku.skuCode,
          skuIndex: idx + 1,
          skuTotal: selectedSkus.length,
          startPage: pageForSku,
          resumePageData: reusedExistingPage ? firstResumePageData : null,
        });
        if (outcome.challengeDetected || outcome.paused || outcome.stopped || outcome.error) {
          if (outcome.challengeDetected || outcome.paused) {
            await saveResume(
              idx,
              outcome.lastPage || pageForSku,
              activeSearchTabId,
              outcome.resumePageData || null
            );
          } else {
            await enqueueMutation(() => saveState({ resumeContext: null }));
          }
          await finishRunnerOutcome(outcome, "");
          return;
        }

        if ((outcome.totalLinksFound || 0) > 0) {
          await markSkuVisited(sku.skuCode, platform);
        } else {
          await updateRunnerState({
            message: `${sku.skuCode}: không bắt được SP nào (giữ chưa tick ✓ để bạn chạy lại sau).`,
          });
        }

        completedSkus += 1;
        if (idx + 1 < selectedSkus.length && !isRunnerInterrupted()) {
          await updateRunnerState({
            phase: "next_page",
            message: `Xong ${sku.skuCode}, nghỉ ngắn trước khi sang SKU ${idx + 2}/${selectedSkus.length}...`,
          });
          if (!(await sleepWithStop(jitterMs(cfg.delaySec * 1000)))) {
            if (runnerPauseRequested && !runnerStopRequested) {
              await saveResume(idx + 1, 1, activeSearchTabId);
            } else {
              await enqueueMutation(() => saveState({ resumeContext: null }));
            }
            await finishRunnerOutcome(interruptOutcome(), "");
            return;
          }
        }
      }
      await enqueueMutation(() => saveState({ resumeContext: null }));
      await finishRunnerOutcome(
        { ok: true },
        `Hoàn thành ${completedSkus}/${selectedSkus.length} SKU`
      );
    } catch (err) {
      await finishRunnerOutcome({ error: err.message || String(err) }, "");
    } finally {
      activeRunnerPromise = null;
    }
  })();

  return getState();
}

async function resumeAutoRunner(configOverride = null) {
  if (activeRunnerPromise) {
    throw new Error("Phiên tự động vẫn đang chạy.");
  }
  const state = await getState();
  const ctx = state.resumeContext;
  if (!ctx || !ctx.mode) {
    throw new Error("Không có phiên tạm dừng nào để tiếp tục.");
  }
  if (ctx.searchTabId) {
    try {
      const tab = await chrome.tabs.get(ctx.searchTabId);
      if (tab && isChallengeOrLoginUrl(tab.url)) {
        throw new Error(
          "Tab hiện tại vẫn đang ở trang đăng nhập/CAPTCHA. Hãy hoàn tất xác minh trên tab Shopee rồi mới bấm Tiếp tục."
        );
      }
    } catch (err) {
      if (err && /CAPTCHA|xác minh/i.test(err.message || "")) throw err;
    }
  }

  if (ctx.mode === "current_tab") {
    return startAutoCurrentTab(configOverride, {
      searchTabId: ctx.searchTabId,
      startPage: ctx.page || 1,
      initialTabsClosed: ctx.tabsClosed || 0,
      resumePageData: ctx.resumePageData || null,
    });
  }
  return startAutoSkuBatch({
    platform: ctx.platform || "shopee",
    skuCodes: ctx.skuCodes || null,
    config: configOverride,
    resumeOpts: {
      startSkuIndex: ctx.skuIndex || 0,
      startPage: ctx.page || 1,
      searchTabId: ctx.searchTabId || null,
      initialTabsClosed: ctx.tabsClosed || 0,
      resumePageData: ctx.resumePageData || null,
    },
  });
}

async function pauseAutoRunner() {
  if (!activeRunnerPromise) {
    throw new Error("Không có phiên tự động nào đang chạy để tạm dừng.");
  }
  runnerPauseRequested = true;
  const st = await getState();
  if (st.autoRunner && st.autoRunner.phase === "scrolling" && activeSearchTabId) {
    sendTabMessageSafe(activeSearchTabId, { type: "AUTO_SCROLL_STOP" }, 0).catch(() => {});
  }
  await updateRunnerState({
    message: "Đang tạm dừng sau bước hiện tại...",
  });
  return getState();
}

async function stopAutoRunner() {
  runnerStopRequested = true;
  runnerPauseRequested = false;
  if (activeSearchTabId) {
    sendTabMessageSafe(activeSearchTabId, { type: "AUTO_SCROLL_STOP" }, 0).catch(() => {});
  }
  for (const tabId of Array.from(pdpWaiters.keys())) {
    resolvePdpWaiter(tabId, { stopped: true });
  }
  await enqueueMutation(() => saveState({ resumeContext: null }));
  await updateRunnerState({
    running: false,
    phase: "stopped",
    error: null,
    message: activeRunnerPromise
      ? "Đã gửi lệnh dừng — đang dọn tác vụ..."
      : "Đã hủy phiên tạm dừng.",
  });
  return getState();
}

async function markPdpTabCaptured(tabId, url) {
  await enqueueMutation(async () => {
    const state = await getState();
    const next = {
      ...(state.capturedPdpTabs || {}),
      [String(tabId)]: {
        tabId,
        url,
        capturedAt: new Date().toISOString(),
      },
    };
    await saveState({ capturedPdpTabs: next });
  });
}

async function closeCapturedPdpTabs() {
  const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeId = activeTabs && activeTabs[0] ? activeTabs[0].id : null;
  const allTabs = await chrome.tabs.query({});
  const state = await getState();
  const capturedTabs = { ...(state.capturedPdpTabs || {}) };

  const openById = new Map(allTabs.map((t) => [String(t.id), t]));
  const idsToClose = [];

  for (const key of Object.keys(capturedTabs)) {
    const tab = openById.get(key);
    if (!tab) {
      delete capturedTabs[key];
      continue;
    }
    if (tab.id !== activeId && isPdpUrl(tab.url || "")) {
      idsToClose.push(tab.id);
      delete capturedTabs[key];
    }
  }

  if (idsToClose.length > 0) {
    await chrome.tabs.remove(idsToClose);
  }
  await enqueueMutation(() => saveState({ capturedPdpTabs: capturedTabs }));
  return idsToClose.length;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (!msg || !msg.type) {
        sendResponse({ ok: false, error: "Thiếu message type." });
        return;
      }
      switch (msg.type) {
        case "GET_STATE": {
          sendResponse({ ok: true, state: await getState() });
          return;
        }
        case "SET_CONFIG": {
          const patch = {};
          if (typeof msg.apiBaseUrl === "string" && msg.apiBaseUrl.trim()) {
            patch.apiBaseUrl = msg.apiBaseUrl.trim().replace(/\/+$/, "");
          }
          if (typeof msg.autoSync === "boolean") {
            patch.autoSync = msg.autoSync;
          }
          await enqueueMutation(() => saveState(patch));
          sendResponse({ ok: true, state: await getState() });
          return;
        }
        case "SET_AUTO_CONFIG": {
          const cur = await getState();
          const merged = normalizeAutoConfig({ ...(cur.autoConfig || {}), ...(msg.autoConfig || {}) });
          await enqueueMutation(() => saveState({ autoConfig: merged }));
          sendResponse({ ok: true, state: await getState() });
          return;
        }
        case "START_AUTO_CURRENT_TAB": {
          const st = await startAutoCurrentTab(msg.autoConfig || null);
          sendResponse({ ok: true, started: true, state: st });
          return;
        }
        case "START_AUTO_SKU_BATCH": {
          const st = await startAutoSkuBatch({
            platform: msg.platform || "shopee",
            skuCodes: msg.skuCodes || null,
            config: msg.autoConfig || null,
          });
          sendResponse({ ok: true, started: true, state: st });
          return;
        }
        case "PAUSE_AUTO_RUNNER": {
          const st = await pauseAutoRunner();
          sendResponse({ ok: true, state: st });
          return;
        }
        case "STOP_AUTO_RUNNER": {
          const st = await stopAutoRunner();
          sendResponse({ ok: true, state: st });
          return;
        }
        case "RESUME_AUTO_RUNNER": {
          const st = await resumeAutoRunner(msg.autoConfig || null);
          sendResponse({ ok: true, resumed: true, state: st });
          return;
        }
        case "LOGIN": {
          const skus = await loginToErp(msg);
          sendResponse({ ok: true, skuCount: skus.length, state: await getState() });
          return;
        }
        case "LOGOUT": {
          clearTimeout(autoSyncTimer);
          await enqueueMutation(() =>
            saveState({ token: null, user: null, sessionExpired: false })
          );
          sendResponse({ ok: true, state: await getState() });
          return;
        }
        case "LOAD_SKUS": {
          const skus = await loadErpSkus();
          sendResponse({ ok: true, skuCount: skus.length, state: await getState() });
          return;
        }
        case "ITEMS_CAPTURED": {
          const incoming = Array.isArray(msg.items) ? msg.items : [];
          const result = await ingestCapturedItems(incoming);
          const tab = sender && sender.tab;
          if (tab && tab.id && isPdpUrl(tab.url || "") && incoming.length > 0) {
            await markPdpTabCaptured(tab.id, tab.url);
          }
          if (tab && tab.id && pdpWaiters.has(tab.id) && incoming.length > 0) {
            notifyPdpWaiterCaptured(tab.id, incoming);
          }
          sendResponse({ ok: true, ...result });
          return;
        }
        case "CLOSE_CAPTURED_PDP_TABS": {
          const closedCount = await closeCapturedPdpTabs();
          sendResponse({ ok: true, closedCount, state: await getState() });
          return;
        }
        case "SYNC_NOW": {
          const summary = await syncUnsyncedItems(false);
          sendResponse({ ok: true, summary, state: await getState() });
          return;
        }
        case "FORCE_RESYNC_ALL": {
          const summary = await syncUnsyncedItems(true);
          sendResponse({ ok: true, summary, state: await getState() });
          return;
        }
        case "MARK_VISITED": {
          await enqueueMutation(async () => {
            const state = await getState();
            const visitedSkus = { ...(state.visitedSkus || {}) };
            const cur = new Set(visitedSkus[msg.skuCode] || []);
            if (msg.platform) cur.add(msg.platform);
            visitedSkus[msg.skuCode] = Array.from(cur);
            await saveState({ visitedSkus });
          });
          sendResponse({ ok: true, state: await getState() });
          return;
        }
        case "UNMARK_VISITED": {
          await unmarkSkusVisited(msg.skuCodes || (msg.skuCode ? [msg.skuCode] : []), msg.platform);
          sendResponse({ ok: true, state: await getState() });
          return;
        }
        case "CLEAR_CAPTURED": {
          clearTimeout(autoSyncTimer);
          await enqueueMutation(() =>
            saveState({
              capturedMap: {},
              syncedKeys: {},
              prunedSyncedCount: 0,
              capturedPdpTabs: {},
              pdpVisitedIds: {},
              lastSyncSummary: null,
            })
          );
          sendResponse({ ok: true, state: await getState() });
          return;
        }
        case "EXPORT_DATA": {
          const state = await getState();
          const items = Object.values(state.capturedMap || {});
          sendResponse({
            ok: true,
            bundle: {
              exportedAtUtc: new Date().toISOString(),
              source: "erp_chrome_extension",
              totalItems: items.length,
              items,
            },
          });
          return;
        }
        default:
          sendResponse({ ok: false, error: `Unknown message type: ${msg.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();
  return true;
});
