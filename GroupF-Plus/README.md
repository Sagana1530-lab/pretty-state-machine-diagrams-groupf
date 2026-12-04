# Group F 整合版

Group F 提供 SMD 驗證、自動排版、視覺編輯、排版品質與匯出。網站加入兩種輸入流程。

- 展開「從 Process Algebra 產生圖形」可使用 Task1E 檢查語法、查看 AST，或把 PA 與 metadata 轉成 SMD。轉換成功後可使用 Group F 的排版選項及編輯工具，原始 PA 和 metadata 保留在「原始輸入」。
- 「開啟固定座標繪圖」可貼上或上傳 Task1D JSON，依提供的座標預覽及下載 SVG。畫面採用修正後的轉移標籤圖層。此對話框獨立於 Group F 的編輯資料。

## 拖曳

在 F 畫布拖空白處可平移，拖節點可調整其位置，按住 Shift 拖空白處可框選。D 的固定座標預覽可拖移視圖，匯出仍採輸入座標。

## 本機啟動

需要 Python 3.10 以上。從解壓縮的目錄執行：

```sh
python -m pip install "git+https://github.com/yyyunx/pretty-state-machine-diagrams.git@d694e5d0bbb0a721ffe303c3bc5ffb8e2aad3e92"
python serve.py
```

開啟 http://127.0.0.1:3000/ 。

## 限制

PA 轉換使用 Task1E 的暫定預覽規則。完整 PA 語意仍待核定。這條轉接目前拒絕跨區域 PA 轉移、submachine 和帶有 Task1E 自訂版面的輸入。D 的固定座標 JSON 可獨立檢視，未轉換成 F 的可編輯模型。一般 F 的 SMD JSON 和 Mock JSON 流程可照常使用。

來源版本：F `d694e5d`、E `4a4e5ad`、D `08c5c43`。
