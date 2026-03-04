"use strict";

const intervalEl = document.getElementById("interval");
const directionEl = document.getElementById("direction");
const priceEl = document.getElementById("price");
const sizeEl = document.getElementById("size");
const orderTypeEl = document.getElementById("orderType");
const orderTypeHintEl = document.getElementById("orderTypeHint");
const privateKeyEl = document.getElementById("privateKey");
const funderEl = document.getElementById("funder");
const applyCredsBtn = document.getElementById("applyCredsBtn");
const proxyInputEl = document.getElementById("proxyInput");
const applyProxyBtn = document.getElementById("applyProxyBtn");
const placeBtn = document.getElementById("placeBtn");
const slugEl = document.getElementById("slug");
const questionEl = document.getElementById("question");
const statusEl = document.getElementById("status");
const eventsEl = document.getElementById("events");
const yesTbody = document.querySelector("#yesTable tbody");
const noTbody = document.querySelector("#noTable tbody");
const proxyValueEl = document.getElementById("proxyValue");
const keyStatusEl = document.getElementById("keyStatus");
const funderStatusEl = document.getElementById("funderStatus");
const holdingsListEl = document.getElementById("holdingsList");

let currentInterval = intervalEl.value;
let credsApplied = false;
let latestBestBid = { up: null, down: null };
let currentOrders = [];

const ORDER_TYPE_HINTS = {
  FAK: "FAK: 可部分成交，未成交部分立即取消。",
  FOK: "FOK: 要么全部立即成交，要么整单取消。",
  GTC: "GTC: 挂单持续有效，直到成交或被取消。",
};

function ts() {
  return new Date().toLocaleString();
}

function pushEvent(text) {
  const lines = eventsEl.textContent.trim() ? eventsEl.textContent.trim().split("\n") : [];
  lines.unshift(`[${ts()}] ${text}`);
  eventsEl.textContent = lines.slice(0, 80).join("\n");
}

function setStatus(text, isErr = false) {
  statusEl.textContent = text;
  statusEl.style.color = isErr ? "#c03221" : "#1a2128";
}

function setCredentialStatus({ hasPrivateKey, hasFunder }) {
  keyStatusEl.textContent = hasPrivateKey ? "set" : "missing";
  funderStatusEl.textContent = hasFunder ? "set" : "missing";
}

function formatMoney(v) {
  if (!Number.isFinite(v)) return "-";
  return `$${v.toFixed(4)}`;
}

function computePnlInfo(direction, buyPrice, filledQty) {
  const bid = direction === "down" ? latestBestBid.down : latestBestBid.up;
  if (!Number.isFinite(buyPrice) || !(filledQty > 0) || !Number.isFinite(bid)) {
    return { text: "未成交，无法计算", className: "" };
  }
  const pnl = (bid - buyPrice) * filledQty;
  return {
    text: formatMoney(pnl),
    className: pnl >= 0 ? "pnl-pos" : "pnl-neg",
  };
}

function updateHoldingPnl() {
  const nodes = holdingsListEl.querySelectorAll(".js-pnl");
  for (const node of nodes) {
    const direction = String(node.getAttribute("data-direction") || "");
    const buyPrice = Number(node.getAttribute("data-buy-price"));
    const filledQty = Number(node.getAttribute("data-filled-qty"));
    const { text, className } = computePnlInfo(direction, buyPrice, filledQty);
    node.textContent = `动态盈亏: ${text}`;
    node.classList.remove("pnl-pos", "pnl-neg");
    if (className) node.classList.add(className);
  }
}

function renderHoldings() {
  if (!Array.isArray(currentOrders) || currentOrders.length === 0) {
    holdingsListEl.innerHTML = "暂无订单";
    return;
  }
  const rows = currentOrders.map((o) => {
    const filledQty = Number.isFinite(o.matchedSize) ? o.matchedSize : 0;
    const pendingQty = Number.isFinite(o.remainingSize) ? o.remainingSize : null;
    const buyPrice = Number(o.price);
    const totalBuy = Number.isFinite(buyPrice) && filledQty > 0 ? buyPrice * filledQty : null;
    const pnlInfo = computePnlInfo(o.direction, buyPrice, filledQty);
    const qtyText = filledQty > 0 ? filledQty.toFixed(4) : "0.0000";
    const pendingText = Number.isFinite(pendingQty) && pendingQty > 0 ? ` / 待成交 ${pendingQty.toFixed(4)}` : "";
    return `<div class="order-row">
      <span class="order-item"><strong>${o.direction === "down" ? "DOWN" : "UP"}</strong> ${o.orderType || ""} / ${o.status || ""}</span>
      <span class="order-item">买入价: ${Number.isFinite(buyPrice) ? buyPrice.toFixed(4) : "-"}</span>
      <span class="order-item">数量: ${qtyText}${pendingText}</span>
      <span class="order-item">总买入金额: ${formatMoney(totalBuy)}</span>
      <span class="order-item js-pnl ${pnlInfo.className}" data-direction="${o.direction}" data-buy-price="${Number.isFinite(buyPrice) ? buyPrice : ""}" data-filled-qty="${filledQty}">动态盈亏: ${pnlInfo.text}</span>
      <button class="cancel-btn" data-order-id="${o.id}">取消</button>
    </div>`;
  });
  holdingsListEl.innerHTML = rows.join("");
}

async function applyProxy() {
  const proxyUrl = String(proxyInputEl.value || "").trim();
  applyProxyBtn.disabled = true;
  try {
    const result = await window.pmApi.setProxy({ proxyUrl });
    proxyValueEl.textContent = result.proxyUrl || "none";
    if (result.marketInfo) {
      if (result.marketInfo.slug) slugEl.textContent = result.marketInfo.slug;
      if (typeof result.marketInfo.question === "string") questionEl.textContent = result.marketInfo.question || "-";
    }
    setStatus(result.proxyUrl ? "代理已应用并重启连接" : "已清空代理并重启连接");
    pushEvent(result.proxyUrl ? `代理已应用并重启连接: ${result.proxyUrl}` : "代理已清空并重启连接");
  } catch (err) {
    const msg = err.message || String(err);
    setStatus(msg, true);
    pushEvent(`应用代理失败: ${msg}`);
  } finally {
    applyProxyBtn.disabled = false;
  }
}

function renderBook(tbody, book) {
  const askRows = (book.asks || []).slice().reverse();
  const bidRows = book.bids || [];
  const rows = [];

  for (const row of askRows) {
    rows.push(`<tr><td>ASK</td><td class="ask">${Number(row.price).toFixed(4)}</td><td>${Number(row.size).toFixed(2)}</td></tr>`);
  }
  for (const row of bidRows) {
    rows.push(`<tr><td>BID</td><td class="bid">${Number(row.price).toFixed(4)}</td><td>${Number(row.size).toFixed(2)}</td></tr>`);
  }

  tbody.innerHTML = rows.length ? rows.join("") : '<tr><td colspan="3">暂无数据</td></tr>';
}

async function selectMarket(interval) {
  setStatus(`加载 ${interval} market...`);
  try {
    const info = await window.pmApi.selectMarket(interval);
    slugEl.textContent = info.slug;
    questionEl.textContent = info.question || "-";
    currentInterval = interval;
    setStatus(`已订阅: ${info.slug}`);
    pushEvent(`切换市场成功: ${info.slug}`);
  } catch (err) {
    setStatus(err.message || String(err), true);
    pushEvent(`切换市场失败: ${err.message || String(err)}`);
  }
}

async function placeOrder() {
  const cfg = await window.pmApi.getConfig();
  if (!cfg.hasPrivateKey || !cfg.hasFunder) {
    credsApplied = false;
    setCredentialStatus({ hasPrivateKey: Boolean(cfg.hasPrivateKey), hasFunder: Boolean(cfg.hasFunder) });
    setStatus("缺少私钥或 funder，请先填写并点击应用凭证", true);
    pushEvent("下单失败: 缺少私钥或 funder");
    return;
  }
  if (!credsApplied) {
    setStatus("请先在程序里输入私钥和 funder，并点击应用凭证", true);
    pushEvent("下单失败: 未应用凭证");
    return;
  }
  const payload = {
    interval: currentInterval,
    direction: directionEl.value,
    price: Number(priceEl.value),
    size: Number(sizeEl.value),
    orderType: String(orderTypeEl.value || "FAK").toUpperCase(),
  };
  placeBtn.disabled = true;
  setStatus("下单中...");
  pushEvent(
    `提交下单 ${payload.direction.toUpperCase()} price=${payload.price} size=${payload.size} type=${payload.orderType}`
  );

  try {
    const result = await window.pmApi.placeOrder(payload);
    pushEvent(
      `下单成功 interval=${result.interval} slug=${result.slug} ${result.direction.toUpperCase()} price=${result.price} size=${result.size} type=${result.orderType}`
    );
    setStatus("下单成功");
  } catch (err) {
    const msg = err.message || String(err);
    pushEvent(`下单失败: ${msg}`);
    setStatus(msg, true);
  } finally {
    placeBtn.disabled = false;
  }
}

async function cancelOrder(orderId) {
  const id = String(orderId || "").trim();
  if (!id) return;
  try {
    setStatus(`取消订单中: ${id.slice(0, 8)}...`);
    await window.pmApi.cancelOrder({ orderId: id });
    pushEvent(`取消订单成功: ${id}`);
    setStatus("取消订单成功");
  } catch (err) {
    const msg = err.message || String(err);
    pushEvent(`取消订单失败: ${msg}`);
    setStatus(msg, true);
  }
}

async function applyCredentials() {
  const privateKey = String(privateKeyEl.value || "").trim();
  const funder = String(funderEl.value || "").trim();
  if (!privateKey || !funder) {
    setStatus("私钥和 funder 不能为空", true);
    pushEvent("应用凭证失败: 输入为空");
    return;
  }
  applyCredsBtn.disabled = true;
  try {
    const result = await window.pmApi.setCredentials({ privateKey, funder });
    credsApplied = Boolean(result?.ok);
    setCredentialStatus({ hasPrivateKey: Boolean(result?.hasPrivateKey), hasFunder: Boolean(result?.hasFunder) });
    if (credsApplied) {
      setStatus("凭证已应用");
      pushEvent("凭证已应用（仅保存在当前进程内存）");
    } else {
      setStatus("凭证应用失败", true);
      pushEvent("凭证应用失败");
    }
  } catch (err) {
    const msg = err.message || String(err);
    setStatus(msg, true);
    pushEvent(`应用凭证失败: ${msg}`);
  } finally {
    applyCredsBtn.disabled = false;
  }
}

window.pmApi.onOrderbook((payload) => {
  if (!payload || payload.interval !== currentInterval) return;
  if (payload.slug) slugEl.textContent = payload.slug;
  if (typeof payload.question === "string") questionEl.textContent = payload.question || "-";
  renderBook(yesTbody, payload.yes || { asks: [], bids: [] });
  renderBook(noTbody, payload.no || { asks: [], bids: [] });
  latestBestBid = {
    up: Number(payload?.yes?.bids?.[0]?.price),
    down: Number(payload?.no?.bids?.[0]?.price),
  };
  updateHoldingPnl();
});

window.pmApi.onOrders((payload) => {
  if (!payload) return;
  if (payload.interval && payload.interval !== currentInterval) return;
  currentOrders = Array.isArray(payload.orders) ? payload.orders : [];
  renderHoldings();
  updateHoldingPnl();
});

window.pmApi.onStatus((payload) => {
  if (!payload) return;
  setStatus(payload.text || "-", payload.level === "error");
  pushEvent(payload.text || "status");
});

intervalEl.addEventListener("change", () => {
  selectMarket(intervalEl.value);
});
orderTypeEl.addEventListener("change", () => {
  const v = String(orderTypeEl.value || "FAK").toUpperCase();
  orderTypeHintEl.textContent = ORDER_TYPE_HINTS[v] || ORDER_TYPE_HINTS.FAK;
});

holdingsListEl.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const btn = target.closest(".cancel-btn");
  if (!btn) return;
  const id = btn.getAttribute("data-order-id");
  if (!id) return;
  btn.setAttribute("disabled", "disabled");
  const prevText = btn.textContent;
  btn.textContent = "取消中...";
  cancelOrder(id);
  setTimeout(() => {
    btn.removeAttribute("disabled");
    btn.textContent = prevText || "取消";
  }, 2000);
});

placeBtn.addEventListener("click", placeOrder);
applyCredsBtn.addEventListener("click", applyCredentials);
applyProxyBtn.addEventListener("click", applyProxy);

(async function init() {
  try {
    const cfg = await window.pmApi.getConfig();
    credsApplied = Boolean(cfg.hasPrivateKey && cfg.hasFunder);
    proxyInputEl.value = cfg.proxyUrl || "";
    proxyValueEl.textContent = cfg.proxyUrl || "none";
    setCredentialStatus({ hasPrivateKey: Boolean(cfg.hasPrivateKey), hasFunder: Boolean(cfg.hasFunder) });
    orderTypeHintEl.textContent = ORDER_TYPE_HINTS[String(orderTypeEl.value || "FAK").toUpperCase()] || ORDER_TYPE_HINTS.FAK;
    pushEvent("配置加载完成");
  } catch (err) {
    pushEvent(`读取配置失败: ${err.message || String(err)}`);
  }

  await selectMarket(currentInterval);
})();
