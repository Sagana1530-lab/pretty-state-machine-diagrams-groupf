
# Visual Diagram Editor

本機 `pretty-smd serve` 和免安裝網站共用 `camera.js`、`editor.js`、`visual.js`、Python 交易與 Renderer。此功能分支以 PR #9 的 `9f8cfaf` 為起點；先審查／合併 #9，再將本 PR 的 base 更新為 main，保留完整 commit 歷史。

## 操作

1. 選內建案例生成，或按「建立空白狀態機」。
2. 「選取」模式下可直接拖曳節點；空白處拖曳可框選。Shift 點選／Enter 增加選取，Ctrl／Cmd+A 全選，Escape 取消。平移使用 Pan、Space 或滑鼠中鍵；觸控保留雙指縮放。
3. 雙擊 State、Composite、Behavior、Region 名稱或 Transition 標籤開啟文字覆蓋編輯器。單行 Enter 儲存；多行欄位按「儲存」；Escape 取消。未命名 Region 可在 UML 元件面板選定 Region 後按「區域屬性」。空名稱會移除 displayName。
4. 選取 State／Composite 後拖曳八個大小控制點。尺寸須容納文字、子節點及區域。Composite 邊界與必要的連接點同步更新；不會將 State 拖進不同 Region。
5. 選取 Transition 後拖曳線段中點、轉折點、來源／目標端點或標籤控制點。Alt+雙擊線段新增轉折點；雙擊轉折點刪除。非法碰撞／錨點／UML 修改會拒絕並保留最後有效資料。可用「自動標籤位置」恢復指定標籤，不重排節點或重設路徑。
6. 展開 UML 元件面板，選明確的目的 Region 和種類，再按「放置到畫布」。Transition 依序點來源與目標。Composite 選取後可以新增匿名正交 Region。Entry／Exit Point 會貼附所屬 Composite 的最近邊界。
7. 右鍵選單提供屬性、複製、貼上、副本、刪除及鎖定。Ctrl／Cmd+C、V、D 使用目前編輯器的剪貼簿快照，不讀取作業系統剪貼簿。刪除前列出會連帶移除的子狀態、Region 及 Transition。複製會重新配置 ID 與內部轉移引用。
8. 可選擇 8 單位格線吸附；拖曳顯示對齊參考線。多選後可對齊或均分間距；不合法或受鎖定限制的操作會安全拒絕。
9. Ctrl／Cmd+Z、Shift+Z 或 Y 復原／重做。一次完整拖曳只提交一筆交易。Model、Layout、限制、SVG、Quality 會一併恢復。
10. 手動幾何會保留；對同一模型重新按「生成」會保留手動排版。「恢復自動排版」明確清除手動結果。無法安全增量處理時，保留有效畫面及診斷，使用者可決定改動或恢復自動排版。

## JSON 與來源

JSON 文件選單分開顯示 Model、Layout、Workspace、Quality 和原始輸入。圖形操作經 Python 驗證後同步 JSON；保留 textarea 游標與捲動位置。JSON 修改有 750 ms debounce，也可直接按「套用」。檢查 syntax、重複 JSON key、Schema、UML、幾何及引用。錯誤保留草稿及最後有效圖形；套用或放棄前不允許其他操作覆蓋草稿。

「最近修改的 JSON 欄位」以 JSON Pointer 高亮最近交易的前 12 個欄位，避免為了選取變更文字而移動使用者游標。名稱使用 Shift+Enter 可切換多行輸入，再按儲存；既有多行名稱直接顯示為 textarea。只送出實際修改的屬性，改名不會將原有多行 Behavior 或 Trigger 拆開。

已解析 Mock 生成後，編輯目標為標準 SMD。原始輸入只供參考，沒有 Process Algebra 反向轉換。Transition 以結構化 Trigger／Guard／Effect 編輯；舊 sourceText 會移到 Workspace provenance，避免遮蔽新的顯示文字。原 sourceInteractionId 及來源紀錄保留。

Semantic Model 不包含座標。Layout 不包含行為語意。Camera 使用原有 Model ↔ Canvas ↔ Screen 轉換，與兩份共用 `0.1.0-draft` Schema 分離；兩份 Schema 均未修改。

## Python 交易介面

`pretty_smd.bridge.request_action("transaction", request)` 接收 SMD source 字串、layout、options、locked、operations 及可選 provenance。成功返回已驗證 model、layout、svg、quality、diagnostics、created、provenance、edit；錯誤透過原有 422 diagnostics 回覆。傳入的模型與幾何不會被修改。

操作包括 properties、move、resize、route、label、autoLabel、create、addRegion、duplicate、paste、delete、replaceModel、replaceLayout。ID 由 Python 分配，不作顯示名稱。刪除預覽使用 delete-preview。全交易先複製，再驗證及渲染；不會提交部分有效修改。

移動重用既有 incremental routing。文字、Resize、重接等只重新計算受影響／受阻擋的轉移。其他節點位置保留。Pointer 預覽由前端與 requestAnimationFrame 處理，放開才呼叫 Python；沒有第二套 JavaScript Semantic Model 或 Layout Engine。

## Workspace 相容性

讀取舊 version 1。新的 version 2 在既有欄位之外增加 editorState：

這是本 PR 提供審查的介面變更，尚不代表其他組員已確認正式契約。

- provenance：Transition ID → 原 sourceText／sourceInteractionId。
- manual：是否保留手動幾何。
- originalSource：原始解析輸入。
- view：camera center／scale／fitOnResize、selected IDs 和 focused reference。

手動路徑、尺寸、標籤位置仍以完整 Layout 幾何保存，lock／collapsed 沿用原欄位。讀取時重新驗證所有資料及引用。view 可省略，兼容沒有視野資訊的 v2。Camera 在新裝置上會依實際畫布限制有效縮放／平移。此 Workspace 版本不更動共用 SMD／Layout Schema。

## 驗證與證據

~~~sh
python -m pip install .
python -m unittest discover -s tests -v
python -m tests.model.run_end_to_end --output-dir integration-output/suite
npm install --no-save --no-package-lock playwright@1.62.1
npx playwright install chromium firefox webkit
node tests/browser_smoke.cjs
python -m pip wheel --no-deps --wheel-dir build/wheels .
python scripts/build_browser.py --wheel build/wheels/*.whl --output dist
node tests/browser_runtime.cjs dist integration-output/browser-runtime
~~~

設定 P57_BROWSER=firefox、webkit、edge 可跑同一份真實操作驗收。VISUAL_ONLY=1 只執行視覺交易操作。完整 CI 另跑原生 SafariDriver；本機 Windows 不能宣稱已測原生 Safari。

[修改前 JSON](../benchmarks/visual-editor/visual-before.json) · [修改後 JSON](../benchmarks/visual-editor/visual-after.json) · [實際箭頭編輯](../benchmarks/visual-editor/visual-edges.json) · [編輯後 SVG](../benchmarks/visual-editor/visual-after.svg)

![雙擊編輯](../benchmarks/visual-editor/visual-inline.png)

![箭頭、節點及模型修改](../benchmarks/visual-editor/visual-edges.png)

## 範圍與限制

收合的投影或 Before 參考圖必須回到完整 After 模型再編輯。巢狀 Region 必須容納新元素；空間不足會拒絕，可先 Resize 容器。拖曳不會重新指派 Region。UML 不完整結構的 warning 會顯示，不能將 warning 解讀為正式驗收通過。課程未解析的 Grammar 與正式 R/S Converter 仍待上游契約。

歷史保留最近 15 筆；剪貼簿是此分頁的快照。畫布拖曳預覽不代表已通過驗證。大型模型仍受既有原生／Worker 工作量與時間上限保護，沒有捏造效能或語意支援數據。
