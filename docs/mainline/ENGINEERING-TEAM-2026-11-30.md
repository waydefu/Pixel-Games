# Saint Aldric｜工程團隊整合迭代（#150）

## 範圍與基準

2026-11-30 Owner 授權多代理工程團隊自主研究與改善。起始 main `3c8fb18fbaab95ddef7825ba3688ec71a3f52464` 仍是舊 HD-2D 發布；候選 #147 已通過其 SHA `21336084c47a80740a5962d738d462246e44fe82` 的 required check、collaboration、桌面與手機 E2E。本輪以該候選為依賴開**獨立工作分支**，不覆寫 #147、不移除歷史舊版、不擅自合併或改 GitHub Pages Source/Ruleset。待基礎主線遷移依治理決策完成再進 main；本文件為候選版本交付，不是發布公告。

六個子代理各自持有獨立檔案範圍、修改及行為測試；主控負責整合、量測協議和證據。交叉複審包含 game↔save/farm/market、game↔world/碰撞、render↔environment/資源所有權、UI↔save/game 暫停契約，以及 environment→benchmark 的分類證據。沒有更換引擎或新增第三方素材／執行依賴。

## 已落地改良

| 工程領域 | 主要修復／提升 | 證據與邊界 |
| --- | --- | --- |
| 玩法／輸入 | 依實際登船對象操控、手機水平轉向、v1 可選 boat.id、上下船候選與合法落點、碰撞／地形邊界、IME 實體鍵、drag fallback、pointer cancellation、失焦與暫停輸入清除、釣魚狀態／短按、合法魚種與滿包。 | Node 建立真實 Three scene 與 DOM 事件替身，seed7 真實三艘划艇逐一上船、划行、保存回復、下船；非完整實機互動。仍為單一最近操控船位置持久化，不是多船存檔。 |
| 保存／生活循環 | canonical v1 snapshot、防惡意魚獲顯示字串、未知版本 slot 保護、寫入驗證、相同內容不覆蓋 rolling backup、金幣及容量上限、滿栈交易與收成原子性；跨午夜、季節、雨／霜、恢復合法農地圍欄、漸進作物矩陣每秒最多 4 次而離散變化立即。 | 保持原 `aldric.save`、備份／設定，不讀或刪舊 HD-2D slot；19 項新增持久化/農耕回歸；手機及人眼 NOT RUN。 |
| 幀管線／生命週期 | Bloom additive upsample 不清除前級，僅需要時重配 RT；low 不配置 Bloom pyramid；resize 更新 CSM aspect 並以真正短邊呈現解析度；自動畫質在手機首次渲染就從檔位合法下限開始，避免等 90 個昂貴的幀才降採樣，手動品質與固定量測仍保留原值；按需 RAF、背景／BFCache 停止並重設時間；WebGL context loss 停止無效場景，保存或匯出、明確提示重載重建 GPU-only bake；資源 owner、冪等 dispose。 | Node lifecycle regression，包括實際 pagehide callback 的 BFCache/非 BFCache 行為；真實 driver 恢復或完整資源重烘焙驗收仍 NOT RUN。 |
| 海洋／天氣／材質 | FFT Hermitian 共軛符號修正（獨立 DFT）、高度／水平位移；CPU 合併取樣與 scratch；GLSL 逆序 smoothstep 轉等價正序、避免負值 pow、水岸高度圖 texel centre；月相/光照一致、天空 RT 故障恢復、負責任的音訊限制與 cleanup。 | 任一畫質未減少 FFT 網格、取樣頻率、雨滴數或材質 bank。60,000 probes×5、同 Ultra FFT 網格，Node CPU 舊 40.24–41.14ms、新 20.84–21.31ms、累加差 0（代理實測微基準，約 1.9×；非 GPU 幀率或整個遊戲效能）。13 項新增環境回歸。 |
| 世界／地形 | 修正 ring road object point 取錯欄位；保留既有 RNG 及正常 lot，移除路面重疊的建物；渲染建築 frontage orthonormal、真實城牆與城堡 OBB、地形邊界一致；修正東門與鄰近道路連接。 | seed7 城鎮 400→325 棟 ordinary lot，325 棟保留原 x/z/ax/az/seed。修復環路約 1031.58m，主要地標、碼頭及農地保留，東門小幅移位並加約 25m link。非整圖重抽樣；世界動線及美術仍需人工行走/畫面驗收。 |
| UI／手機 | 畫質白名單、自動繼續保存成功才切換、匯入／匯出錯誤回饋、取消匯入無隱性提交、清除存檔不被 pagehide 復寫；modal 互斥、焦點 trap、語意、safe-area 和手機捲動。 | 7 項新增設定/錯誤回歸；原 E2E 保留、增加實際 UI 和故障注入，不引入額外啟動/重載或提高原超時。 |
| 主控／量測 | 新 `npm run perf:run` 使用真正 single-file `dist/index.html` 固定四鏡頭，記錄原始 RAF spacing、scene calls/triangles、實際 scene RT、資源、GPU identity、錯誤及 artifact SHA256；軟體或未知 GPU 僅 FUNCTIONAL_ONLY。 | [PERFORMANCE-LAB](PERFORMANCE-LAB.md) 與單元測試；不是 GPU timer，不是手機熱節流，不替代真正陰影/畫質驗收。 |

## 測試分類

- 原候選基準：`npm run validate` 43/43，standalone HTML 858,111 bytes，externalAssets 0。
- 完整 Node 回歸：111/111 PASS（原 43 + 新 68）；本機高並行時世界測試 worker 提前結束、個別重跑 7/7 通過，完整串行通過。`npm test` 使用 `--test-concurrency=1` 限制真實幾何測試的峰值資源；沒有移除／跳過任何 Node 測試或提高瀏覽器 timeout。最終候選證據以本 PR 的最終提交／Actions 運行為準。區分本機 Chromium (可取得版本) 與遠端釘版 Chromium，任何軟體光柵結果只是功能、GLSL、DOM、保存的證據，不是 F8 Ultra 的 FPS。
- 第一輪 #151 遠端 E2E 發現：手機所有 45 shader linked、觸控、選單與存檔通過，但全流程在重新載入後超過 360 秒；桌面則一直走到新增的 context-loss 檢查才遇到 360 秒整體上限，另外 high file:// 已通過。診斷不是功能斷言失敗。依據實際 trace 將獨立的 reload 和 WebGL context loss 重新劃成獨立場景案例（各保留原斷言、保留 360 秒上限），並修正自動畫質開始階段的過量像素著色；後續 CI 結果仍需按最終 SHA 判讀。
- 後續遠端 mobile 已顯示 2/2 實際案例 PASS（另兩項是桌面限定的預期 skip）；但 desktop 四個序列的場景冷啟動超過 CI job 原有 15 分鐘上限，runner CANCELLED。改用同一份完整 Playwright 測試集、固定每 runner 單一 worker 的 2 個 desktop shard（`--fully-parallel --shard=1/2`、`2/2`），不變動場景、畫質、測試 timeout 或 required check 的全綠條件；mobile 保持自己的 runner。以每個桌面 test 的獨立 context 分割，而非 mock、刪減或只選容易通過的 case。
- `npm run test:e2e` 保留原有低檔 desktop/mobile gameplay、真存檔重載與預設高 file://，另加 modal/fault injection/context loss；真手機 file://、WebGL context driver 與重新烘焙、完整釣魚/四季/市集手動循環、POCO 橫直向與熱控、iOS Safari、音訊、美術 NOT RUN，彙總於 #120。

## 不宣稱完成／後續

- 四個畫質檔的解析度、MSAA 契約與效果均保留；shader 修復、路網改善在真實 GPU 和人工美術可感受的程度待量測。
- 不導入 Rust/wgpu、WebGPU 或新依賴；平面反射、多存檔、完整 NPC 作息、世界串流仍未實作；不把 #146 的完整願景當成完成。
- 目前 context-loss 策略是保護進度與明確 reload/rebuild，不是在失效 context 上假裝原地繼續。
- 回退：獨立工作分支可丟棄或 revert 本輪提交；不改已合併歷史、舊版保存、已部署 Pages 或其他 open PR。實際整合時先完成 #147，再以最新 main 與本分支調整 PR base、重跑所有 required checks，再由 Owner 決定合併。#137/#142/#143 舊主線 PR 不自動移植，#149 研究維持獨立。
