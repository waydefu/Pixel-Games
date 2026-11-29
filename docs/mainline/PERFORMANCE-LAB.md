# Saint Aldric 效能量測協議（v1）

新主線已具備可重現的固定鏡頭觀測工具，與 `scripts/performance/run.mjs` 的舊 HD-2D 協議完全分開。它直接由 Chromium 開啟 `dist/index.html`（file://），阻擋其他網路／資產請求，使用真實遊戲渲染及程序場景。不是單元 mock，不是空的 WebGL scene。無需新遊戲依賴。

## 執行

```sh
npm ci
npx playwright install chromium
# 預設 high、harbour 固定鏡頭、1280×720 CSS viewport、內部短邊 1080px
npm run perf:run
# 全四個固定場景，明確固定到 low 720px，重複三次
PERF_QUALITY=low PERF_SCENE=all PERF_SHORT_SIDE=720 PERF_REPETITIONS=3 npm run perf:run
# 只做軟體渲染器的流程／shader smoke；不能宣稱手機或硬體效能
PERF_QUALITY=low PERF_SOFTWARE=1 PERF_SAMPLE_MS=10000 npm run perf:run
```

`PERF_SCENE` 可選 `town`、`street`、`coast`、`harbour`、`all`；`PERF_QUALITY` 可選 `low`、`med`、`high`、`ultra`。`PERF_SHORT_SIDE` 限制在品質檔允許區間，預設檔位下限。`PERF_WIDTH` / `PERF_HEIGHT` 設 CSS viewport（320–3840）；DPR 固定 1。`PERF_WARMUP_MS`、`PERF_SAMPLE_MS`（1000–120000）、`PERF_REPETITIONS`（1–10）控制重複；`PERF_HEADLESS=0` 允許有視窗真硬體環境，`PERF_BROWSER_PATH` 明確指定本機 Chromium，`PERF_SCREENSHOT=1` 選擇性取圖（取圖在量測完成後）。

## 證據與限制

- 場景、正午、晴天、日期、鏡頭、品質、內部短邊及 viewport 固定於 URL；不暫停環境渲染。動態解析度在這次觀測期間固定在該檔合法範圍內；此規格不是遊戲平常自動畫質行為。
- `result.json` 保存建置 meta SHA、artifact SHA256、工作樹乾淨與否、Chromium 版本、主機、渲染器、每次觀測的原始 RAF 間距、p50/p95/p99、實際畫面／場景 render target 解析度、資源物件數、場景 render pass 的 draw calls/triangles 與最後 composite pass 的統計（**都不是整幀所有 pass 的總 drawn primitives**）、錯誤與中斷原因。只在 renderer frame 實際前進時取樣，不能拿選單暫停的 rAF 當遊戲速度。
- `INVALID`：錯誤、隱藏、暫停、context loss、解析度變動、frame 未前進／跳號、無場景 draw/triangle 證據或樣本不足；`FUNCTIONAL_ONLY`：軟體／未識別 GPU 的有效流程觀測，只需至少兩個獨立完成畫面之間的間距，原始 timing 不可作效能比較；`HARDWARE_OBSERVATION`：以 unmasked renderer 的已知硬體家族與軟體／虛擬排除規則初步辨識非軟體 GPU、平均每秒至少一筆有效樣本且捕獲有效，仍需完全相同比較條件及乾淨建置的來源才可做硬體 A/B。
- **RAF 間距不是 GPU time、GPU frame completion 或顯示器實際 FPS。** GPU timer、真 Android/iOS、真機長時間電力與熱節流、人工美術／音訊仍 `NOT RUN`。不將 headless SwiftShader 假稱手機測試，不向使用者承諾特定 FPS。此工具不測移動路線或資源重建，不替代 E2E。
- 請以 `npm run perf:run` 重新建置；直接執行腳本不保證既有 artifact 由當下工作樹產生。JSON 預設位於 `performance-output/harbour/<timestamp>/`，保留原始資料，gitignore 不提交。`perf:compare` 仍是舊 HD-2D 格式，不接收此協議；新主線 A/B 必須核對相同協議、硬體、品質、viewport、實際 RT、場景、時段、暖機與樣本時間後再自行比較。不要用不同畫質或不一致 GPU 比速度。
