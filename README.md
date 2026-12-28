# AI 智慧車牌辨識停車場管理系統 (115-1 資料結構期末專案)

> **從期中純陣列原型升級為「六大資料結構驅動 + 真實 OCR 影像辨識 + 2D 互動式車位地圖」之智慧停車管理平台**

---

## 一、專案功能總覽（完全對應評分項目）

| 評分項目 | 系統實作方式 | 使用之資料結構與時間複雜度 |
| :--- | :--- | :--- |
| **偵測車牌入場** | 支援真實 Webcam 拍照 OCR、上傳車牌照片 OCR、合成影像真實 OCR 或鍵盤輸入；自動分配最近空車位並升起柵欄 | `SlotMinHeap.extractMinSlot()` $O(\log N)$<br>`ParkingHashTable.insert()` $O(1)$<br>`PlateTrie.insert()` $O(L)$ |
| **阻擋重複入場** | 入場前先透過雜湊函式查詢該車牌是否已在場內；若重複則立刻鎖定柵欄、紅框震動警示、警報音效並記錄稽核 | `ParkingHashTable.has(plate)` 平均 $O(1)$ |
| **偵測車牌出場** | 出場鏡頭辨識車牌後，即時從雜湊表查出進場時間與分配車位，繳費後移除在場紀錄並歸還車位 | `ParkingHashTable.delete()` 平均 $O(1)$<br>`SlotMinHeap.releaseSlot()` $O(\log N)$ |
| **阻擋不在場車牌出場** | 出場查詢時若雜湊表回傳 `null`，立即鎖定出場柵欄、LED 顯示攔截警報、阻止異常放行 | `ParkingHashTable.get(plate)` 平均 $O(1)$ |
| **出場結算時間與金額** | 自動計算總停留時數與跨凌晨 `01:00` 次數，依車種分段拆解費用（機車 `$10/時` 上限 `$30/日`；汽車 `$120/次`；15分內免費；VIP免繳） | `BillingEngine.calculateParkingFee()`<br>`HistoryLinkedList.prepend()` $O(1)$ |
| **與期中差異 + 進階功能** | 即時 16 桶雜湊視覺化、FIFO 入口排隊佇列、LIFO 操作堆疊一鍵 Undo、Trie 車牌前綴搜尋、MergeSort 歷史排序、2D 車位地圖、VIP/黑名單管控、LocalStorage 持久化 | `Queue` / `Stack` / `Trie` / `DoublyLinkedList + MergeSort` / `Set` |

---

## 二、期中 Demo (v1.0) vs 期末專題 (v2.0) 差異比較

| 比較面向 | 期中版本 (v1.0) | 期末升級版 (v2.0) |
| :--- | :--- | :--- |
| **在場車輛資料結構** | 單純 JS 陣列 `Array.find()`，查詢為 $O(N)$ | 手寫 **`ParkingHashTable` (Separate Chaining)**，平均 $O(1)$，並附即時 16 桶碰撞視覺化 |
| **車位分配演算法** | 僅以整數加減剩餘車位數，無法知道停在哪一格 | 手寫 **`SlotMinHeap` (最小堆積)**，以 $O(\log N)$ 自動指派離入口最近的空位（`A-01~A-30`, `M-01~M-50`）並同步顯示於 **2D 平面地圖** |
| **車牌偵測技術** | 僅手動鍵盤輸入或隨機字串，無影像辨識 | 整合 **Tesseract.js 真實 OCR 引擎** 與 Canvas 灰階二值化前處理，支援真實鏡頭擷取、照片上傳與合成車牌實測 |
| **歷史紀錄與排序** | 一般陣列，無法依金額或時數排序 | 手寫 **`HistoryLinkedList` (雙向鏈結串列)** + **`MergeSort`** $O(N \log N)$ 穩定排序 |
| **車道排隊與誤操作復原** | 無排隊機制、操作錯誤無法復原 | 新增 **`EntryQueue` (FIFO)** 入口排隊佇列與 **`OperationStack` (LIFO)** 一鍵復原 Undo 功能 |
| **快速搜尋與安全管控** | 無搜尋功能、無名單控管 | 新增 **`PlateTrie` (前綴樹)** $O(L)$ 即時搜尋、`Set` $O(1)$ VIP 免繳與黑名單異常攔截 |
| **程式架構與資料保存** | 單一 HTML 檔，重新整理即清空資料 | 模組化拆檔（`dataStructures.js` / `billingEngine.js` / `ocrScanner.js` / `app.js`）+ **`LocalStorage` 持久化** |

---

## 三、專案目錄結構

```text
115-1_DataStructure_SmartParking/
├── index.html                 # 主系統互動介面
├── css/
│   └── styles.css             # 柵欄動畫、異常震動警示、車位地圖與雜湊桶高亮樣式
├── js/
│   ├── dataStructures.js      # 六大核心手寫資料結構 (HashTable, MinHeap, DoublyLinkedList+MergeSort, Queue, Stack, Trie)
│   ├── billingEngine.js       # 凌晨 01:00 跨日分段計費、15分鐘緩衝與 VIP 減免演算法
│   ├── ocrScanner.js          # Tesseract.js 真實 OCR 與影像前處理管線
│   └── app.js                 # 主控邏輯、資料流整合、視覺化渲染與 LocalStorage 持久化
├── docs/                      # 期末繳交文件 (製作理念、流程圖與程式碼講解稿、AI對話紀錄、Demo腳本)
└── README.md                  # 專案說明文件
```

---

## 四、如何執行本系統

本專案為純前端模組化網頁系統，**無須安裝任何後端環境即可執行**：

1. 下載或 `git clone` 本專案至本機電腦。
2. 直接雙擊打開 `index.html`（或使用 VS Code `Live Server` / `python -m http.server 8080` 開啟以啟用完整 Webcam 權限）。
3. 開啟瀏覽器即可體驗所有功能（建議使用 Chrome / Edge 桌面版）。

---

## 五、核心資料流向速查（方法與方法間的資料傳遞）

1. **入場流程**：`simulateEntry()` → `normalizePlate()` → `blacklistSet.has()` → `parkingHashTable.has()`（若重複則進入 `triggerBlockedAlert('DUPLICATE_ENTRY')`）→ `carSlotHeap/motoSlotHeap.extractMinSlot()` → `parkingHashTable.insert()` → `plateTrie.insert()` → `operationStack.push()` → `openGateWithAutoClose()` → `renderAll()`
2. **出場與結算流程**：`simulateExitLookup()` → `parkingHashTable.get()`（若不在場則進入 `triggerBlockedAlert('NOT_IN_LOT')`）→ `BillingEngine.calculateParkingFee()` → `renderBillingDetailCard()` → `confirmPaymentAndOpenGate()` → `parkingHashTable.delete()` → `plateTrie.delete()` → `releaseSlot()` → `historyLinkedList.prepend()` → `operationStack.push()` → `openGateWithAutoClose()` → `renderAll()`
