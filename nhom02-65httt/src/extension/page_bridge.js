/* Passive MAIN-world JSON observer for Shopee, Lazada, and TikTok Shop pages.
 * Strictly read-only: taps already-loaded marketplace search/PDP responses without
 * sending extra requests, modifying traffic, or interacting with UI controls.
 */
(function (root) {
  "use strict";

  function parseShopeeNumPrice(raw) {
    if (raw == null) return null;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      const val = raw > 500_000_000 ? Math.round(raw / 100_000) : Math.round(raw);
      return val >= 1000 && val <= 500_000_000 ? val : null;
    }
    const str = String(raw).trim();
    if (!str) return null;
    if (/^\d+(?:[.,]\d+)?\s*(?:\.\.\.|…)/.test(str)) return null;

    // Vietnamese thousands-grouped integer first ("550.760", "1.082.767", "650,000")
    if (/^\d{1,3}(?:[.,]\d{3})+$/.test(str)) {
      const val = Number.parseInt(str.replace(/[.,]/g, ""), 10);
      return Number.isFinite(val) && val >= 1000 && val <= 500_000_000 ? val : null;
    }
    // Pure integer (including Shopee micro-unit integer strings) or 1-2 decimal string
    if (/^\d{4,15}(?:\.\d{1,2})?$/.test(str)) {
      const n = Number(str);
      if (!Number.isFinite(n) || n <= 0) return null;
      const val = n > 500_000_000 ? Math.round(n / 100_000) : Math.round(n);
      return val >= 1000 && val <= 500_000_000 ? val : null;
    }
    const m = str.match(/(\d{1,3}(?:[.,]\d{3})+|\d{4,9})(?!\s*(?:\.\.\.|…))/);
    if (!m) return null;
    const parsed = Number.parseInt(m[1].replace(/[.,]/g, ""), 10);
    return Number.isFinite(parsed) && parsed >= 1000 && parsed <= 500_000_000 ? parsed : null;
  }

  function parseCount(raw) {
    if (raw == null) return undefined;
    if (typeof raw === "number") {
      return Number.isFinite(raw) && raw >= 0 ? Math.min(2_147_483_647, Math.round(raw)) : undefined;
    }
    const text = String(raw).trim().toLowerCase();
    if (!text) return undefined;
    const scaled = text.match(/(\d+(?:[.,]\d+)?)\s*(k|tr|m|trieu)\+?(?=\s|$|\+|[^a-z])/i);
    if (scaled) {
      const base = Number.parseFloat(scaled[1].replace(",", "."));
      if (!Number.isFinite(base)) return undefined;
      const unit = scaled[2].toLowerCase();
      return Math.min(2_147_483_647, Math.round(base * (unit === "k" ? 1000 : 1_000_000)));
    }
    const m = text.match(/(\d{1,3}(?:[.,]\d{3})+|\d+)/);
    if (!m) return undefined;
    const parsed = Number.parseInt(m[1].replace(/[.,]/g, ""), 10);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.min(2_147_483_647, parsed) : undefined;
  }

  function parseStar(raw) {
    if (raw == null) return undefined;
    const num = typeof raw === "number" ? raw : Number.parseFloat(String(raw).replace(",", "."));
    if (!Number.isFinite(num) || num <= 0 || num > 5) return undefined;
    return Math.round(num * 100) / 100;
  }

  function normalizeBrand(raw) {
    if (!raw || typeof raw !== "string") return undefined;
    const clean = raw.trim();
    if (!clean || clean === "0" || clean.toLowerCase() === "no brand" || clean.toLowerCase() === "oem") {
      return undefined;
    }
    return clean;
  }

  function extractShopeeBasicItem(basic, overrides) {
    if (!basic || typeof basic !== "object") return null;
    const opts = typeof overrides === "string" ? { shopName: overrides } : overrides || {};
    const itemId = basic.itemid || basic.item_id;
    const shopId = basic.shopid || basic.shop_id;
    const title = basic.name || basic.title;
    if (!itemId || !title) return null;

    const priceVnd =
      parseShopeeNumPrice(basic.price_min) ||
      parseShopeeNumPrice(basic.price) ||
      parseShopeeNumPrice(basic.price_max);
    if (!priceVnd) return null;

    const priceMaxVnd = parseShopeeNumPrice(basic.price_max);
    const origRaw =
      parseShopeeNumPrice(basic.price_before_discount) ||
      parseShopeeNumPrice(basic.price_min_before_discount) ||
      parseShopeeNumPrice(basic.price_max_before_discount);
    const originalPriceVnd = origRaw && origRaw > priceVnd ? origRaw : undefined;

    const soldRaw =
      opts.sold != null
        ? opts.sold
        : basic.historical_sold != null && basic.historical_sold > 0
          ? basic.historical_sold
          : basic.sold;
    const sold = parseCount(soldRaw);

    const rawRatingCount =
      opts.ratingCount !== undefined
        ? opts.ratingCount
        : Array.isArray(basic.item_rating && basic.item_rating.rating_count)
          ? basic.item_rating.rating_count[0]
          : basic.cmt_count;
    const rawRatingStar =
      opts.ratingStar !== undefined
        ? opts.ratingStar
        : basic.item_rating && basic.item_rating.rating_star !== undefined
          ? basic.item_rating.rating_star
          : basic.rating_star;
    const ratingStar =
      rawRatingCount === 0 || rawRatingStar === 0 || rawRatingStar === "0"
        ? null
        : parseStar(rawRatingStar);

    const shopRating = parseStar(opts.shopRating !== undefined ? opts.shopRating : basic.shop_rating);
    const shopName =
      opts.shopName ||
      basic.shop_name ||
      (basic.shop_location ? `Shopee (${basic.shop_location})` : undefined);

    const out = {
      platform: "shopee",
      itemId: String(itemId),
      name: String(title).trim(),
      priceVnd,
      captureSource: "api",
    };
    if (shopId) {
      out.shopId = String(shopId);
      out.url = `https://shopee.vn/product/${shopId}/${itemId}`;
    }
    if (priceMaxVnd && priceMaxVnd > priceVnd) {
      out.priceMaxVnd = priceMaxVnd;
      out.hasVariants = true;
    }
    if (originalPriceVnd) out.originalPriceVnd = originalPriceVnd;
    if (sold !== undefined) out.sold = sold;
    if (ratingStar === null) out.ratingStar = null;
    else if (ratingStar !== undefined) out.ratingStar = ratingStar;
    if (shopRating !== undefined) out.shopRating = shopRating;
    if (shopName) out.shopName = String(shopName).trim();
    const brand = normalizeBrand(basic.brand);
    if (brand) out.brand = brand;
    return out;
  }

  function extractShopeePdp(payload) {
    const rootData = (payload && payload.data) || payload;
    if (!rootData || typeof rootData !== "object") return [];
    const item = rootData.item;
    if (!item || typeof item !== "object" || (!item.itemid && !item.item_id)) return [];

    const shopInfo = rootData.shop_detailed || rootData.shop_info || {};
    const productReview = rootData.product_review || {};
    const shopName = shopInfo.name || (shopInfo.account && shopInfo.account.username) || item.shop_name;
    const soldOverride =
      productReview.historical_sold != null && productReview.historical_sold > 0
        ? productReview.historical_sold
        : productReview.global_sold_count != null && productReview.global_sold_count > 0
          ? productReview.global_sold_count
          : item.historical_sold != null && item.historical_sold > 0
            ? item.historical_sold
            : item.sold;
    const ratingCount =
      productReview.total_rating_count !== undefined
        ? productReview.total_rating_count
        : Array.isArray(item.item_rating && item.item_rating.rating_count)
          ? item.item_rating.rating_count[0]
          : undefined;
    const ratingStar =
      productReview.rating_star !== undefined
        ? productReview.rating_star
        : item.item_rating && item.item_rating.rating_star;

    const shopRating =
      shopInfo.rating_star !== undefined
        ? shopInfo.rating_star
        : shopInfo.shop_rating !== undefined
          ? shopInfo.shop_rating
          : item.shop_rating;

    const base = extractShopeeBasicItem(item, {
      shopName,
      shopRating,
      sold: soldOverride,
      ratingStar,
      ratingCount,
    });
    if (!base) return [];

    const results = [base];
    const models = Array.isArray(item.models) ? item.models : [];
    if (models.length >= 2) {
      const candidates = [];
      const seenPrices = new Set();
      for (let i = 0; i < models.length; i++) {
        const m = models[i];
        if (!m || typeof m !== "object" || !m.name) continue;
        if (typeof m.stock === "number" && m.stock <= 0) continue;
        const mPrice = parseShopeeNumPrice(m.price);
        if (!mPrice) continue;
        seenPrices.add(mPrice);
        candidates.push({ model: m, priceVnd: mPrice, index: i });
      }

      if (seenPrices.size >= 2) {
        base.hasVariants = true;
        const usedPrices = new Set();
        let addedVariants = 0;
        for (const cand of candidates) {
          if (addedVariants >= 12) break;
          const mName = String(cand.model.name).trim();
          const pKey = String(cand.priceVnd);
          if (usedPrices.has(pKey)) continue;
          usedPrices.add(pKey);

          const mOrig = parseShopeeNumPrice(cand.model.price_before_discount);
          const vId = cand.model.modelid || cand.model.model_id || cand.index;
          results.push({
            ...base,
            itemId: `${base.itemId}_v${vId}`,
            name: `${base.name} [${mName}]`.slice(0, 500),
            priceVnd: cand.priceVnd,
            priceMaxVnd: undefined,
            originalPriceVnd: mOrig && mOrig > cand.priceVnd ? mOrig : undefined,
            variantName: mName.slice(0, 120),
            hasVariants: true,
          });
          addedVariants += 1;
        }
      }
    }
    return results;
  }

  function pushShopeeCandidate(candidate, results, seenIds) {
    const basic =
      candidate && candidate.item_basic && typeof candidate.item_basic === "object"
        ? candidate.item_basic
        : candidate;
    if (!basic || typeof basic !== "object") return;
    if ((basic.itemid || basic.item_id) && (basic.name || basic.title)) {
      const parsed = extractShopeeBasicItem(basic);
      if (parsed && !seenIds.has(parsed.itemId)) {
        seenIds.add(parsed.itemId);
        results.push(parsed);
      }
    }
  }

  function extractShopeeItems(payload) {
    if (!payload || typeof payload !== "object") return [];
    const results = [...extractShopeePdp(payload)];
    const seenIds = new Set(results.map((r) => r.itemId));

    // Direct fast-paths for common Shopee search/recommend containers
    const directArrays = [
      payload.items,
      payload.data && payload.data.items,
      payload.data && payload.data.item_list,
    ];
    for (const arr of directArrays) {
      if (Array.isArray(arr)) {
        for (const entry of arr) pushShopeeCandidate(entry, results, seenIds);
      }
    }
    const sections = payload.data && payload.data.sections;
    if (Array.isArray(sections)) {
      for (const sec of sections) {
        const list = sec && sec.data && sec.data.item;
        if (Array.isArray(list)) {
          for (const entry of list) pushShopeeCandidate(entry, results, seenIds);
        }
      }
    }
    if (results.length > 0) return results;

    // Fallback deep BFS for nested Shopee API structures
    const queue = [payload];
    let steps = 0;
    while (queue.length > 0 && steps < 15000) {
      const cur = queue.shift();
      steps += 1;
      if (!cur || typeof cur !== "object") continue;

      if (Array.isArray(cur)) {
        for (const el of cur) {
          if (el && typeof el === "object") queue.push(el);
        }
        continue;
      }

      pushShopeeCandidate(cur, results, seenIds);
      for (const k of Object.keys(cur)) {
        if (k === "models" || k === "tier_variations") continue;
        const val = cur[k];
        if (val && typeof val === "object") queue.push(val);
      }
    }
    return results;
  }

  function extractLazadaItems(payload) {
    if (!payload || typeof payload !== "object") return [];
    const results = [];
    const seen = new Set();

    const listItems =
      (payload.mods && Array.isArray(payload.mods.listItems) && payload.mods.listItems) ||
      (payload.data &&
        payload.data.mods &&
        Array.isArray(payload.data.mods.listItems) &&
        payload.data.mods.listItems) ||
      [];

    for (const it of listItems) {
      if (!it || typeof it !== "object") continue;
      const itemId = it.itemId || it.nid;
      const name = it.name;
      const priceVnd = parseShopeeNumPrice(it.price || it.priceShow);
      if (!itemId || !name || !priceVnd) continue;

      const orig = parseShopeeNumPrice(it.originalPrice || it.originalPriceShow);
      let url = it.itemUrl || it.productUrl;
      if (url && String(url).startsWith("//")) url = `https:${url}`;
      else if (url && String(url).startsWith("/")) url = `https://www.lazada.vn${url}`;

      const row = {
        platform: "lazada",
        itemId: String(itemId),
        name: String(name).trim(),
        priceVnd,
        captureSource: "api",
      };
      if (orig && orig > priceVnd) row.originalPriceVnd = orig;
      const sold = parseCount(it.itemSoldCntShow);
      if (sold !== undefined) row.sold = sold;
      if (it.review === 0 || it.review === "0" || it.ratingScore === 0 || it.ratingScore === "0") {
        row.ratingStar = null;
      } else {
        const rating = parseStar(it.ratingScore);
        if (rating !== undefined) row.ratingStar = rating;
      }
      const shopRating = parseStar(it.sellerRating !== undefined ? it.sellerRating : it.shopRating);
      if (shopRating !== undefined) row.shopRating = shopRating;
      if (it.sellerName) row.shopName = String(it.sellerName).trim();
      const brand = normalizeBrand(it.brandName);
      if (brand) row.brand = brand;
      if (url && !seen.has(row.itemId)) row.url = url;
      if (!seen.has(row.itemId)) {
        seen.add(row.itemId);
        results.push(row);
      }
    }
    return results;
  }

  function extractTikTokApiItems(payload) {
    if (!payload || typeof payload !== "object") return [];
    const results = [];
    const seen = new Set();
    const queue = [payload];
    let steps = 0;

    while (queue.length > 0 && steps < 5000) {
      const cur = queue.shift();
      steps += 1;
      if (!cur || typeof cur !== "object") continue;
      if (Array.isArray(cur)) {
        for (const el of cur) if (el && typeof el === "object") queue.push(el);
        continue;
      }

      const pid = cur.product_id || cur.productId;
      const pname = cur.title || cur.product_name;
      const pprice =
        (cur.price && (cur.price.sale_price || cur.price.min_price || cur.price.price)) ||
        cur.sale_price ||
        cur.min_price;
      if (pid && pname && pprice) {
        const priceVnd = parseShopeeNumPrice(pprice);
        if (priceVnd && !seen.has(String(pid))) {
          seen.add(String(pid));
          const orig = parseShopeeNumPrice(
            (cur.price && (cur.price.original_price || cur.price.market_price)) || cur.original_price
          );
          const row = {
            platform: "tiktok_shop",
            itemId: String(pid),
            name: String(pname).trim(),
            priceVnd,
            url: `https://shop.tiktok.com/view/product/${pid}`,
            captureSource: "api",
          };
          if (orig && orig > priceVnd) row.originalPriceVnd = orig;
          const sold = parseCount(cur.sold_count || cur.sales_count || cur.sold_count_str);
          if (sold !== undefined) row.sold = sold;
          const rawScore =
            cur.product_rating !== undefined
              ? cur.product_rating
              : cur.rate_info && cur.rate_info.score;
          const revCount = cur.rate_info && cur.rate_info.review_count;
          if (revCount === 0 || rawScore === 0 || rawScore === "0") {
            row.ratingStar = null;
          } else {
            const rating = parseStar(rawScore);
            if (rating !== undefined) row.ratingStar = rating;
          }
          const shopRating = parseStar(
            cur.seller && (cur.seller.rating !== undefined ? cur.seller.rating : cur.seller.score)
          );
          if (shopRating !== undefined) row.shopRating = shopRating;
          const seller = (cur.seller && (cur.seller.name || cur.seller.shop_name)) || cur.shop_name;
          if (seller) row.shopName = String(seller).trim();
          results.push(row);
        }
      }

      for (const k of Object.keys(cur)) {
        const v = cur[k];
        if (v && typeof v === "object") queue.push(v);
      }
    }
    return results;
  }

  function shouldInspectUrl(hostname, urlStr) {
    const url = String(urlStr || "");
    if (!url) return false;
    const host = (hostname || "").toLowerCase();
    if (host.includes("shopee.vn")) {
      if (!url.includes("/api/")) return false;
      const skip = ["/account/", "/cart/", "/chat/", "/notification/", "/tracking/", "/analytics/", "/event/"];
      return !skip.some((p) => url.includes(p));
    }
    if (host.includes("lazada.vn")) {
      return url.includes("ajax=true") || url.includes("mtop.lazada") || url.includes("/catalog/");
    }
    if (host.includes("tiktok.com")) {
      return (
        url.includes("/api/search/") ||
        url.includes("/api/v1/shop/") ||
        url.includes("/oec/") ||
        url.includes("/ecom/")
      );
    }
    return false;
  }

  function extractByHost(hostname, payload) {
    const host = (hostname || "").toLowerCase();
    if (host.includes("shopee.vn")) return extractShopeeItems(payload);
    if (host.includes("lazada.vn")) return extractLazadaItems(payload);
    if (host.includes("tiktok.com")) return extractTikTokApiItems(payload);
    return [];
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      parseShopeeNumPrice,
      parseCount,
      parseStar,
      extractShopeeItems,
      extractShopeePdp,
      extractLazadaItems,
      extractTikTokApiItems,
      shouldInspectUrl,
      extractByHost,
    };
  }

  if (typeof window === "undefined" || !window.location) return;
  if (window.__erpClipperBridgeInstalled) return;
  window.__erpClipperBridgeInstalled = true;

  let contentReady = false;
  const pendingQueue = [];

  function dispatchItems(items) {
    if (!Array.isArray(items) || items.length === 0) return;
    if (!contentReady) {
      pendingQueue.push(...items);
      if (pendingQueue.length > 500) pendingQueue.splice(0, pendingQueue.length - 500);
      return;
    }
    window.postMessage({ source: "ERP_CLIPPER_BRIDGE", items }, window.location.origin);
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== window.location.origin || !event.data) return;
    if (event.data.source === "ERP_CLIPPER_READY") {
      contentReady = true;
      if (pendingQueue.length > 0) {
        const flushed = pendingQueue.splice(0, pendingQueue.length);
        window.postMessage({ source: "ERP_CLIPPER_BRIDGE", items: flushed }, window.location.origin);
      }
    }
  });

  function handleJsonText(text) {
    try {
      if (!text || text.length < 20) return;
      const parsed = JSON.parse(text);
      const items = extractByHost(window.location.hostname, parsed);
      if (items.length > 0) dispatchItems(items);
    } catch (_) {
      // Ignore non-JSON payloads
    }
  }

  if (typeof window.fetch === "function") {
    const origFetch = window.fetch;
    window.fetch = function (...args) {
      const promise = origFetch.apply(this, args);
      try {
        const first = args[0];
        const reqUrl =
          typeof first === "string"
            ? first
            : (first && (first.url || first.href)) || String(first || "");
        if (shouldInspectUrl(window.location.hostname, reqUrl)) {
          promise
            .then((resp) => {
              if (!resp || !resp.ok || typeof resp.clone !== "function") return;
              return resp.clone().text().then((txt) => handleJsonText(txt));
            })
            .catch(() => {});
        }
      } catch (_) {}
      return promise;
    };
  }

  if (typeof XMLHttpRequest !== "undefined") {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__erpUrl = url ? String(url) : "";
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      try {
        if (this.__erpUrl && shouldInspectUrl(window.location.hostname, this.__erpUrl)) {
          this.addEventListener(
            "load",
            function () {
              try {
                if (this.status >= 200 && this.status < 300) {
                  if (!this.responseType || this.responseType === "text") {
                    handleJsonText(this.responseText);
                  } else if (this.responseType === "json" && this.response) {
                    const items = extractByHost(window.location.hostname, this.response);
                    if (items.length > 0) dispatchItems(items);
                  }
                }
              } catch (_) {}
            },
            { once: true }
          );
        }
      } catch (_) {}
      return origSend.apply(this, arguments);
    };
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
