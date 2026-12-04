# 本機 Inline Editor 啟動失敗修正

基底為 main 6deb3f7。原失敗為 Group F integration tests [142053508286](https://github.com/yyyunx/pretty-state-machine-diagrams/actions/runs/46476937020/job/142053508286)。

## 根因與重現

日誌的 visualEditorReady 是 undefined、JSON 狀態為空，且該次沒有成功取得 visual.js。此旗標由 visual.js 頂層建立，未定義表示編輯器程式沒有執行，並非文字框等待時間不足。

在同一個 Chrome 158.0.8127.37，以隔離安裝的 Playwright 1.61.1／1.62.1 比較：原 main 的 1.61.1 自然重載可重現 visual.js HTTP 503；1.62.1 的一次 50 次載入未觸發。這是載入時序差異暴露 Server 問題，沒有把它認定為 Playwright API 不相容。

AppServer 原本在收到 TCP connection 時就取得四個 slots 之一；尚未送 HTTP 的瀏覽器閒置／預連線、靜態檔和 Python 運算都佔同一預算。滿額時在 HTTP Handler 之前直接回傳 503，故沒有一般 GET visual.js 記錄，也不會產生 JavaScript pageerror。Pages 使用靜態服務與 Pyodide Worker，不使用此 AppServer，能正常載入同一份編輯器。

確定性回歸使用真正 AppServer，先建立四條閒置 TCP connection，等四條均由 Server 接受後才開始瀏覽器驗收。原 main 的 shell 立即 503；修正後四條連線不佔 Python 運算額度，完整文字編輯、JSON、Undo／Redo、Resize、箭頭、Workspace 與匯出可正常執行。沒有 mock SVG／Python 結果。

## 修正

- 分離 16 條 socket／HTTP handler 預算與原有四個 Python API 運算 slots。TCP 連線及資源讀取不再消耗運算名額。
- 運算滿額仍回 503、busy 診斷及 Retry-After: 1；socket 超載仍受獨立限制。原 Host／Origin、CSP、8 秒 socket 時限、輸入大小及運算 deadline 保持。
- 以 finally 釋放兩種預算，錯誤不會洩漏名額。
- 瀏覽器測試先核對 shell／script 的實際 HTTP 狀態與 visual.js 初始化，再操作圖形，失敗時保存資源記錄。沒有延長原 locator Timeout，沒有略過雙擊或降低幾何、JSON、Undo 驗收。
- CI 用 Playwright 1.61.1 和 1.62.1 各自的 bundled Chromium 跑完整本機 browser Job，失敗時也上傳證據。
- 正式網站另重現測試前置條件競態：load 事件後 examples JSON 的 fetch 可能尚未完成，這時按生成只會得到 Enter JSON first。測試改等候實際案例輸入到位與本機初始自動生成完成，再點生成；沒有增加等待上限或用 sleep／重試掩蓋問題。此情況的 visualEditorReady 為 true，與原本腳本 503 根因明確區分。

事件處理、統一 Camera 轉換和 Worker 邏輯沒有修改。兩版均在實際雙擊之後才 fill，仍經正常 Pointer／dblclick listener、Python transaction、SVG 更新及 Undo／Redo。

## 執行

~~~sh
python -m unittest discover -s tests -v
npm install --no-save --no-package-lock playwright@1.61.1
npx playwright install --with-deps chromium
node tests/browser_smoke.cjs
# 再以 playwright@1.62.1 執行相同完整測試
~~~

tests/browser_startup.cjs 使用 tests/startup_server.py 的接受連線握手；不靠額外 sleep 或重試來碰運氣。tests/test_web.py 同時檢查資源在運算滿額時可讀，以及運算／socket 超載仍被拒絕。

[原 main 的資源失敗紀錄](../benchmarks/startup/baseline-161.json) · [修正後 1.61.1](../benchmarks/startup/fixed-161-scripts.json) · [修正後 1.62.1](../benchmarks/startup/fixed-162-scripts.json)

本機修正後各版 50 次自然載入均成功；這是回歸樣本，沒有據此宣稱任何效能改善百分比。完整 CI 與正式 Pages 的本次實測結果記錄於修正 PR。Pages 的既有部署與尚未合併的本機 Server 修正分開驗證，不會宣稱 PR 已發布。
