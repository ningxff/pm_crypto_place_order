# Polymarket BTC Electron 下单助手

功能：
- 支持 BTC `5m / 15m / 1h` 市场自动定位当前轮次
- `UP / DOWN` 方向选择
- 手动输入价格
- 一键下单（支持 `FAK/FOK/GTC`）
- 实时显示 YES / NO 订单簿
- 显示当前持有订单，并支持取消订单

## 使用

1. 安装依赖

```bash
npm install
```

2. 配置环境变量

```bash
cp .env.example .env
```
注意：`私钥` 和 `funder 地址` 不从 `.env` 读取，必须在程序界面中手动输入并点击“应用凭证”。

3. 启动

```bash
npm start
```

## 打包（mac）

本项目已在 `package.json` 中配置 `electron-builder`，并固定了：

- `electronDist: "node_modules/electron/dist"`

用于避免默认解包路径导致的 `ENOENT ... MacOS/Electron` 错误。

### 1) 先生成可运行目录（更快）

```bash
npm run pack -- --x64
```

输出目录：

- `dist/mac/PM Crypto Order.app`

### 2) 生成分发包（zip/dmg）

```bash
npm run dist:mac -- --x64
```

常见输出：

- `dist/PM Crypto Order-0.1.0-mac.zip`
- `dist/PM Crypto Order-0.1.0.dmg`（如果 `dmg` 阶段成功）

如果你只想先出可用包，推荐先打 zip：

```bash
npx electron-builder --mac zip --x64
```

## 打包（Windows / Linux）

项目脚本里已有：

```bash
npm run dist
```

也可直接按平台指定：

```bash
# Windows
npx electron-builder --win

# Linux
npx electron-builder --linux
```

常见目标（可按需指定）：

```bash
# Windows nsis 安装包
npx electron-builder --win nsis

# Linux AppImage
npx electron-builder --linux AppImage
```

注意：

- 在 macOS 上原生打 mac 包最稳。
- 跨平台打包（在 mac 上直接产出 win/linux）可能需要额外工具链（如 wine/docker/CI 环境）。
- 如果跨平台失败，建议在对应系统的 CI Runner 上打包。

## 常见问题

### 1) `default Electron icon is used`

这是警告，不影响打包。后续可通过配置 `icon` 消除。

### 2) `ENOENT ... rename ... MacOS/Electron`

优先检查：

```bash
rm -rf dist
npm run pack -- --x64
```

若 `pack` 成功，再跑 `dist:mac`。  
如果仍异常，建议使用 Node 20 LTS 重新安装依赖后再打包。

## 运行说明

- 价格需在 `0~1` 之间。
- 下单是 `BUY`，订单类型按界面选择（`FAK/FOK/GTC`）。
- 1 小时市场 slug 会自动尝试 `1h/60m/hour` 三种格式，兼容不同命名。
