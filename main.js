"use strict";

const path = require("path");
const fs = require("fs");
const https = require("https");
const { app, BrowserWindow, ipcMain } = require("electron");
const WebSocket = require("ws");
const { HttpsProxyAgent } = require("https-proxy-agent");
const { SocksProxyAgent } = require("socks-proxy-agent");

const DEFAULT_GAMMA_BASE = "https://gamma-api.polymarket.com";
const DEFAULT_CLOB_WS = "wss://ws-subscriptions-clob.polymarket.com/ws/market";
const ORDERBOOK_DEPTH = 5;
const SETTINGS_FILE = ".app-settings.json";
const CLOB_REQUEST_TIMEOUT_MS = 25000;
let undiciLoaded = false;
let undiciModule = null;

function getSettingsPath() {
  try {
    return path.join(app.getPath("userData"), SETTINGS_FILE);
  } catch {
    return path.join(__dirname, SETTINGS_FILE);
  }
}

function loadEnvProxy(envPath) {
  if (!fs.existsSync(envPath)) return;
  try {
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line0 of raw.split("\n")) {
      const line = line0.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const idx = line.indexOf("=");
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim().replace(/^['"]|['"]$/g, "");
      if (!k) continue;
      if (!process.env[k]) process.env[k] = v;
    }
  } catch {
    // ignore .env parse errors
  }
}

function loadEnv() {
  const local = path.join(__dirname, ".env");
  loadEnvProxy(local);
}

function loadRuntimeSettings() {
  try {
    const settingsPath = getSettingsPath();
    if (!fs.existsSync(settingsPath)) return {};
    const raw = fs.readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function saveRuntimeSettings(next) {
  try {
    const settingsPath = getSettingsPath();
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  } catch {
    // ignore persistence failure
  }
}

function envString(key, fallback = "") {
  const v = process.env[key];
  if (v == null) return fallback;
  const s = String(v).trim();
  return s === "" ? fallback : s;
}

function envNumber(key, fallback = 0) {
  const n = Number(process.env[key]);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeAssetName(s) {
  return String(s || "").trim().toLowerCase();
}

function parseJsonList(v) {
  if (Array.isArray(v)) return v;
  if (typeof v !== "string") return null;
  try {
    const parsed = JSON.parse(v);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function fetchJson(url, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        timeout: timeoutMs,
        agent: activeProxyAgent || undefined,
        headers: {
          "User-Agent": "pm-electron-place-order/0.1",
          Accept: "application/json",
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`HTTP ${res.statusCode} ${url}`));
            return;
          }
          try {
            resolve(JSON.parse(raw));
          } catch (err) {
            reject(new Error(`Invalid JSON from ${url}: ${err.message}`));
          }
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error(`Timeout ${timeoutMs}ms: ${url}`));
    });
  });
}

function buildProxyAgent(proxyUrl) {
  const url = String(proxyUrl || "").trim();
  if (!url) return null;
  try {
    if (url.startsWith("socks://") || url.startsWith("socks5://") || url.startsWith("socks4://")) {
      return new SocksProxyAgent(url);
    }
    return new HttpsProxyAgent(url);
  } catch {
    return null;
  }
}

let activeProxyAgent = null;

function applyProcessProxyEnv(proxyUrl) {
  const value = String(proxyUrl || "").trim();
  const keys = ["http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"];
  if (!value) {
    for (const k of keys) delete process.env[k];
    return;
  }
  process.env.http_proxy = value;
  process.env.https_proxy = value;
  process.env.all_proxy = value;
  process.env.HTTP_PROXY = value;
  process.env.HTTPS_PROXY = value;
  process.env.ALL_PROXY = value;
}

function normalizeProxyEnvCasing() {
  if (process.env.http_proxy && !process.env.HTTP_PROXY) process.env.HTTP_PROXY = process.env.http_proxy;
  if (process.env.https_proxy && !process.env.HTTPS_PROXY) process.env.HTTPS_PROXY = process.env.https_proxy;
  if (process.env.all_proxy && !process.env.ALL_PROXY) process.env.ALL_PROXY = process.env.all_proxy;
  if (process.env.HTTP_PROXY && !process.env.http_proxy) process.env.http_proxy = process.env.HTTP_PROXY;
  if (process.env.HTTPS_PROXY && !process.env.https_proxy) process.env.https_proxy = process.env.HTTPS_PROXY;
  if (process.env.ALL_PROXY && !process.env.all_proxy) process.env.all_proxy = process.env.ALL_PROXY;
}

async function loadUndici() {
  if (undiciLoaded) return undiciModule;
  undiciLoaded = true;
  try {
    undiciModule = await import("undici");
  } catch {
    undiciModule = null;
  }
  return undiciModule;
}

async function configureUndiciProxy(proxyUrl) {
  const undici = await loadUndici();
  if (!undici?.setGlobalDispatcher) return;
  const p = String(proxyUrl || "").trim();
  try {
    if (p) {
      if (undici?.ProxyAgent) {
        undici.setGlobalDispatcher(new undici.ProxyAgent(p));
      }
      return;
    }
    if (undici?.Agent) {
      undici.setGlobalDispatcher(new undici.Agent());
    }
  } catch {
    // ignore undici proxy setup failure
  }
}

async function configureAxiosTransport(proxyAgent) {
  try {
    const axiosMod = await import("axios");
    const axios = axiosMod?.default || axiosMod;
    if (!axios?.defaults) return;
    axios.defaults.timeout = CLOB_REQUEST_TIMEOUT_MS;
    // Do not attach proxy agent objects to axios defaults:
    // clob-client internally JSON.stringifys axios config on errors, and agent objects may be circular.
    delete axios.defaults.httpAgent;
    delete axios.defaults.httpsAgent;
    delete axios.defaults.proxy;
  } catch {
    // ignore runtime axios patch failure
  }
}

function withTimeout(promise, timeoutMs, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timeout after ${timeoutMs}ms`)), timeoutMs);
    }),
  ]);
}

function floorStart(tsSec, roundSec) {
  return Math.floor(tsSec / roundSec) * roundSec;
}

function buildSlugCandidate(asset, roundLabel, startSec) {
  return `${normalizeAssetName(asset)}-updown-${roundLabel}-${startSec}`;
}

function intervalSpec(interval) {
  if (interval === "5m") return { roundSec: 300, labels: ["5m"] };
  if (interval === "15m") return { roundSec: 900, labels: ["15m"] };
  if (interval === "1h") return { roundSec: 3600, labels: ["1h", "60m", "hour"] };
  throw new Error(`Unsupported interval: ${interval}`);
}

async function loadMarketBySlug(gammaBase, slug) {
  return fetchJson(`${gammaBase.replace(/\/+$/, "")}/markets/slug/${slug}`, 30000);
}

class OrderBook {
  constructor(assetId) {
    this.assetId = assetId;
    this.bids = new Map();
    this.asks = new Map();
    this.updatedAt = null;
  }

  reset({ bids = [], asks = [] }) {
    this.bids.clear();
    this.asks.clear();
    for (const level of bids) {
      const p = Number(level.price ?? level[0]);
      const s = Number(level.size ?? level[1]);
      if (Number.isFinite(p) && Number.isFinite(s) && s > 0) this.bids.set(p, s);
    }
    for (const level of asks) {
      const p = Number(level.price ?? level[0]);
      const s = Number(level.size ?? level[1]);
      if (Number.isFinite(p) && Number.isFinite(s) && s > 0) this.asks.set(p, s);
    }
    this.updatedAt = Date.now();
  }

  update(side, price, size) {
    const p = Number(price);
    const s = Number(size);
    if (!Number.isFinite(p)) return;
    const book = side === "BUY" ? this.bids : this.asks;
    if (!Number.isFinite(s) || s <= 0) {
      book.delete(p);
    } else {
      book.set(p, s);
    }
    this.updatedAt = Date.now();
  }

  top(side, depth, desc) {
    const source = side === "bids" ? this.bids : this.asks;
    return Array.from(source.entries())
      .sort((a, b) => (desc ? b[0] - a[0] : a[0] - b[0]))
      .slice(0, depth)
      .map(([price, size]) => ({ price, size }));
  }
}

class AppState {
  constructor() {
    this.window = null;
    this.marketContext = null;
    this.ws = null;
    this.yesBook = null;
    this.noBook = null;
    this.clobClient = null;
    this.sideBuy = "BUY";
    this.orderTypeFak = "FAK";
    this.orderTypeFok = "FOK";
    this.orderTypeGtc = "GTC";
    this.lastError = null;
    this.credentials = { privateKey: "", funder: "" };
    this.openOrders = [];
    const settings = loadRuntimeSettings();
    const savedProxy = String(settings.proxyUrl || "").trim();
    const savedProxyAgent = buildProxyAgent(savedProxy);
    this.proxyUrl = savedProxyAgent ? savedProxy : "";
    this.proxyAgent = savedProxyAgent || null;
    this.rolloverTimer = null;
    this.rolloverInFlight = false;
    activeProxyAgent = this.proxyAgent;
    applyProcessProxyEnv(this.proxyUrl);
    normalizeProxyEnvCasing();
    configureUndiciProxy(this.proxyUrl).catch(() => {});
    configureAxiosTransport(this.proxyAgent).catch(() => {});
  }

  get config() {
    return {
      gammaBase: envString("PM_GAMMA_BASE", DEFAULT_GAMMA_BASE),
      clobWs: envString("PM_WS_URL", DEFAULT_CLOB_WS),
      clobHost: envString("PM_CLOB_HOST", "https://clob.polymarket.com"),
      chainId: envNumber("PM_CHAIN_ID", 137),
      proxyUrl: this.proxyUrl,
      signatureType: envNumber("PM_SIGNATURE_TYPE", 2),
      asset: "btc",
    };
  }

  setCredentials({ privateKey, funder }) {
    const nextPrivateKey = String(privateKey || "").trim();
    const nextFunder = String(funder || "").trim();
    this.credentials = { privateKey: nextPrivateKey, funder: nextFunder };
    this.clobClient = null;
    if (!(nextPrivateKey && nextFunder)) {
      this.openOrders = [];
      this.emitOpenOrders();
    } else {
      this.refreshOpenOrders().catch(() => {});
    }
    return {
      ok: Boolean(nextPrivateKey && nextFunder),
      hasPrivateKey: Boolean(nextPrivateKey),
      hasFunder: Boolean(nextFunder),
    };
  }

  async setProxy({ proxyUrl }) {
    const nextProxy = String(proxyUrl || "").trim();
    const nextAgent = buildProxyAgent(nextProxy);
    if (nextProxy && !nextAgent) {
      throw new Error("代理地址格式无效");
    }
    this.proxyUrl = nextProxy;
    this.proxyAgent = nextAgent;
    activeProxyAgent = this.proxyAgent;
    applyProcessProxyEnv(this.proxyUrl);
    normalizeProxyEnvCasing();
    await configureUndiciProxy(this.proxyUrl);
    await configureAxiosTransport(this.proxyAgent);
    saveRuntimeSettings({ proxyUrl: this.proxyUrl });
    let marketInfo = null;
    // Force downstream clients/connections to reinitialize under the new proxy.
    this.clobClient = null;
    if (this.marketContext) {
      const interval = this.marketContext.interval;
      const resolved = await this.resolveMarket(interval);
      marketInfo = await this.applyResolvedMarket(resolved, "manual");
      this.startAutoRollover();
    }
    await this.refreshOpenOrders().catch(() => {});
    return { ok: true, proxyUrl: this.proxyUrl, marketInfo };
  }

  async ensureClobClient() {
    if (this.clobClient) return;
    const cfg = this.config;
    const creds = this.credentials;
    if (!creds.privateKey || !creds.funder) {
      throw new Error("Missing credentials: please input private key and funder in the app");
    }

    applyProcessProxyEnv(this.proxyUrl);
    normalizeProxyEnvCasing();
    await configureUndiciProxy(this.proxyUrl);
    await configureAxiosTransport(this.proxyAgent);

    const clobMod = await import("@polymarket/clob-client");
    const ethersMod = await import("ethers");
    const { ClobClient, Side, OrderType } = clobMod;
    const { Wallet } = ethersMod;

    const wallet = new Wallet(creds.privateKey);
    const temp = new ClobClient(cfg.clobHost, cfg.chainId, wallet);
    const apiCreds = await withTimeout(temp.createOrDeriveApiKey(), CLOB_REQUEST_TIMEOUT_MS, "createOrDeriveApiKey");

    this.clobClient = new ClobClient(cfg.clobHost, cfg.chainId, wallet, apiCreds, cfg.signatureType, creds.funder);
    this.sideBuy = Side?.BUY ?? "BUY";
    this.orderTypeFak = OrderType?.FAK ?? "FAK";
    this.orderTypeFok = OrderType?.FOK ?? "FOK";
    this.orderTypeGtc = OrderType?.GTC ?? "GTC";
  }

  async resolveMarket(interval) {
    const cfg = this.config;
    const spec = intervalSpec(interval);
    const nowSec = Math.floor(Date.now() / 1000);
    const start = floorStart(nowSec, spec.roundSec);
    const starts = [start, start - spec.roundSec, start + spec.roundSec];

    const errors = [];
    for (const label of spec.labels) {
      for (const ts of starts) {
        const slug = buildSlugCandidate(cfg.asset, label, ts);
        try {
          const market = await loadMarketBySlug(cfg.gammaBase, slug);
          const tokenIds = parseJsonList(market?.clobTokenIds);
          if (!tokenIds || tokenIds.length < 2) {
            throw new Error("market clobTokenIds missing");
          }
          return {
            slug,
            interval,
            roundLabel: label,
            market,
            yesId: String(tokenIds[0]),
            noId: String(tokenIds[1]),
          };
        } catch (err) {
          errors.push(`${slug}: ${err.message || String(err)}`);
        }
      }
    }

    throw new Error(`Failed to resolve market for ${interval}. Tried: ${errors.join(" | ")}`);
  }

  stopWs() {
    if (!this.ws) return;
    try {
      this.ws.removeAllListeners();
      this.ws.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }

  emitOpenOrders() {
    if (!this.window) return;
    this.window.webContents.send("orders:update", {
      interval: this.marketContext?.interval || null,
      slug: this.marketContext?.slug || null,
      orders: this.openOrders,
      updatedAt: Date.now(),
    });
  }

  async refreshOpenOrders() {
    if (!this.marketContext || !this.credentials.privateKey || !this.credentials.funder) {
      this.openOrders = [];
      this.emitOpenOrders();
      return [];
    }
    await this.ensureClobClient();
    const rows = await withTimeout(
      this.clobClient.getOpenOrders(undefined, true),
      CLOB_REQUEST_TIMEOUT_MS,
      "getOpenOrders"
    );
    const assetIds = new Set([String(this.marketContext.yesId), String(this.marketContext.noId)]);
    const mapped = (Array.isArray(rows) ? rows : [])
      .filter((o) => assetIds.has(String(o?.asset_id || "")))
      .map((o) => {
        const originalSize = Number(o?.original_size);
        const matchedSize = Number(o?.size_matched);
        const remaining =
          Number.isFinite(originalSize) && Number.isFinite(matchedSize) ? Math.max(0, originalSize - matchedSize) : null;
        return {
          id: String(o?.id || ""),
          assetId: String(o?.asset_id || ""),
          direction:
            String(o?.asset_id || "") === String(this.marketContext?.yesId || "")
              ? "up"
              : String(o?.asset_id || "") === String(this.marketContext?.noId || "")
                ? "down"
                : "",
          side: String(o?.side || ""),
          outcome: String(o?.outcome || ""),
          status: String(o?.status || ""),
          price: Number(o?.price),
          originalSize: Number.isFinite(originalSize) ? originalSize : null,
          matchedSize: Number.isFinite(matchedSize) ? matchedSize : null,
          remainingSize: remaining,
          createdAt: Number(o?.created_at) || null,
          orderType: String(o?.order_type || ""),
        };
      })
      .filter((o) => o.id)
      .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    this.openOrders = mapped;
    this.emitOpenOrders();
    return mapped;
  }

  startAutoRollover() {
    this.scheduleNextRollover();
  }

  stopAutoRollover() {
    if (!this.rolloverTimer) return;
    clearTimeout(this.rolloverTimer);
    this.rolloverTimer = null;
  }

  scheduleNextRollover() {
    this.stopAutoRollover();
    if (!this.marketContext) return;
    const spec = intervalSpec(this.marketContext.interval);
    const roundMs = spec.roundSec * 1000;
    const now = Date.now();
    const nextBoundary = Math.floor(now / roundMs) * roundMs + roundMs;
    const waitMs = Math.max(500, nextBoundary - now + 1200);
    this.rolloverTimer = setTimeout(() => {
      this.checkAutoRollover().catch((err) => {
        const text = `Auto rollover failed: ${err.message || String(err)}`;
        this.window?.webContents.send("status:update", { level: "warn", text });
      });
    }, waitMs);
  }

  async checkAutoRollover() {
    if (!this.marketContext) return;
    if (this.rolloverInFlight) {
      this.scheduleNextRollover();
      return;
    }
    this.rolloverInFlight = true;
    try {
      const current = this.marketContext;
      const next = await this.resolveMarket(current.interval);
      if (!this.marketContext || this.marketContext.slug !== current.slug) return;
      if (next.slug === current.slug) return;
      await this.applyResolvedMarket(next, "auto");
    } finally {
      this.rolloverInFlight = false;
      this.scheduleNextRollover();
    }
  }

  async applyResolvedMarket(resolved, source = "manual") {
    this.marketContext = resolved;
    this.yesBook = new OrderBook(this.marketContext.yesId);
    this.noBook = new OrderBook(this.marketContext.noId);
    this.connectOrderbookWs();
    this.refreshOpenOrders().catch(() => {});
    if (source === "auto") {
      this.window?.webContents.send("status:update", {
        level: "info",
        text: `Auto switched round: ${this.marketContext.slug}`,
      });
    }
    return {
      interval: this.marketContext.interval,
      slug: this.marketContext.slug,
      question: this.marketContext.market?.question || "",
      yesId: this.marketContext.yesId,
      noId: this.marketContext.noId,
    };
  }

  pickLevels(msg) {
    const bids = Array.isArray(msg.bids) ? msg.bids : Array.isArray(msg?.book?.bids) ? msg.book.bids : [];
    const asks = Array.isArray(msg.asks) ? msg.asks : Array.isArray(msg?.book?.asks) ? msg.book.asks : [];
    return { bids, asks };
  }

  emitBook() {
    if (!this.window || !this.marketContext || !this.yesBook || !this.noBook) return;
    this.window.webContents.send("orderbook:update", {
      slug: this.marketContext.slug,
      interval: this.marketContext.interval,
      question: this.marketContext.market?.question || "",
      yes: {
        asks: this.yesBook.top("asks", ORDERBOOK_DEPTH, false),
        bids: this.yesBook.top("bids", ORDERBOOK_DEPTH, true),
      },
      no: {
        asks: this.noBook.top("asks", ORDERBOOK_DEPTH, false),
        bids: this.noBook.top("bids", ORDERBOOK_DEPTH, true),
      },
      updatedAt: Date.now(),
    });
  }

  connectOrderbookWs() {
    if (!this.marketContext) return;
    this.stopWs();

    const { clobWs } = this.config;
    const { yesId, noId } = this.marketContext;

    this.ws = new WebSocket(clobWs, this.proxyAgent ? { agent: this.proxyAgent } : undefined);

    this.ws.on("open", () => {
      this.ws.send(
        JSON.stringify({
          type: "market",
          assets_ids: [yesId, noId],
          custom_feature_enabled: false,
        })
      );
      this.window?.webContents.send("status:update", { level: "info", text: `WS subscribed: ${this.marketContext.slug}` });
    });

    this.ws.on("message", (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      const type = msg.event_type || msg.type;

      if (type === "book") {
        const { bids, asks } = this.pickLevels(msg);
        if (msg.asset_id === yesId) this.yesBook.reset({ bids, asks });
        if (msg.asset_id === noId) this.noBook.reset({ bids, asks });
        this.emitBook();
        return;
      }

      if (type === "price_change") {
        const changes = Array.isArray(msg.price_changes) ? msg.price_changes : [];
        for (const c of changes) {
          if (c.asset_id === yesId) this.yesBook.update(c.side, c.price, c.size);
          if (c.asset_id === noId) this.noBook.update(c.side, c.price, c.size);
        }
        this.emitBook();
        return;
      }

      if (type === "best_bid_ask") {
        if (msg.asset_id === yesId) {
          if (msg.best_bid) this.yesBook.update("BUY", msg.best_bid.price, msg.best_bid.size ?? 1);
          if (msg.best_ask) this.yesBook.update("SELL", msg.best_ask.price, msg.best_ask.size ?? 1);
        }
        if (msg.asset_id === noId) {
          if (msg.best_bid) this.noBook.update("BUY", msg.best_bid.price, msg.best_bid.size ?? 1);
          if (msg.best_ask) this.noBook.update("SELL", msg.best_ask.price, msg.best_ask.size ?? 1);
        }
        this.emitBook();
      }
    });

    this.ws.on("error", (err) => {
      const text = `WS error: ${err.message || String(err)}`;
      this.lastError = text;
      this.window?.webContents.send("status:update", { level: "error", text });
    });

    this.ws.on("close", () => {
      this.window?.webContents.send("status:update", { level: "warn", text: "WS closed" });
    });
  }

  async selectInterval(interval) {
    const resolved = await this.resolveMarket(interval);
    const result = await this.applyResolvedMarket(resolved, "manual");
    this.startAutoRollover();
    return result;
  }

  async placeOrder({ interval, direction, price, size, orderType }) {
    if (!this.credentials.privateKey || !this.credentials.funder) {
      throw new Error("缺少私钥或 funder，请先在程序里输入并应用凭证");
    }
    const p = Number(price);
    const qty = Number(size);
    if (!Number.isFinite(p) || p <= 0 || p >= 1) {
      throw new Error("Price must be a number between 0 and 1");
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error("Size must be > 0");
    }
    if (!["up", "down"].includes(direction)) {
      throw new Error("Direction must be up or down");
    }
    const orderTypeInput = String(orderType || "FAK").trim().toUpperCase();
    if (!["FAK", "FOK", "GTC"].includes(orderTypeInput)) {
      throw new Error("Unsupported order type");
    }

    if (!this.marketContext || this.marketContext.interval !== interval) {
      await this.selectInterval(interval);
    }

    await this.ensureClobClient();

    const tokenID = direction === "up" ? this.marketContext.yesId : this.marketContext.noId;
    const normalizedOrderType =
      orderTypeInput === "FOK" ? this.orderTypeFok : orderTypeInput === "GTC" ? this.orderTypeGtc : this.orderTypeFak;

    const response = await withTimeout(
      this.clobClient.createAndPostOrder(
        {
          tokenID,
          side: this.sideBuy,
          price: p,
          size: qty,
        },
        undefined,
        normalizedOrderType
      ),
      CLOB_REQUEST_TIMEOUT_MS,
      "createAndPostOrder"
    );

    const status =
      Number(response?.status) ||
      Number(response?.statusCode) ||
      Number(response?.response?.status) ||
      null;
    const errMsg =
      response?.error ||
      response?.data?.error ||
      response?.response?.data?.error ||
      response?.message ||
      null;
    const isFailure =
      response?.ok === false ||
      response?.success === false ||
      (Number.isFinite(status) && status >= 400) ||
      (errMsg && !response?.orderID && !response?.orderId && !response?.id);
    if (isFailure) {
      const extra = Number.isFinite(status) ? ` (status ${status})` : "";
      throw new Error(`${String(errMsg || "unknown order error")}${extra}`);
    }
    await this.refreshOpenOrders().catch(() => {});
    const orderId =
      String(
        response?.orderID ||
          response?.orderId ||
          response?.id ||
          response?.data?.orderID ||
          response?.data?.orderId ||
          response?.data?.id ||
          ""
      ).trim() || null;

    return {
      ok: true,
      interval,
      slug: this.marketContext.slug,
      direction,
      tokenID,
      price: p,
      size: qty,
      orderType: orderTypeInput,
      orderId,
    };
  }

  async cancelOrderById({ orderId }) {
    const id = String(orderId || "").trim();
    if (!id) throw new Error("orderId is required");
    if (!this.credentials.privateKey || !this.credentials.funder) {
      throw new Error("缺少私钥或 funder，请先在程序里输入并应用凭证");
    }
    await this.ensureClobClient();
    const response = await withTimeout(this.clobClient.cancelOrder({ orderID: id }), CLOB_REQUEST_TIMEOUT_MS, "cancelOrder");
    const status =
      Number(response?.status) ||
      Number(response?.statusCode) ||
      Number(response?.response?.status) ||
      null;
    const errMsg =
      response?.error ||
      response?.data?.error ||
      response?.response?.data?.error ||
      response?.errorMsg ||
      response?.message ||
      null;
    const isFailure =
      response?.ok === false ||
      response?.success === false ||
      (Number.isFinite(status) && status >= 400) ||
      (errMsg && !response?.canceled && !response?.cancelled);
    if (isFailure) {
      const extra = Number.isFinite(status) ? ` (status ${status})` : "";
      throw new Error(`${String(errMsg || "cancel order failed")}${extra}`);
    }
    await this.refreshOpenOrders().catch(() => {});
    const canceled =
      response?.canceled ??
      response?.cancelled ??
      response?.data?.canceled ??
      response?.data?.cancelled ??
      true;
    return { ok: true, orderId: id, canceled: Boolean(canceled) };
  }
}

loadEnv();
const state = new AppState();

function createWindow() {
  const win = new BrowserWindow({
    width: 1240,
    height: 820,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  win.loadFile(path.join(__dirname, "renderer/index.html"));
  state.window = win;

  win.on("closed", () => {
    state.stopAutoRollover();
    state.stopWs();
    state.window = null;
  });
}

ipcMain.handle("market:select", async (_event, interval) => {
  return state.selectInterval(String(interval || "15m"));
});

ipcMain.handle("order:place", async (_event, payload) => {
  return state.placeOrder(payload || {});
});

ipcMain.handle("order:cancel", async (_event, payload) => {
  return state.cancelOrderById(payload || {});
});

ipcMain.handle("creds:set", async (_event, payload) => {
  return state.setCredentials(payload || {});
});

ipcMain.handle("proxy:set", async (_event, payload) => {
  return state.setProxy(payload || {});
});

ipcMain.handle("app:config", async () => {
  const cfg = state.config;
  return {
    hasPrivateKey: Boolean(state.credentials.privateKey),
    hasFunder: Boolean(state.credentials.funder),
    clobHost: cfg.clobHost,
    gammaBase: cfg.gammaBase,
    ws: cfg.clobWs,
    chainId: cfg.chainId,
    proxyUrl: cfg.proxyUrl,
  };
});

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  state.stopAutoRollover();
  state.stopWs();
  if (process.platform !== "darwin") app.quit();
});
