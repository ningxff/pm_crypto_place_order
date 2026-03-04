"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("pmApi", {
  getConfig: () => ipcRenderer.invoke("app:config"),
  setProxy: (payload) => ipcRenderer.invoke("proxy:set", payload),
  setCredentials: (payload) => ipcRenderer.invoke("creds:set", payload),
  selectMarket: (interval) => ipcRenderer.invoke("market:select", interval),
  placeOrder: (payload) => ipcRenderer.invoke("order:place", payload),
  cancelOrder: (payload) => ipcRenderer.invoke("order:cancel", payload),
  onOrderbook: (handler) => {
    const fn = (_event, payload) => handler(payload);
    ipcRenderer.on("orderbook:update", fn);
    return () => ipcRenderer.removeListener("orderbook:update", fn);
  },
  onOrders: (handler) => {
    const fn = (_event, payload) => handler(payload);
    ipcRenderer.on("orders:update", fn);
    return () => ipcRenderer.removeListener("orders:update", fn);
  },
  onStatus: (handler) => {
    const fn = (_event, payload) => handler(payload);
    ipcRenderer.on("status:update", fn);
    return () => ipcRenderer.removeListener("status:update", fn);
  },
});
