/* Passive bridge receiver + DOM/JSON-LD reader for Shopee, Lazada, and TikTok Shop. */
(function () {
  "use strict";

  const H = globalThis.ErpClipperHelpers;
  if (!H) return;

  const platform = H.detectPlatformFromHost(window.location.hostname);
  if (!platform) return;

  const sentFingerprints = new Map();
  const bridgePageItems = new Map();
  let bridgeItemsHref = window.location.href;
  let scanTimer = null;
  let scrollTimer = null;
  let smoothScrollTimer = null;
  let isSmoothScrolling = false;
  let autoScrollAborted = false;
  let domObserver = null;
  let extensionInvalidated = false;
  let lastScannedHref = window.location.href;

  function showCustomToast(msg) {
    if (!msg || !document.body) return;
    let toast = document.getElementById("erp-clipper-toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "erp-clipper-toast";
      Object.assign(toast.style, {
        position: "fixed",
        right: "16px",
        bottom: "16px",
        zIndex: "2147483647",
        background: "#0f766e",
        color: "#ffffff",
        fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
        fontSize: "12px",
        fontWeight: "600",
        padding: "8px 12px",
        borderRadius: "9999px",
        boxShadow: "0 6px 20px rgba(15, 23, 42, 0.25)",
        pointerEvents: "none",
        opacity: "0",
        transition: "opacity 0.2s ease",
      });
      document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.style.opacity = "1";
    window.clearTimeout(toast._hideTimer);
    toast._hideTimer = window.setTimeout(() => {
      toast.style.opacity = "0";
    }, 2600);
  }

  function showToast(addedCount, upgradedCount) {
    if (!addedCount && !upgradedCount) return;
    const msg =
      addedCount > 0
        ? `ERP Clipper: +${addedCount} sản phẩm (${platform.toUpperCase()})`
        : `ERP Clipper: cập nhật ${upgradedCount} sp (${platform.toUpperCase()})`;
    showCustomToast(msg);
  }

  function stopSmoothScroll(reasonText) {
    if (smoothScrollTimer) {
      window.clearInterval(smoothScrollTimer);
      smoothScrollTimer = null;
    }
    if (isSmoothScrolling) {
      isSmoothScrolling = false;
      runDomScan(false);
      if (reasonText) showCustomToast(reasonText);
    }
  }

  function startSmoothScroll() {
    if (extensionInvalidated || !document.body) return;
    stopSmoothScroll();
    isSmoothScrolling = true;
    showCustomToast("ERP Clipper: Đang cuộn trang hiện tại...");

    let stepCount = 0;
    let stagnantTicks = 0;
    let lastScrollY = window.scrollY;
    let lastHeight = document.documentElement.scrollHeight;

    const abortOnUserInput = (ev) => {
      if (
        ev.type === "keydown" &&
        !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Escape"].includes(
          ev.key
        )
      ) {
        return;
      }
      window.removeEventListener("wheel", abortOnUserInput);
      window.removeEventListener("touchstart", abortOnUserInput);
      window.removeEventListener("keydown", abortOnUserInput);
      stopSmoothScroll("ERP Clipper: Đã dừng cuộn theo thao tác người dùng");
    };
    window.addEventListener("wheel", abortOnUserInput, { passive: true, once: true });
    window.addEventListener("touchstart", abortOnUserInput, { passive: true, once: true });
    window.addEventListener("keydown", abortOnUserInput);

    smoothScrollTimer = window.setInterval(() => {
      if (!isSmoothScrolling || extensionInvalidated) {
        stopSmoothScroll();
        return;
      }
      stepCount += 1;
      window.scrollBy({ top: 480, behavior: "smooth" });
      if (stepCount % 2 === 0) runDomScan(false);

      const curY = window.scrollY;
      const curHeight = document.documentElement.scrollHeight;
      const atBottom = curY + window.innerHeight >= curHeight - 20;
      if (atBottom && Math.abs(curY - lastScrollY) < 4 && curHeight === lastHeight) {
        stagnantTicks += 1;
      } else {
        stagnantTicks = 0;
      }
      lastScrollY = curY;
      lastHeight = curHeight;

      if (stagnantTicks >= 3 || stepCount >= 35) {
        window.removeEventListener("wheel", abortOnUserInput);
        window.removeEventListener("touchstart", abortOnUserInput);
        window.removeEventListener("keydown", abortOnUserInput);
        stopSmoothScroll("ERP Clipper: Đã cuộn xong trang này");
      }
    }, 420);
  }

  function itemFingerprint(item) {
    return [
      item.priceVnd,
      item.priceMaxVnd ?? "",
      item.originalPriceVnd ?? "",
      item.sold ?? "",
      item.ratingZeroConfirmed ? "0" : item.ratingStar ?? "",
      item.shopRating ?? "",
      item.shopName ?? "",
      item.brand ?? "",
      item.captureSource ?? "",
    ].join("|");
  }

  function forwardItems(rawCandidates, forceResend = false) {
    if (extensionInvalidated) return 0;
    const dedupPage = new Map();
    for (const raw of rawCandidates || []) {
      const clean = H.sanitizeCapturedItem(raw);
      if (!clean) continue;
      const key = `${clean.platform}:${clean.itemId}`;
      const prev = dedupPage.get(key);
      if (!prev) {
        dedupPage.set(key, clean);
      } else {
        // Merge preferring API over DOM and keeping non-empty metadata
        const preferNew = clean.captureSource === "api" && prev.captureSource !== "api";
        const ratingZero = Boolean(clean.ratingZeroConfirmed || prev.ratingZeroConfirmed);
        dedupPage.set(key, {
          ...prev,
          ...(preferNew ? clean : {}),
          sold: clean.sold ?? prev.sold,
          ratingStar: ratingZero ? undefined : clean.ratingStar ?? prev.ratingStar,
          ratingZeroConfirmed: ratingZero || undefined,
          shopRating: clean.shopRating ?? prev.shopRating,
          shopName: clean.shopName || prev.shopName,
          brand: clean.brand || prev.brand,
          originalPriceVnd: clean.originalPriceVnd ?? prev.originalPriceVnd,
          priceMaxVnd: clean.priceMaxVnd ?? prev.priceMaxVnd,
          hasVariants: clean.hasVariants || prev.hasVariants,
          captureSource: preferNew ? clean.captureSource : prev.captureSource,
        });
      }
    }

    const toSend = [];
    for (const [key, item] of dedupPage.entries()) {
      const fp = itemFingerprint(item);
      if (forceResend || sentFingerprints.get(key) !== fp) {
        sentFingerprints.set(key, fp);
        toSend.push(item);
      }
    }

    if (toSend.length > 0) {
      try {
        chrome.runtime.sendMessage({ type: "ITEMS_CAPTURED", items: toSend }, (resp) => {
          if (chrome.runtime.lastError) return;
          const added = resp && typeof resp.addedCount === "number" ? resp.addedCount : 0;
          const upgraded = resp && typeof resp.updatedCount === "number" ? resp.updatedCount : 0;
          if (added > 0 || upgraded > 0) showToast(added, upgraded);
        });
      } catch (_) {
        extensionInvalidated = true;
        if (domObserver) {
          domObserver.disconnect();
          domObserver = null;
        }
      }
    }
    return toSend.length;
  }

  function recordBridgePageItems(items) {
    if (window.location.href !== bridgeItemsHref) {
      bridgePageItems.clear();
      bridgeItemsHref = window.location.href;
    }
    for (const raw of items || []) {
      const clean = H.sanitizeCapturedItem(raw);
      if (!clean || !clean.url) continue;
      const baseId = String(clean.itemId).split("_v")[0];
      const key = `${clean.platform}:${baseId}`;
      const prev = bridgePageItems.get(key);
      bridgePageItems.set(key, {
        key,
        platform: clean.platform,
        itemId: baseId,
        shopId: clean.shopId || (prev && prev.shopId),
        name: clean.name || (prev && prev.name) || "",
        url: clean.url || (prev && prev.url),
        priceVnd: clean.priceVnd || (prev && prev.priceVnd),
        hasVariants: Boolean(
          clean.hasVariants ||
            (clean.priceMaxVnd && clean.priceMaxVnd > clean.priceVnd) ||
            (prev && prev.hasVariants)
        ),
        shopName: clean.shopName || (prev && prev.shopName) || "",
      });
    }
  }

  function isChallengeOrLoginUrl(urlStr) {
    return /(\/verify\/|\/captcha|\/buyer\/login|\/punish|x5secdata|login\?next=)/i.test(
      String(urlStr || "")
    );
  }

  function detectChallengeInDom() {
    if (isChallengeOrLoginUrl(window.location.href)) {
      return {
        detected: true,
        reason: "URL chuyển sang trang đăng nhập hoặc xác minh tài khoản.",
      };
    }
    if (typeof document !== "undefined" && document.querySelector) {
      const captchaEl = document.querySelector(
        'iframe[src*="captcha" i], iframe[src*="turnstile" i], iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], [id*="captcha" i][class*="modal" i], .secsdk-captcha-drag-wrapper'
      );
      if (captchaEl) {
        return {
          detected: true,
          reason: "Phát hiện khung xác minh CAPTCHA trên trang.",
        };
      }
      if (document.body) {
        const snippet = String(document.body.innerText || "").slice(0, 2500);
        if (
          /(xác minh tài khoản|trượt để xác minh|verify you are human|xác nhận bạn không phải robot|security verification|vui lòng đăng nhập tài khoản)/i.test(
            snippet
          )
        ) {
          return {
            detected: true,
            reason: "Phát hiện yêu cầu xác minh hoặc đăng nhập trên nội dung trang.",
          };
        }
      }
    }
    return { detected: false };
  }

  function isProductPdpUrl(urlStr) {
    const s = String(urlStr || "");
    if (!s.startsWith("https://")) return false;
    if (/shopee\.vn\/.*(?:-i\.\d+\.\d+|product\/\d+\/\d+)/i.test(s)) return true;
    if (/lazada\.vn\/products\/.*-i\d+.*\.html/i.test(s)) return true;
    if (/tiktok\.com\/(?:view\/)?product\/\d{8,}/i.test(s)) return true;
    return false;
  }

  function collectVisiblePageLinks() {
    const ownIds = extractIdsFromUrl(window.location.href);
    const merged = new Map();

    const addCandidate = (cand) => {
      if (!cand || !cand.itemId) return;
      const baseId = String(cand.itemId).split("_v")[0];
      if (ownIds.itemId && baseId === String(ownIds.itemId)) return;
      const plat = cand.platform || platform;
      const cleanUrl = H.sanitizeMarketplaceUrl(cand.url, plat, cand.shopId, baseId);
      if (!cleanUrl || !isProductPdpUrl(cleanUrl)) return;
      const key = `${plat}:${baseId}`;
      const prev = merged.get(key);
      merged.set(key, {
        key,
        platform: plat,
        itemId: baseId,
        name: cand.name || (prev && prev.name) || "",
        url: cleanUrl,
        priceVnd: cand.priceVnd || (prev && prev.priceVnd) || null,
        hasVariants: Boolean(
          cand.hasVariants ||
            (cand.priceMaxVnd && cand.priceMaxVnd > cand.priceVnd) ||
            (prev && prev.hasVariants)
        ),
        shopName: cand.shopName || (prev && prev.shopName) || "",
      });
    };

    if (window.location.href === bridgeItemsHref) {
      for (const item of bridgePageItems.values()) addCandidate(item);
    }

    const domCandidates =
      platform === "shopee"
        ? extractShopeeCards()
        : platform === "lazada"
          ? extractLazadaCards()
          : platform === "tiktok_shop"
            ? extractTikTokItems()
            : [];
    for (const item of domCandidates) addCandidate(item);

    return Array.from(merged.values());
  }

  function isElementDisabled(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute && el.getAttribute("aria-disabled") === "true") return true;
    const cls = String(el.className || "");
    if (/disabled/i.test(cls)) return true;
    return false;
  }

  function findPaginationState() {
    let nextBtn = null;
    let reachedEnd = false;
    let hasNextPage = false;
    let fallbackNextUrl = null;
    let currentPage = 1;
    let totalPages = null;

    if (platform === "shopee" && typeof document !== "undefined" && document.querySelector) {
      let urlPage = 1;
      try {
        const curUrl = new URL(window.location.href);
        if (curUrl.pathname.includes("/search") || curUrl.searchParams.has("keyword")) {
          const p = Number.parseInt(curUrl.searchParams.get("page") || "0", 10);
          if (Number.isFinite(p) && p >= 0) urlPage = p + 1;
        }
      } catch (_) {}
      currentPage = urlPage;

      let miniCur = null;
      let miniTotal = null;
      const miniCurEl = document.querySelector(".shopee-mini-page-controller__current");
      const miniTotalEl = document.querySelector(".shopee-mini-page-controller__total");
      if (miniCurEl && miniTotalEl) {
        const c = Number.parseInt((miniCurEl.innerText || miniCurEl.textContent || "").trim(), 10);
        const t = Number.parseInt((miniTotalEl.innerText || miniTotalEl.textContent || "").trim(), 10);
        if (Number.isFinite(c) && c >= 1) miniCur = c;
        if (Number.isFinite(t) && t >= 1) miniTotal = t;
      } else {
        const stateEl = document.querySelector(".shopee-mini-page-controller__state");
        if (stateEl) {
          const m = (stateEl.innerText || stateEl.textContent || "").trim().match(/(\d+)\s*\/\s*(\d+)/);
          if (m) {
            miniCur = Number.parseInt(m[1], 10);
            miniTotal = Number.parseInt(m[2], 10);
          }
        }
      }

      const btn = document.querySelector(
        'button.shopee-icon-button--right, a.shopee-icon-button--right, button.shopee-mini-page-controller__next-btn, button[aria-label*="Next" i]'
      );
      const container =
        document.querySelector(".shopee-page-controller") || (btn && btn.parentElement) || null;
      const pageNums = [];
      let hasEllipsis = false;
      let activeBtnPage = null;

      if (container && container.querySelectorAll) {
        for (const node of container.querySelectorAll("button, a")) {
          const txt = String(node.innerText ?? node.textContent ?? "").trim();
          if (txt === "..." || txt === "…") {
            hasEllipsis = true;
          } else if (/^\d+$/.test(txt)) {
            const num = Number.parseInt(txt, 10);
            if (Number.isFinite(num) && num >= 1) {
              pageNums.push(num);
              const cls = String(node.className || "");
              const ariaCur = node.getAttribute && node.getAttribute("aria-current");
              if (cls.includes("shopee-button-solid--primary") || ariaCur === "true" || ariaCur === "page") {
                activeBtnPage = num;
              }
            }
          }
        }
      }

      const maxNum = pageNums.length > 0 ? Math.max(...pageNums) : 0;
      if (miniTotal !== null && miniTotal >= 1) {
        totalPages = Math.max(miniTotal, maxNum);
      } else if (pageNums.length > 0 && !hasEllipsis) {
        totalPages = maxNum;
      }

      if (miniCur !== null && miniCur >= 1) {
        currentPage = miniCur;
      } else if (activeBtnPage !== null) {
        currentPage = activeBtnPage;
      }

      if (totalPages !== null && currentPage >= totalPages) {
        reachedEnd = true;
        hasNextPage = false;
        nextBtn = null;
        fallbackNextUrl = null;
      } else if (btn && isElementDisabled(btn)) {
        reachedEnd = true;
        hasNextPage = false;
        fallbackNextUrl = null;
        if (totalPages === null) totalPages = currentPage;
      } else {
        if (btn) {
          nextBtn = btn;
          hasNextPage = true;
        }
        try {
          const u = new URL(window.location.href);
          if (u.pathname.includes("/search") || u.searchParams.has("keyword")) {
            const cur = Number.parseInt(u.searchParams.get("page") || "0", 10);
            if (Number.isFinite(cur) && cur >= 0) {
              u.searchParams.set("page", String(cur + 1));
              fallbackNextUrl = u.toString();
              hasNextPage = true;
            }
          }
        } catch (_) {}
      }
    } else if (platform === "lazada" && typeof document !== "undefined" && document.querySelector) {
      const li = document.querySelector("li.ant-pagination-next");
      const itemEls = document.querySelectorAll("li.ant-pagination-item");
      const pageNums = [];
      let activeNum = null;
      for (const el of itemEls) {
        const num = Number.parseInt(String(el.innerText ?? el.textContent ?? "").trim(), 10);
        if (Number.isFinite(num) && num >= 1) {
          pageNums.push(num);
          if (String(el.className || "").includes("ant-pagination-item-active")) {
            activeNum = num;
          }
        }
      }
      const hasEllipsis = Boolean(document.querySelector("li.ant-pagination-jump-next"));
      if (pageNums.length > 0 && !hasEllipsis) {
        totalPages = Math.max(...pageNums);
      }
      if (activeNum !== null) {
        currentPage = activeNum;
      } else {
        try {
          const curU = new URL(window.location.href);
          const p = Number.parseInt(curU.searchParams.get("page") || "1", 10);
          if (Number.isFinite(p) && p >= 1) currentPage = p;
        } catch (_) {}
      }

      if ((totalPages !== null && currentPage >= totalPages) || (li && isElementDisabled(li))) {
        reachedEnd = true;
        hasNextPage = false;
        if (totalPages === null) totalPages = currentPage;
      } else {
        if (li) {
          nextBtn = li.querySelector("button, a") || li;
          hasNextPage = true;
        }
        try {
          const u = new URL(window.location.href);
          const cur = Number.parseInt(u.searchParams.get("page") || "1", 10);
          if (Number.isFinite(cur) && cur >= 1) {
            u.searchParams.set("page", String(cur + 1));
            fallbackNextUrl = u.toString();
            hasNextPage = true;
          }
        } catch (_) {}
      }
    }

    return { hasNextPage, reachedEnd, currentPage, totalPages, nextBtn, fallbackNextUrl };
  }

  function goToNextPage() {
    const challenge = detectChallengeInDom();
    if (challenge.detected) {
      return { ok: false, challengeDetected: true, reason: challenge.reason };
    }
    const pag = findPaginationState();
    if (pag.reachedEnd) {
      return { ok: false, reachedEnd: true };
    }
    if (pag.nextBtn && typeof pag.nextBtn.click === "function") {
      try {
        if (typeof pag.nextBtn.scrollIntoView === "function") {
          pag.nextBtn.scrollIntoView({ block: "center", behavior: "smooth" });
        }
        pag.nextBtn.click();
        return { ok: true, method: "click" };
      } catch (_) {}
    }
    if (pag.fallbackNextUrl) {
      return { ok: true, method: "url", nextUrl: pag.fallbackNextUrl };
    }
    return { ok: false, reachedEnd: true };
  }

  function autoScrollAndCollect(options = {}) {
    return new Promise((resolve) => {
      if (extensionInvalidated || !document.body) {
        resolve({ ok: false, stopped: true, challengeDetected: false, links: [] });
        return;
      }
      const initialChallenge = detectChallengeInDom();
      if (initialChallenge.detected) {
        resolve({
          ok: false,
          stopped: false,
          challengeDetected: true,
          reason: initialChallenge.reason,
          links: [],
        });
        return;
      }

      stopSmoothScroll();
      autoScrollAborted = false;
      isSmoothScrolling = true;
      showCustomToast("ERP Clipper: Đang tự cuộn thu thập trang...");
      try {
        window.scrollTo(0, 0);
      } catch (_) {}

      const stepDelayMs = Number(options.stepDelayMs) > 0 ? Number(options.stepDelayMs) : 360;
      const settleMs = Number(options.settleMs) >= 0 ? Number(options.settleMs) : 700;
      const maxSteps = Number(options.maxSteps) > 0 ? Number(options.maxSteps) : 36;
      let stepCount = 0;
      let stagnantTicks = 0;
      let targetY = 0;
      let lastScrollY = window.scrollY;
      let lastHeight = document.documentElement ? document.documentElement.scrollHeight : 0;

      const finish = (stopped, challenge) => {
        if (smoothScrollTimer) {
          window.clearInterval(smoothScrollTimer);
          smoothScrollTimer = null;
        }
        isSmoothScrolling = false;
        if (challenge && challenge.detected) {
          showCustomToast("ERP Clipper: Tạm dừng — cần xác minh/đăng nhập");
          resolve({
            ok: false,
            stopped: false,
            challengeDetected: true,
            reason: challenge.reason,
            links: [],
          });
          return;
        }
        if (stopped) {
          runDomScan(false);
          const links = collectVisiblePageLinks();
          const pag = findPaginationState();
          resolve({
            ok: true,
            stopped: true,
            challengeDetected: false,
            links,
            hasNextPage: pag.hasNextPage,
            reachedEnd: pag.reachedEnd,
            currentPage: pag.currentPage,
            totalPages: pag.totalPages,
          });
          return;
        }
        window.setTimeout(() => {
          const postChallenge = detectChallengeInDom();
          if (postChallenge.detected) {
            resolve({
              ok: false,
              stopped: false,
              challengeDetected: true,
              reason: postChallenge.reason,
              links: [],
            });
            return;
          }
          runDomScan(true);
          const links = collectVisiblePageLinks();
          const pag = findPaginationState();
          showCustomToast(`ERP Clipper: Đã cuộn xong (${links.length} SP)`);
          resolve({
            ok: true,
            stopped: autoScrollAborted,
            challengeDetected: false,
            links,
            hasNextPage: pag.hasNextPage,
            reachedEnd: pag.reachedEnd,
            currentPage: pag.currentPage,
            totalPages: pag.totalPages,
          });
        }, settleMs);
      };

      smoothScrollTimer = window.setInterval(() => {
        if (autoScrollAborted || !isSmoothScrolling || extensionInvalidated) {
          finish(true, null);
          return;
        }
        const ch = detectChallengeInDom();
        if (ch.detected) {
          finish(false, ch);
          return;
        }
        stepCount += 1;
        const curHeightBefore = document.documentElement ? document.documentElement.scrollHeight : 0;
        const nextY = curHeightBefore > 0 ? Math.min(targetY + 480, curHeightBefore) : targetY + 480;
        targetY = nextY;
        try {
          if (typeof window.scrollTo === "function") {
            window.scrollTo(0, targetY);
          } else {
            window.scrollBy(0, 480);
          }
        } catch (_) {}
        if (stepCount % 2 === 0) runDomScan(false);

        const curY = window.scrollY;
        const curHeight = document.documentElement ? document.documentElement.scrollHeight : 0;
        const viewH = Math.max(window.innerHeight || 0, 600);
        const atBottom = curY + viewH >= curHeight - 24;
        if (atBottom && Math.abs(curY - lastScrollY) < 4 && curHeight === lastHeight) {
          stagnantTicks += 1;
        } else {
          stagnantTicks = 0;
        }
        lastScrollY = curY;
        lastHeight = curHeight;

        if (stagnantTicks >= 3 || stepCount >= maxSteps) {
          finish(false, null);
        }
      }, stepDelayMs);
    });
  }

  // Receive passive MAIN-world JSON bridge events immediately at document_start
  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin || !event.data) return;
    if (event.data.source === "ERP_CLIPPER_BRIDGE" && Array.isArray(event.data.items)) {
      recordBridgePageItems(event.data.items);
      forwardItems(event.data.items, false);
    }
  });
  window.postMessage({ source: "ERP_CLIPPER_READY" }, window.location.origin);

  function extractIdsFromUrl(urlStr) {
    const str = String(urlStr || "");
    if (platform === "shopee") {
      let m = str.match(/-i\.(\d+)\.(\d+)/);
      if (m) return { shopId: m[1], itemId: m[2] };
      m = str.match(/\/product\/(\d+)\/(\d+)/);
      if (m) return { shopId: m[1], itemId: m[2] };
    } else if (platform === "lazada") {
      const m = str.match(/-i(\d+)(?:-s(\d+))?/);
      if (m) return { shopId: undefined, itemId: m[1] };
    } else if (platform === "tiktok_shop") {
      const m = str.match(/\/(?:view\/)?product\/(\d{8,})/);
      if (m) return { shopId: undefined, itemId: m[1] };
    }
    return { shopId: undefined, itemId: undefined };
  }

  function extractJsonLdProducts() {
    const results = [];
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      try {
        const parsed = JSON.parse(s.textContent || "");
        const nodes = Array.isArray(parsed)
          ? parsed
          : parsed && Array.isArray(parsed["@graph"])
            ? parsed["@graph"]
            : [parsed];
        for (const node of nodes) {
          if (!node || typeof node !== "object" || node["@type"] !== "Product") continue;
          const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
          const price = offers ? H.parseVndPrice(offers.price || offers.lowPrice) : null;
          const itemUrl = node.url || (offers && offers.url) || window.location.href;
          const ids = extractIdsFromUrl(itemUrl);
          const itemId =
            (node.productID && String(node.productID)) ||
            (node.sku && String(node.sku)) ||
            ids.itemId;
          if (node.name && price && itemId) {
            const agg = node.aggregateRating;
            let ratingVal;
            if (
              agg &&
              (Number(agg.ratingCount) === 0 ||
                Number(agg.reviewCount) === 0 ||
                Number(agg.ratingValue) === 0)
            ) {
              ratingVal = null;
            } else if (agg && agg.ratingValue) {
              ratingVal = H.parseRating(agg.ratingValue);
            }
            const brandName =
              typeof node.brand === "string"
                ? node.brand
                : node.brand && node.brand.name
                  ? node.brand.name
                  : undefined;
            const highPrice = offers ? H.parseVndPrice(offers.highPrice) : null;
            const priceMaxVnd = highPrice && highPrice > price ? highPrice : undefined;
            results.push({
              platform,
              itemId: String(itemId),
              shopId: ids.shopId,
              name: String(node.name),
              priceVnd: price,
              priceMaxVnd,
              hasVariants: Boolean(priceMaxVnd),
              ratingStar: ratingVal,
              brand: brandName,
              url: itemUrl,
              captureSource: "jsonld",
            });
          }
        }
      } catch (_) {}
    }
    return results;
  }

  function extractNumberTokens(text) {
    const matches = [];
    const normalized = String(text || "").replace(/\s+/g, " ");
    // Match VND numbers while skipping truncated values like "2.5...₫" or "920.0...₫"
    const regex =
      /(?:₫|đ)\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,9})(?!\s*(?:\.\.\.|…))|(\d{1,3}(?:[.,]\d{3})+|\d{4,9})(?!\s*(?:\.\.\.|…))\s*(?:₫|đ|vnd)/gi;
    let m;
    while ((m = regex.exec(normalized)) !== null) {
      const val = H.parseVndPrice(m[1] || m[2]);
      if (val && !matches.includes(val)) matches.push(val);
    }
    return matches;
  }

  function findPricesInElement(el) {
    if (!el) return { priceVnd: null, priceMaxVnd: undefined, originalPriceVnd: undefined };

    let struckOriginal;
    const strikeNodes = el.querySelectorAll(
      'del, s, [style*="line-through"], [class*="line-through"], [class*="pdp-price_type_deleted"]'
    );
    for (const node of strikeNodes) {
      const vals = extractNumberTokens(node.innerText || node.textContent || "");
      if (vals.length > 0) {
        struckOriginal = Math.max(...vals);
        break;
      }
    }

    // Also inspect computed CSS text-decoration-line for Shopee obfuscated strikethrough classes
    if (!struckOriginal) {
      const candidates = el.querySelectorAll("span, div");
      let checked = 0;
      for (const node of candidates) {
        if (checked > 35) break;
        if (node.children.length > 1) continue;
        const txt = (node.innerText || node.textContent || "").trim();
        if (!txt || txt.length > 24 || !/\d/.test(txt)) continue;
        checked += 1;
        try {
          const deco = window.getComputedStyle(node).textDecorationLine || "";
          if (deco.includes("line-through")) {
            const vals = extractNumberTokens(txt);
            if (vals.length > 0) {
              struckOriginal = Math.max(...vals);
              break;
            }
          }
        } catch (_) {}
      }
    }

    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ");
    const allPrices = extractNumberTokens(text);
    if (allPrices.length === 0) {
      return { priceVnd: null, priceMaxVnd: undefined, originalPriceVnd: undefined };
    }

    const activePrices = struckOriginal
      ? allPrices.filter((p) => p !== struckOriginal)
      : allPrices;
    const pool = activePrices.length > 0 ? activePrices : allPrices;
    const sorted = [...pool].sort((a, b) => a - b);
    const priceVnd = sorted[0];

    const hasDiscountBadge = /(?:^|\s)-\s*\d{1,2}\s*%/.test(text);
    const isRangeText = /(?:₫|đ)?\s*\d[\d.,]+\s*(?:[-–~])\s*(?:₫|đ)?\s*\d[\d.,]+/.test(text);

    let priceMaxVnd;
    let originalPriceVnd =
      struckOriginal && struckOriginal > priceVnd ? struckOriginal : undefined;

    if (!originalPriceVnd && hasDiscountBadge && sorted.length >= 2) {
      // With a -XX% discount badge, higher price on the card is the original price
      const candidateOrig = sorted[sorted.length - 1];
      if (candidateOrig > priceVnd) originalPriceVnd = candidateOrig;
    } else if (isRangeText && sorted.length >= 2 && sorted[sorted.length - 1] > priceVnd) {
      priceMaxVnd = sorted[sorted.length - 1];
    }

    return {
      priceVnd,
      priceMaxVnd,
      originalPriceVnd,
      hasVariants: Boolean(priceMaxVnd),
    };
  }

  function extractSoldFromText(text) {
    if (!text) return undefined;
    const normalized = String(text).replace(/\s+/g, " ");
    let m = normalized.match(/(?:đã bán|sold)\s*:?\s*([\d.,]+\s*(?:k|tr|m)?\+?)/i);
    if (m) return H.parseSoldCount(m[1]);
    m = normalized.match(/([\d.,]+\s*(?:k|tr|m)?)\+?\s*(?:đã bán|sold)/i);
    return m ? H.parseSoldCount(m[1]) : undefined;
  }

  function extractRatingFromElement(el) {
    if (!el) return undefined;
    const rawText = (el.innerText || el.textContent || "").replace(/\s+/g, " ");
    if (/(?:no ratings yet|chưa có đánh giá|0\s*out of\s*5)/i.test(rawText)) {
      return null;
    }
    // Strip shop ratings ("4.9 Shop Rating") and hardware versions ("Bluetooth 5.0", "USB 3.0")
    const cleaned = rawText
      .replace(/[1-5](?:[.,]\d+)?\s*(?:shop rating|đánh giá shop)/gi, " ")
      .replace(/(?:bluetooth|bt|usb|hdmi|wifi|wi-fi|version|ver|pcie|gen)\s*\d+(?:\.\d+)?/gi, " ");
    const match = cleaned.match(/(?:^|\s)([34]\.\d|5\.0)(?=\s|$|\n)/);
    if (match) return H.parseRating(match[1]);
    return undefined;
  }

  function extractShopRatingFromElement(el) {
    if (!el) return undefined;
    const rawText = (el.innerText || el.textContent || "").replace(/\s+/g, " ");
    const match = rawText.match(/([1-5](?:[.,]\d+)?)\s*(?:shop rating|đánh giá shop)/i);
    if (match) return H.parseRating(match[1]);
    return undefined;
  }

  function findPdpHeaderContainer(h1) {
    if (!h1) return null;
    let cur = h1.parentElement;
    for (let depth = 0; depth < 6 && cur; depth++) {
      if (cur === document.body || cur === document.documentElement) break;
      const linkCount = cur.querySelectorAll(
        'a[href*="-i."], a[href*="/product/"], a[href*="/view/product/"]'
      ).length;
      if (linkCount > 4) break;
      if (extractNumberTokens(cur.innerText || cur.textContent || "").length > 0) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function extractShopeeCards() {
    const items = [];
    const anchors = document.querySelectorAll('a[href*="-i."], a[href*="/product/"]');
    for (const a of anchors) {
      const href = a.getAttribute("href") || "";
      const absUrl = href.startsWith("http") ? href : `${window.location.origin}${href}`;
      const ids = extractIdsFromUrl(absUrl);
      if (!ids.itemId) continue;

      const card = a.closest('[data-sqe="item"], li, .shopee-search-item-result__item') || a;
      const priceInfo = findPricesInElement(card);
      if (!priceInfo.priceVnd) continue;

      let title = "";
      const img = card.querySelector("img[alt]");
      if (img && img.getAttribute("alt") && img.getAttribute("alt").trim().length >= 8) {
        title = img.getAttribute("alt").trim();
      } else {
        const lines = (card.innerText || "")
          .split("\n")
          .map((l) => l.trim())
          .filter(
            (l) =>
              l.length >= 10 &&
              !/^(₫|đ|yêu thích|mall|đã bán|tài trợ|shop nổi bật|rẻ vô địch)/i.test(l)
          );
        if (lines.length > 0) title = lines[0];
      }
      if (!title) continue;

      items.push({
        platform: "shopee",
        itemId: ids.itemId,
        shopId: ids.shopId,
        name: title,
        ...priceInfo,
        sold: extractSoldFromText(card.innerText || ""),
        ratingStar: extractRatingFromElement(card),
        shopRating: extractShopRatingFromElement(card),
        url: absUrl,
        captureSource: "dom",
      });
    }

    const pageIds = extractIdsFromUrl(window.location.href);
    if (pageIds.itemId) {
      const h1 = document.querySelector("h1");
      const metaTitle = document.querySelector('meta[property="og:title"]');
      const title =
        (h1 && h1.innerText.trim()) ||
        (metaTitle && metaTitle.getAttribute("content")) ||
        "";
      const pdpBox = findPdpHeaderContainer(h1);
      if (pdpBox && title) {
        const priceInfo = findPricesInElement(pdpBox);
        if (priceInfo.priceVnd) {
          items.push({
            platform: "shopee",
            itemId: pageIds.itemId,
            shopId: pageIds.shopId,
            name: title.replace(/\s*\|\s*Shopee Việt Nam$/i, "").trim(),
            ...priceInfo,
            sold: extractSoldFromText((pdpBox && pdpBox.innerText) || ""),
            ratingStar: extractRatingFromElement(pdpBox),
            shopRating: extractShopRatingFromElement(pdpBox),
            url: window.location.href,
            captureSource: "dom",
          });
        }
      }
    }
    return items;
  }

  function extractLazadaCards() {
    const items = [];
    const cards = document.querySelectorAll(
      '[data-qa-locator="product-item"], a[href*="-i"][href*=".html"]'
    );
    for (const el of cards) {
      const anchor = el.tagName === "A" ? el : el.querySelector('a[href*="-i"][href*=".html"]');
      if (!anchor) continue;
      const href = anchor.getAttribute("href") || "";
      const absUrl = href.startsWith("//")
        ? `https:${href}`
        : href.startsWith("http")
          ? href
          : `${window.location.origin}${href}`;
      const ids = extractIdsFromUrl(absUrl);
      if (!ids.itemId) continue;

      const priceInfo = findPricesInElement(el);
      if (!priceInfo.priceVnd) continue;

      const titleAttr = anchor.getAttribute("title");
      const img = el.querySelector("img[alt]");
      const title =
        (titleAttr && titleAttr.trim()) ||
        (img && img.getAttribute("alt") && img.getAttribute("alt").trim()) ||
        (el.innerText || "").split("\n").find((l) => l.trim().length >= 10) ||
        "";
      if (!title) continue;

      items.push({
        platform: "lazada",
        itemId: ids.itemId,
        name: title.trim(),
        ...priceInfo,
        sold: extractSoldFromText(el.innerText || ""),
        ratingStar: extractRatingFromElement(el),
        url: absUrl,
        captureSource: "dom",
      });
    }

    const pageIds = extractIdsFromUrl(window.location.href);
    if (pageIds.itemId) {
      const h1 = document.querySelector("h1.pdp-mod-product-badge-title, h1");
      const priceEl = document.querySelector(".pdp-price_type_normal, .pdp-product-price");
      const origEl = document.querySelector(".pdp-price_type_deleted");
      const sellerEl = document.querySelector(".seller-name__detail-name, .pdp-seller-info-pc a");
      const priceVnd = priceEl ? H.parseVndPrice(priceEl.innerText) : null;
      const origVnd = origEl ? H.parseVndPrice(origEl.innerText) : undefined;
      if (h1 && priceVnd) {
        items.push({
          platform: "lazada",
          itemId: pageIds.itemId,
          name: h1.innerText.trim(),
          priceVnd,
          originalPriceVnd: origVnd && origVnd > priceVnd ? origVnd : undefined,
          shopName: sellerEl ? sellerEl.innerText.trim() : undefined,
          url: window.location.href,
          captureSource: "dom",
        });
      }
    }
    return items;
  }

  function extractTikTokItems() {
    const items = [];
    const hydration = document.getElementById("__UNIVERSAL_DATA_FOR_REHYDRATION__");
    if (hydration && hydration.textContent) {
      try {
        const rootObj = JSON.parse(hydration.textContent);
        const queue = [rootObj];
        let visited = 0;
        while (queue.length > 0 && visited < 4000) {
          const cur = queue.shift();
          visited += 1;
          if (!cur || typeof cur !== "object") continue;
          if (Array.isArray(cur)) {
            for (const v of cur) if (v && typeof v === "object") queue.push(v);
            continue;
          }
          const pid = cur.product_id || cur.productId;
          const pname = cur.title || cur.product_name;
          const pprice =
            (cur.price && (cur.price.sale_price || cur.price.min_price || cur.price.price)) ||
            cur.sale_price ||
            cur.min_price;
          if (pid && pname && pprice) {
            const eff = H.parseVndPrice(pprice);
            if (eff) {
              items.push({
                platform: "tiktok_shop",
                itemId: String(pid),
                name: String(pname),
                priceVnd: eff,
                sold: H.parseSoldCount(cur.sold_count || cur.sales_count),
                shopName:
                  (cur.seller && (cur.seller.name || cur.seller.shop_name)) || cur.shop_name,
                url: `https://shop.tiktok.com/view/product/${pid}`,
                captureSource: "api",
              });
            }
          }
          for (const key of Object.keys(cur)) {
            const val = cur[key];
            if (val && typeof val === "object") queue.push(val);
          }
        }
      } catch (_) {}
    }

    const anchors = document.querySelectorAll('a[href*="/view/product/"], a[href*="/product/"]');
    for (const a of anchors) {
      const href = a.getAttribute("href") || "";
      const absUrl = href.startsWith("http") ? href : `${window.location.origin}${href}`;
      const ids = extractIdsFromUrl(absUrl);
      if (!ids.itemId) continue;

      const card = a.closest("[data-e2e], article, section, li, div") || a;
      const priceInfo = findPricesInElement(card);
      if (!priceInfo.priceVnd) continue;

      const lines = (card.innerText || "")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length >= 8 && !/^(₫|đ|\d|đã bán)/i.test(l));
      const title = lines[0] || "";
      if (!title) continue;

      items.push({
        platform: "tiktok_shop",
        itemId: ids.itemId,
        name: title,
        ...priceInfo,
        sold: extractSoldFromText(card.innerText || ""),
        ratingStar: extractRatingFromElement(card),
        shopRating: extractShopRatingFromElement(card),
        url: absUrl,
        captureSource: "dom",
      });
    }

    const pageIds = extractIdsFromUrl(window.location.href);
    if (pageIds.itemId) {
      const h1 = document.querySelector("h1");
      const pdpBox = findPdpHeaderContainer(h1);
      if (pdpBox && h1) {
        const priceInfo = findPricesInElement(pdpBox);
        if (priceInfo.priceVnd) {
          items.push({
            platform: "tiktok_shop",
            itemId: pageIds.itemId,
            name: h1.innerText.trim(),
            ...priceInfo,
            sold: extractSoldFromText(pdpBox.innerText || ""),
            ratingStar: extractRatingFromElement(pdpBox),
            shopRating: extractShopRatingFromElement(pdpBox),
            url: window.location.href,
            captureSource: "dom",
          });
        }
      }
    }
    return items;
  }

  function runDomScan(forceResend = false) {
    if (extensionInvalidated || !document.body) return 0;
    const rawCandidates = [...extractJsonLdProducts()];
    if (platform === "shopee") rawCandidates.push(...extractShopeeCards());
    else if (platform === "lazada") rawCandidates.push(...extractLazadaCards());
    else if (platform === "tiktok_shop") rawCandidates.push(...extractTikTokItems());
    return forwardItems(rawCandidates, forceResend);
  }

  function scheduleDomScan() {
    if (extensionInvalidated) return;
    if (window.location.href !== lastScannedHref) {
      lastScannedHref = window.location.href;
    }
    window.clearTimeout(scanTimer);
    scanTimer = window.setTimeout(() => runDomScan(false), 600);
  }

  function initDomObservers() {
    if (extensionInvalidated) return;
    window.postMessage({ source: "ERP_CLIPPER_READY" }, window.location.origin);
    window.setTimeout(() => runDomScan(false), 900);
    if (document.body) {
      domObserver = new MutationObserver(() => scheduleDomScan());
      domObserver.observe(document.body, { childList: true, subtree: true });
    }
    window.addEventListener(
      "scroll",
      () => {
        if (extensionInvalidated || scrollTimer) return;
        scrollTimer = window.setTimeout(() => {
          scrollTimer = null;
          runDomScan(false);
        }, 600);
      },
      { passive: true }
    );
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "SCAN_NOW") {
      window.postMessage({ source: "ERP_CLIPPER_READY" }, window.location.origin);
      const count = runDomScan(true);
      sendResponse({ ok: true, count });
      return true;
    }
    if (msg && msg.type === "SMOOTH_SCROLL_START") {
      startSmoothScroll();
      sendResponse({ ok: true, scrolling: true });
      return true;
    }
    if (msg && msg.type === "SMOOTH_SCROLL_STOP") {
      stopSmoothScroll("ERP Clipper: Đã dừng cuộn");
      sendResponse({ ok: true, scrolling: false });
      return true;
    }
    if (msg && msg.type === "GET_SCROLL_STATUS") {
      sendResponse({ ok: true, scrolling: isSmoothScrolling });
      return true;
    }
    if (msg && msg.type === "CHECK_CHALLENGE") {
      sendResponse({ ok: true, ...detectChallengeInDom() });
      return true;
    }
    if (msg && msg.type === "AUTO_SCROLL_AND_COLLECT") {
      autoScrollAndCollect(msg.options || {}).then((result) => {
        try {
          sendResponse(result);
        } catch (_) {}
      });
      return true;
    }
    if (msg && msg.type === "AUTO_SCROLL_STOP") {
      autoScrollAborted = true;
      stopSmoothScroll("ERP Clipper: Đã dừng tự động");
      sendResponse({ ok: true, scrolling: false });
      return true;
    }
    if (msg && msg.type === "GO_NEXT_PAGE") {
      sendResponse(goToNextPage());
      return true;
    }
    if (msg && msg.type === "GET_PAGINATION_STATE") {
      const pag = findPaginationState();
      sendResponse({
        ok: true,
        hasNextPage: pag.hasNextPage,
        reachedEnd: pag.reachedEnd,
        currentPage: pag.currentPage,
        totalPages: pag.totalPages,
      });
      return true;
    }
    return false;
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initDomObservers, { once: true });
  } else {
    initDomObservers();
  }
})();
