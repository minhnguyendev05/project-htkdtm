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
  autoSync: true,
  lastSyncSummary: null,
};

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

function enqueueMutation(fn) {
  const next = storageQueue.then(fn, fn);
  storageQueue = next.catch(() => {});
  return next;
}

async function getState() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULT_STATE));
  return { ...DEFAULT_STATE, ...stored };
}

async function saveState(patch) {
  await chrome.storage.local.set(patch);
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

    await saveState({ capturedMap, syncedKeys });

    const unsyncedTotal = Object.keys(capturedMap).filter((k) => !syncedKeys[k]).length;
    return {
      addedCount,
      updatedCount,
      totalCaptured: Object.keys(capturedMap).length,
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
      await saveState({
        capturedMap: freshCaptured,
        syncedKeys: freshSynced,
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
    if ((state.erpSkus || []).length > 0 && Object.keys(state.capturedMap || {}).length > 0) {
      await saveState({
        capturedMap: recomputeMatchesOnMap(state.capturedMap, state.erpSkus),
      });
    } else {
      await updateBadge();
    }
  }).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  updateBadge().catch(() => {});
});

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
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
        case "CLEAR_CAPTURED": {
          clearTimeout(autoSyncTimer);
          await enqueueMutation(() =>
            saveState({
              capturedMap: {},
              syncedKeys: {},
              capturedPdpTabs: {},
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
