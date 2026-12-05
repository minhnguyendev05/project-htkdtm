/* Shared helpers for ERP Smart Pricing Chrome Extension (content, background, popup). */
(function (root) {
  "use strict";

  const ALLOWED_HOSTS = new Set([
    "shopee.vn",
    "www.shopee.vn",
    "lazada.vn",
    "www.lazada.vn",
    "shop.tiktok.com",
    "www.tiktok.com",
  ]);

  const ACCESSORY_REJECT_TOKENS = [
    "lot chuot",
    "pad chuot",
    "tam lot",
    "tui dung",
    "hop dung",
    "bao da",
    "vo boc",
    "op lung",
    "mieng dan",
    "day deo",
    "dem tai",
    "case ban phim",
    "kit ban phim",
    "bo keycap",
  ];

  // Tokens that describe keyboard specs inside full keyboard listings,
  // but indicate standalone accessories when the title doesn't start with a keyboard name.
  const SPEC_OR_ACCESSORY_TOKENS = ["keycap", "switch"];

  const SEARCH_KEYWORD_OVERRIDES = {
    "LOGI-MXA3S": "Logitech MX Anywhere 3S",
    "LOGI-MXM3S": "Logitech MX Master 3S",
    "ANKER-312-20W": "Anker 312 20W",
    "ANKER-C2C-100W": "Cap sac Anker 100W",
    "RAZER-DA-ESS": "Razer DeathAdder Essential",
    "RAZER-ORV2": "Razer Orochi V2",
    "BASEUS-STAND": "Gia do laptop Baseus",
    "SAMS-EVO-128": "The nho Samsung EVO Plus 128GB",
    "SAND-DUAL-64": "USB SanDisk Ultra Dual 64GB",
    "SAND-DUAL-128": "USB SanDisk Ultra Dual 128GB",
  };

  function normalizeText(value) {
    if (!value) return "";
    return String(value)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[đĐ]/g, "d")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function escapeRegex(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function hasWord(haystackNorm, token) {
    if (!haystackNorm || !token) return false;
    return new RegExp(`(?:^|\\s)${escapeRegex(token)}(?=\\s|$)`).test(haystackNorm);
  }

  function truncate(value, maxLen) {
    if (value == null) return undefined;
    const text = String(value).trim();
    if (!text) return undefined;
    return text.length > maxLen ? text.slice(0, maxLen) : text;
  }

  function parseVndPrice(raw) {
    if (raw == null) return null;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) return null;
      const rounded = Math.round(raw);
      return rounded >= 1000 && rounded <= 500_000_000 ? rounded : null;
    }
    const text = String(raw).trim();
    if (!text) return null;
    // Ignore truncated prices like "2.5...₫" or "920.0…₫"
    if (/^\d+(?:[.,]\d+)?\s*(?:\.\.\.|…)/.test(text)) {
      return null;
    }

    // Check Vietnamese thousands-grouped integer first ("550.760", "1.082.767", "650,000")
    if (/^\d{1,3}(?:[.,]\d{3})+$/.test(text)) {
      const val = Number.parseInt(text.replace(/[.,]/g, ""), 10);
      return Number.isFinite(val) && val >= 1000 && val <= 500_000_000 ? val : null;
    }

    // Plain integer or API decimal string with 1-2 decimal places ("245000", "245000.00")
    if (/^\d{4,9}(?:\.\d{1,2})?$/.test(text)) {
      const val = Math.round(Number(text));
      return Number.isFinite(val) && val >= 1000 && val <= 500_000_000 ? val : null;
    }

    // Extract first grouped/integer token not immediately followed by ellipsis
    const groupedMatch = text.match(/(\d{1,3}(?:[.,]\d{3})+|\d{4,9})(?!\s*(?:\.\.\.|…))/);
    if (!groupedMatch) return null;
    const parsed = Number.parseInt(groupedMatch[1].replace(/[.,]/g, ""), 10);
    return Number.isFinite(parsed) && parsed >= 1000 && parsed <= 500_000_000 ? parsed : null;
  }

  function parseShopeeApiPrice(raw) {
    if (raw == null) return null;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      const val = raw > 500_000_000 ? Math.round(raw / 100_000) : Math.round(raw);
      return val >= 1000 && val <= 500_000_000 ? val : null;
    }
    const text = String(raw).trim();
    if (!text) return null;
    // Pure micro-unit integer string from Shopee API (e.g. "55076000000")
    if (/^\d{9,15}$/.test(text)) {
      const num = Number(text);
      const val = num > 500_000_000 ? Math.round(num / 100_000) : num;
      return val >= 1000 && val <= 500_000_000 ? val : null;
    }
    return parseVndPrice(text);
  }

  function parseSoldCount(raw) {
    if (raw == null) return undefined;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw < 0) return undefined;
      return Math.min(2_147_483_647, Math.round(raw));
    }
    const text = String(raw).trim().toLowerCase();
    if (!text) return undefined;

    const scaled = text.match(/(\d+(?:[.,]\d+)?)\s*(k|tr|m|trieu)\+?(?=\s|$|\+|[^a-z])/i);
    if (scaled) {
      const base = Number.parseFloat(scaled[1].replace(",", "."));
      if (!Number.isFinite(base)) return undefined;
      const unit = scaled[2].toLowerCase();
      const mult = unit === "k" ? 1000 : 1_000_000;
      return Math.min(2_147_483_647, Math.round(base * mult));
    }

    const plain = text.match(/(\d{1,3}(?:[.,]\d{3})+|\d+)/);
    if (!plain) return undefined;
    const digits = plain[1].replace(/[.,]/g, "");
    const parsed = Number.parseInt(digits, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return undefined;
    return Math.min(2_147_483_647, parsed);
  }

  function parseRating(raw) {
    if (raw == null) return undefined;
    const cleaned = typeof raw === "number" ? raw : Number.parseFloat(String(raw).replace(",", "."));
    if (!Number.isFinite(cleaned) || cleaned <= 0 || cleaned > 5) return undefined;
    return Math.round(cleaned * 100) / 100;
  }

  function detectPlatformFromHost(hostname) {
    const host = (hostname || "").toLowerCase();
    if (host === "shopee.vn" || host.endsWith(".shopee.vn")) return "shopee";
    if (host === "lazada.vn" || host.endsWith(".lazada.vn")) return "lazada";
    if (host === "shop.tiktok.com" || host === "www.tiktok.com" || host === "tiktok.com") {
      return "tiktok_shop";
    }
    return null;
  }

  function sanitizeMarketplaceUrl(rawUrl, platform, shopId, itemId) {
    if (rawUrl) {
      try {
        const u = new URL(String(rawUrl), "https://shopee.vn");
        const host = (u.hostname || "").toLowerCase();
        if (
          u.protocol === "https:" &&
          ALLOWED_HOSTS.has(host) &&
          (!u.port || u.port === "443") &&
          !u.username &&
          !u.password
        ) {
          const clean = `${u.origin}${u.pathname}${host.includes("tiktok") ? u.search : ""}`;
          return clean.length <= 500 ? clean : clean.slice(0, 500);
        }
      } catch (_) {
        // Fall through to canonical synthesis
      }
    }
    const baseItemId = String(itemId || "").split("_v")[0];
    if (platform === "shopee" && shopId && baseItemId) {
      const built = `https://shopee.vn/product/${shopId}/${baseItemId}`;
      return built.length <= 500 ? built : undefined;
    }
    if (platform === "lazada" && baseItemId) {
      const built = `https://www.lazada.vn/products/-i${baseItemId}.html`;
      return built.length <= 500 ? built : undefined;
    }
    if (platform === "tiktok_shop" && baseItemId) {
      const built = `https://shop.tiktok.com/view/product/${baseItemId}`;
      return built.length <= 500 ? built : undefined;
    }
    return undefined;
  }

  function guessMatchedSku(title, erpSkus, priceVnd = null) {
    if (!title || !Array.isArray(erpSkus) || erpSkus.length === 0) return null;
    const titleNorm = normalizeText(title);
    if (!titleNorm) return null;
    const titleWordSet = new Set(titleNorm.split(" "));

    let best = null;
    let bestScore = 0;

    for (const sku of erpSkus) {
      const brandNorm = normalizeText(sku.brand || "");
      const modelNorm = normalizeText(sku.modelCode || "");
      const nameNorm = normalizeText(sku.name || "");
      if (!nameNorm) continue;

      // Reject pure accessories unless the ERP SKU itself is that accessory
      const isKeyboardHeadline =
        titleNorm.startsWith("ban phim") || titleNorm.startsWith("bo ban phim");
      const isStrictAccessory = ACCESSORY_REJECT_TOKENS.some(
        (tok) => titleNorm.includes(tok) && !nameNorm.includes(tok) && !modelNorm.includes(tok)
      );
      const isSpecAccessory =
        !isKeyboardHeadline &&
        SPEC_OR_ACCESSORY_TOKENS.some(
          (tok) => titleNorm.includes(tok) && !nameNorm.includes(tok) && !modelNorm.includes(tok)
        );
      if (isStrictAccessory || isSpecAccessory) continue;

      // Guard by realistic price ratio (0.35x .. 2.35x) if prices known
      const obsPrice = Number(priceVnd);
      const refPrice = Number(sku.currentPrice);
      if (Number.isFinite(obsPrice) && obsPrice > 0 && Number.isFinite(refPrice) && refPrice > 0) {
        const ratio = obsPrice / refPrice;
        if (ratio < 0.35 || ratio > 2.35) continue;
      }

      const brandHit = brandNorm ? hasWord(titleNorm, brandNorm) : false;
      const modelTokens = modelNorm.split(" ").filter(Boolean);
      const compactModel = modelTokens.join("");
      // Require BOTH word-boundary hit on every model token (or compact concatenation) AND brand match
      const exactModelHit =
        modelTokens.length > 0 &&
        (modelTokens.every((t) => hasWord(titleNorm, t)) ||
          (modelTokens.length >= 2 && compactModel.length >= 4 && hasWord(titleNorm, compactModel)));

      let score = 0;
      if (exactModelHit && brandHit) {
        score = 0.94;
      } else if (brandHit) {
        const skuWords = nameNorm.split(" ").filter((w) => w.length >= 2);
        const overlap = skuWords.filter((w) => titleWordSet.has(w)).length;
        const ratio = skuWords.length > 0 ? overlap / skuWords.length : 0;
        if (ratio >= 0.65) {
          score = Math.min(0.89, 0.55 + ratio * 0.35);
        }
      }

      if (score > bestScore && score >= 0.78) {
        bestScore = score;
        best = {
          skuCode: sku.skuCode,
          name: sku.name,
          confidence: Math.round(bestScore * 100) / 100,
        };
      }
    }
    return best;
  }

  function sanitizeCapturedItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const platform = raw.platform;
    if (platform !== "shopee" && platform !== "lazada" && platform !== "tiktok_shop") {
      return null;
    }
    const itemId = truncate(raw.itemId, 120);
    const name = truncate(raw.name, 500);
    const priceVnd = parseShopeeApiPrice(raw.priceVnd);
    if (!itemId || !name || !priceVnd) return null;

    const shopId = truncate(raw.shopId, 120);
    const orig = parseShopeeApiPrice(raw.originalPriceVnd);
    const priceMax = parseShopeeApiPrice(raw.priceMaxVnd);
    const sold = parseSoldCount(raw.sold);
    const ratingZeroConfirmed = raw.ratingStar === null || Boolean(raw.ratingZeroConfirmed);
    const ratingStar = ratingZeroConfirmed ? undefined : parseRating(raw.ratingStar);
    const shopRating = parseRating(raw.shopRating);
    const shopName = truncate(raw.shopName, 150);
    const brand = truncate(raw.brand, 100);
    const variantName = truncate(raw.variantName, 120);
    const captureSource =
      raw.captureSource === "api" || raw.captureSource === "jsonld" ? raw.captureSource : "dom";
    const url = sanitizeMarketplaceUrl(raw.url, platform, shopId, itemId);
    const capturedAtUtc = raw.capturedAtUtc || new Date().toISOString();

    const clean = {
      platform,
      itemId,
      name,
      priceVnd,
      capturedAtUtc,
      captureSource,
    };
    if (ratingZeroConfirmed) clean.ratingZeroConfirmed = true;
    if (shopId) clean.shopId = shopId;
    if (orig && orig > priceVnd) clean.originalPriceVnd = orig;
    if (priceMax && priceMax > priceVnd) clean.priceMaxVnd = priceMax;
    if (Boolean(raw.hasVariants) || (priceMax && priceMax > priceVnd) || variantName) {
      clean.hasVariants = true;
    }
    if (variantName) clean.variantName = variantName;
    if (sold !== undefined) clean.sold = sold;
    if (ratingStar !== undefined) clean.ratingStar = ratingStar;
    if (shopRating !== undefined) clean.shopRating = shopRating;
    if (shopName) clean.shopName = shopName;
    if (brand) clean.brand = brand;
    if (url) clean.url = url;
    return clean;
  }

  function toCdpApiItem(item) {
    const out = {
      itemId: truncate(item.itemId, 120),
      name: truncate(item.name, 500),
      priceVnd: item.priceVnd,
      capturedAtUtc: item.capturedAtUtc || new Date().toISOString(),
    };
    if (item.shopId) out.shopId = truncate(item.shopId, 120);
    if (item.originalPriceVnd && item.originalPriceVnd > item.priceVnd) {
      out.originalPriceVnd = item.originalPriceVnd;
    }
    if (typeof item.sold === "number" && item.sold >= 0) out.sold = item.sold;
    if (typeof item.ratingStar === "number" && item.ratingStar >= 0 && item.ratingStar <= 5) {
      out.ratingStar = item.ratingStar;
    }
    if (typeof item.shopRating === "number" && item.shopRating >= 0 && item.shopRating <= 5) {
      out.shopRating = item.shopRating;
    }
    if (item.shopName) out.shopName = truncate(item.shopName, 150);
    if (item.brand) out.brand = truncate(item.brand, 100);
    const safeUrl = sanitizeMarketplaceUrl(item.url, item.platform, item.shopId, item.itemId);
    if (safeUrl) out.url = safeUrl;
    return out;
  }

  function buildCdpIngestBatches(items, maxBatchSize = 50) {
    const limit = Math.max(1, Math.min(100, maxBatchSize));
    const grouped = new Map();
    for (const raw of items || []) {
      const clean = sanitizeCapturedItem(raw);
      if (!clean) continue;
      if (!grouped.has(clean.platform)) grouped.set(clean.platform, []);
      grouped.get(clean.platform).push(toCdpApiItem(clean));
    }

    const batches = [];
    for (const [platform, platformItems] of grouped.entries()) {
      for (let i = 0; i < platformItems.length; i += limit) {
        batches.push({
          structuredRecords: [
            {
              platform,
              recordType: "extension_capture",
              items: platformItems.slice(i, i + limit),
            },
          ],
        });
      }
    }
    return batches;
  }

  function buildSmartKeyword(sku) {
    if (!sku) return "";
    if (SEARCH_KEYWORD_OVERRIDES[sku.skuCode]) {
      return SEARCH_KEYWORD_OVERRIDES[sku.skuCode];
    }
    const brand = (sku.brand || "").trim();
    const model = (sku.modelCode || "").trim();
    if (brand && model) return `${brand} ${model}`;
    return String(sku.name || sku.skuCode || "").trim();
  }

  function buildSearchUrl(platform, keyword) {
    const q = String(keyword || "").trim();
    if (!q) return null;
    if (platform === "shopee") {
      return `https://shopee.vn/search?keyword=${encodeURIComponent(q)}`;
    }
    if (platform === "lazada") {
      return `https://www.lazada.vn/catalog/?q=${encodeURIComponent(q)}`;
    }
    if (platform === "tiktok_shop") {
      return `https://www.tiktok.com/search?q=${encodeURIComponent(q)}`;
    }
    return null;
  }

  function formatVnd(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "0 ₫";
    return `${Math.round(num).toLocaleString("vi-VN")} ₫`;
  }

  const exported = {
    ALLOWED_HOSTS,
    normalizeText,
    parseVndPrice,
    parseShopeeApiPrice,
    parseSoldCount,
    parseRating,
    detectPlatformFromHost,
    sanitizeMarketplaceUrl,
    guessMatchedSku,
    sanitizeCapturedItem,
    buildCdpIngestBatches,
    buildSmartKeyword,
    buildSearchUrl,
    formatVnd,
  };

  root.ErpClipperHelpers = exported;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
