/* Passive DOM / JSON-LD / public page state reader for Shopee, Lazada, and TikTok Shop. */
(function () {
  "use strict";

  const H = globalThis.ErpClipperHelpers;
  if (!H) return;

  const platform = H.detectPlatformFromHost(window.location.hostname);
  if (!platform) return;

  const sentFingerprints = new Map(); // key -> "price|sold"
  let scanTimer = null;
  let lastUrl = window.location.href;

  function showToast(addedCount) {
    if (!addedCount || !document.body) return;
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
    toast.textContent = `ERP Clipper: +${addedCount} sản phẩm (${platform.toUpperCase()})`;
    toast.style.opacity = "1";
    window.clearTimeout(toast._hideTimer);
    toast._hideTimer = window.setTimeout(() => {
      toast.style.opacity = "0";
    }, 2600);
  }

  function extractJsonLdProducts() {
    const results = [];
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      try {
        const parsed = JSON.parse(s.textContent || "");
        const nodes = Array.isArray(parsed)
          ? parsed
          : parsed && parsed["@graph"] && Array.isArray(parsed["@graph"])
            ? parsed["@graph"]
            : [parsed];
        for (const node of nodes) {
          if (!node || typeof node !== "object") continue;
          if (node["@type"] === "Product") {
            const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
            const price = offers ? H.parseVndPrice(offers.price || offers.lowPrice) : null;
            const itemUrl = node.url || (offers && offers.url) || window.location.href;
            const ids = extractIdsFromUrl(itemUrl);
            const itemId =
              (node.productID && String(node.productID)) ||
              (node.sku && String(node.sku)) ||
              ids.itemId;
            if (node.name && price && itemId) {
              const ratingVal =
                node.aggregateRating && node.aggregateRating.ratingValue
                  ? H.parseRating(node.aggregateRating.ratingValue)
                  : undefined;
              const brandName =
                typeof node.brand === "string"
                  ? node.brand
                  : node.brand && node.brand.name
                    ? node.brand.name
                    : undefined;
              const highPrice = offers ? H.parseVndPrice(offers.highPrice) : null;
              results.push({
                platform,
                itemId: String(itemId),
                shopId: ids.shopId,
                name: String(node.name),
                priceVnd: price,
                originalPriceVnd: highPrice && highPrice > price ? highPrice : undefined,
                ratingStar: ratingVal,
                brand: brandName,
                url: itemUrl,
              });
            }
          }
        }
      } catch (_) {
        // Ignore malformed JSON-LD blocks
      }
    }
    return results;
  }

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

  function findPricesInElement(el) {
    if (!el) return { priceVnd: null, originalPriceVnd: undefined };
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ");
    const matches = [];
    const regex = /(?:₫|đ)\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,9})|(\d{1,3}(?:[.,]\d{3})+)\s*(?:₫|đ|vnd)/gi;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const val = H.parseVndPrice(m[1] || m[2]);
      if (val && !matches.includes(val)) matches.push(val);
    }
    if (matches.length === 0) return { priceVnd: null, originalPriceVnd: undefined };
    // Heuristic: on Vietnamese e-commerce cards, lower is effective price or first is sale price
    const sorted = [...matches].sort((a, b) => a - b);
    return {
      priceVnd: sorted[0],
      originalPriceVnd: sorted.length > 1 && sorted[sorted.length - 1] > sorted[0]
        ? sorted[sorted.length - 1]
        : undefined,
    };
  }

  function extractSoldFromText(text) {
    if (!text) return undefined;
    const m = text.match(/(?:đã bán|sold)\s*([\d.,]+\s*(?:k|tr|m)?)/i);
    return m ? H.parseSoldCount(m[1]) : undefined;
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
      const { priceVnd, originalPriceVnd } = findPricesInElement(card);
      if (!priceVnd) continue;

      let title = "";
      const img = card.querySelector("img[alt]");
      if (img && img.getAttribute("alt") && img.getAttribute("alt").trim().length >= 8) {
        title = img.getAttribute("alt").trim();
      } else {
        const lines = (card.innerText || "")
          .split("\n")
          .map((l) => l.trim())
          .filter((l) => l.length >= 10 && !/^(₫|đ|yêu thích|mall|đã bán|tài trợ)/i.test(l));
        if (lines.length > 0) title = lines[0];
      }
      if (!title) continue;

      const sold = extractSoldFromText(card.innerText || "");
      items.push({
        platform: "shopee",
        itemId: ids.itemId,
        shopId: ids.shopId,
        name: title,
        priceVnd,
        originalPriceVnd,
        sold,
        url: absUrl,
      });
    }

    // Also parse active Shopee PDP page if URL matches -i.{shopId}.{itemId}
    const pageIds = extractIdsFromUrl(window.location.href);
    if (pageIds.itemId) {
      const h1 = document.querySelector("h1");
      const metaTitle = document.querySelector('meta[property="og:title"]');
      const title =
        (h1 && h1.innerText.trim()) ||
        (metaTitle && metaTitle.getAttribute("content")) ||
        "";
      const mainBox = document.querySelector("main") || document.body;
      const { priceVnd, originalPriceVnd } = findPricesInElement(mainBox);
      if (title && priceVnd) {
        const sold = extractSoldFromText((mainBox && mainBox.innerText) || "");
        items.push({
          platform: "shopee",
          itemId: pageIds.itemId,
          shopId: pageIds.shopId,
          name: title.replace(/\s*\|\s*Shopee Việt Nam$/i, "").trim(),
          priceVnd,
          originalPriceVnd,
          sold,
          url: window.location.href,
        });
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

      const { priceVnd, originalPriceVnd } = findPricesInElement(el);
      if (!priceVnd) continue;

      const titleAttr = anchor.getAttribute("title");
      const img = el.querySelector("img[alt]");
      const title =
        (titleAttr && titleAttr.trim()) ||
        (img && img.getAttribute("alt") && img.getAttribute("alt").trim()) ||
        (el.innerText || "").split("\n").find((l) => l.trim().length >= 10) ||
        "";
      if (!title) continue;

      const sold = extractSoldFromText(el.innerText || "");
      items.push({
        platform: "lazada",
        itemId: ids.itemId,
        name: title.trim(),
        priceVnd,
        originalPriceVnd,
        sold,
        url: absUrl,
      });
    }

    // Active Lazada PDP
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
        });
      }
    }
    return items;
  }

  function extractTikTokItems() {
    const items = [];

    // 1. Public hydration script on TikTok web / TikTok Shop pages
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
              });
            }
          }
          for (const key of Object.keys(cur)) {
            const val = cur[key];
            if (val && typeof val === "object") queue.push(val);
          }
        }
      } catch (_) {
        // Ignore hydration JSON errors
      }
    }

    // 2. Visible TikTok Shop links/cards in DOM
    const anchors = document.querySelectorAll('a[href*="/view/product/"], a[href*="/product/"]');
    for (const a of anchors) {
      const href = a.getAttribute("href") || "";
      const absUrl = href.startsWith("http") ? href : `${window.location.origin}${href}`;
      const ids = extractIdsFromUrl(absUrl);
      if (!ids.itemId) continue;

      const card = a.closest("[data-e2e], article, section, li, div") || a;
      const { priceVnd, originalPriceVnd } = findPricesInElement(card);
      if (!priceVnd) continue;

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
        priceVnd,
        originalPriceVnd,
        sold: extractSoldFromText(card.innerText || ""),
        url: absUrl,
      });
    }

    // 3. Active TikTok Shop PDP
    const pageIds = extractIdsFromUrl(window.location.href);
    if (pageIds.itemId) {
      const h1 = document.querySelector("h1");
      const { priceVnd, originalPriceVnd } = findPricesInElement(document.body);
      if (h1 && priceVnd) {
        items.push({
          platform: "tiktok_shop",
          itemId: pageIds.itemId,
          name: h1.innerText.trim(),
          priceVnd,
          originalPriceVnd,
          sold: extractSoldFromText(document.body.innerText || ""),
          url: window.location.href,
        });
      }
    }
    return items;
  }

  function runScan(forceResend = false) {
    const rawCandidates = [...extractJsonLdProducts()];
    if (platform === "shopee") rawCandidates.push(...extractShopeeCards());
    else if (platform === "lazada") rawCandidates.push(...extractLazadaCards());
    else if (platform === "tiktok_shop") rawCandidates.push(...extractTikTokItems());

    const dedupPage = new Map();
    for (const raw of rawCandidates) {
      const clean = H.sanitizeCapturedItem(raw);
      if (!clean) continue;
      const key = `${clean.platform}:${clean.itemId}`;
      const prev = dedupPage.get(key);
      if (!prev || (clean.sold && !prev.sold) || (clean.originalPriceVnd && !prev.originalPriceVnd)) {
        dedupPage.set(key, clean);
      }
    }

    const toSend = [];
    for (const [key, item] of dedupPage.entries()) {
      const fp = `${item.priceVnd}|${item.sold ?? ""}`;
      if (forceResend || sentFingerprints.get(key) !== fp) {
        sentFingerprints.set(key, fp);
        toSend.push(item);
      }
    }

    if (toSend.length > 0) {
      chrome.runtime.sendMessage({ type: "ITEMS_CAPTURED", items: toSend }, (resp) => {
        if (chrome.runtime.lastError) return;
        const added = resp && typeof resp.addedCount === "number" ? resp.addedCount : toSend.length;
        if (added > 0) showToast(added);
      });
    }
    return toSend.length;
  }

  function scheduleScan() {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
    }
    window.clearTimeout(scanTimer);
    scanTimer = window.setTimeout(() => runScan(false), 1400);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "SCAN_NOW") {
      const count = runScan(true);
      sendResponse({ ok: true, count });
      return true;
    }
    return false;
  });

  // Passive initial scan + debounced SPA DOM observation
  window.setTimeout(() => runScan(false), 1200);
  const observer = new MutationObserver(() => scheduleScan());
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
})();
