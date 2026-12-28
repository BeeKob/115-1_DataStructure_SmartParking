/**
 * ============================================================================
 * 115-1 資料結構期末專案 — 核心資料結構模組 (js/dataStructures.js)
 * ============================================================================
 * 本模組以純 JavaScript 手寫實作 6 種經典資料結構，完全取代期中版本的線性陣列搜尋：
 *  1. HashTable (雜湊表，採用 Separate Chaining 分離鏈結法解決碰撞)
 *     - 儲存「目前場內車輛」，提供 O(1) 平均時間複雜度之入場登記、重複入場阻擋、出場查詢與移除。
 *  2. SlotMinHeap (最小堆積 Min-Heap)
 *     - 管理「可用車位編號」，確保車輛入場時以 O(log N) 自動分配離入口最近之最小編號空位，
 *       出場時再以 O(log N) 歸還車位。
 *  3. DoublyLinkedList (雙向鏈結串列) + MergeSort (合併排序 O(N log N))
 *     - 儲存「歷史出場收費紀錄」，支援 O(1) 頭端插入與多欄位合併排序。
 *  4. EntryQueue (佇列 FIFO - 鏈結實作)
 *     - 模擬「入口車道排隊佇列」，支援多台車輛依序 enqueue / dequeue 進場。
 *  5. OperationStack (堆疊 LIFO)
 *     - 記錄所有「系統操作與攔截事件」，並支援 O(1) pop() 一鍵復原 (Undo) 上一步操作。
 *  6. PlateTrie (前綴樹 Trie)
 *     - 支援 O(L) 車牌前綴即時自動補全與快速查詢 (L 為車牌字串長度)。
 * ============================================================================
 */

/* --------------------------------------------------------------------------
 * 1. HashTable (雜湊表 - Separate Chaining 處理碰撞)
 * -------------------------------------------------------------------------- */
class HashNode {
    constructor(key, value) {
        this.key = key;       // 車牌號碼 (例如 "ABC-1234")
        this.value = value;   // 車輛紀錄物件 { plate, type, entryTime, slotId, isVip }
        this.next = null;     // 鏈結指向同一個 Bucket 內的下一個節點
    }
}

class ParkingHashTable {
    /**
     * @param {number} capacity 雜湊桶數量 (預設 16 個桶，方便視覺化展示碰撞鏈結)
     */
    constructor(capacity = 16) {
        this.capacity = capacity;
        this.buckets = new Array(capacity).fill(null);
        this.size = 0;
        this.collisionCount = 0;
    }

    /**
     * 多項式滾動雜湊函式 (Polynomial Rolling Hash)
     * 將車牌字串轉換為 [0, capacity - 1] 的整數索引
     * @param {string} plate
     * @returns {number} bucketIndex
     */
    hash(plate) {
        const str = String(plate).toUpperCase().trim();
        let hashValue = 0;
        const PRIME = 31;
        for (let i = 0; i < str.length; i++) {
            hashValue = (hashValue * PRIME + str.charCodeAt(i)) % this.capacity;
        }
        return hashValue;
    }

    /**
     * 檢查車牌是否已在場內 — 時間複雜度：平均 O(1)
     * 用於【阻擋重複入場】與【阻擋不在場車牌出場】
     * @param {string} plate
     * @returns {boolean}
     */
    has(plate) {
        return this.get(plate) !== null;
    }

    /**
     * 依車牌取得場內車輛紀錄 — 時間複雜度：平均 O(1)
     * @param {string} plate
     * @returns {object|null}
     */
    get(plate) {
        const index = this.hash(plate);
        let current = this.buckets[index];
        while (current !== null) {
            if (current.key === plate) {
                return current.value;
            }
            current = current.next;
        }
        return null;
    }

    /**
     * 新增車輛紀錄至雜湊表 — 時間複雜度：平均 O(1)
     * 若車牌已存在回傳 false (阻擋重複入場)
     * @param {string} plate
     * @param {object} vehicleRecord
     * @returns {{ success: boolean, bucketIndex: number, collided: boolean }}
     */
    insert(plate, vehicleRecord) {
        const index = this.hash(plate);
        let current = this.buckets[index];

        // 檢查是否重複鍵值
        while (current !== null) {
            if (current.key === plate) {
                return { success: false, bucketIndex: index, collided: false };
            }
            current = current.next;
        }

        const newNode = new HashNode(plate, vehicleRecord);
        const collided = this.buckets[index] !== null;
        if (collided) {
            this.collisionCount++;
        }
        // 頭插法加入鏈結串列
        newNode.next = this.buckets[index];
        this.buckets[index] = newNode;
        this.size++;

        return { success: true, bucketIndex: index, collided };
    }

    /**
     * 從雜湊表刪除已出場車輛 — 時間複雜度：平均 O(1)
     * @param {string} plate
     * @returns {object|null} 被移除的車輛物件，若不在場回傳 null
     */
    delete(plate) {
        const index = this.hash(plate);
        let current = this.buckets[index];
        let prev = null;

        while (current !== null) {
            if (current.key === plate) {
                if (prev === null) {
                    this.buckets[index] = current.next;
                } else {
                    prev.next = current.next;
                }
                this.size--;
                return current.value;
            }
            prev = current;
            current = current.next;
        }
        return null;
    }

    /**
     * 取得所有場內車輛陣列 (依進場時間新到舊排序，供 UI 列表顯示)
     * @returns {Array<object>}
     */
    toArray() {
        const result = [];
        for (let i = 0; i < this.capacity; i++) {
            let current = this.buckets[i];
            while (current !== null) {
                result.push(current.value);
                current = current.next;
            }
        }
        return result.sort((a, b) => new Date(b.entryTime) - new Date(a.entryTime));
    }

    /**
     * 取得各 Bucket 的鏈結狀態快照，供「資料結構視覺化檢視器」繪製
     */
    getBucketsSnapshot() {
        const snapshot = [];
        for (let i = 0; i < this.capacity; i++) {
            const chain = [];
            let current = this.buckets[i];
            while (current !== null) {
                chain.push({
                    plate: current.key,
                    type: current.value.type,
                    slotId: current.value.slotId
                });
                current = current.next;
            }
            snapshot.push({ bucketIndex: i, chain });
        }
        return snapshot;
    }

    /**
     * 計算負載因子 (Load Factor = size / capacity)
     */
    getLoadFactor() {
        return Number((this.size / this.capacity).toFixed(2));
    }

    clear() {
        this.buckets = new Array(this.capacity).fill(null);
        this.size = 0;
        this.collisionCount = 0;
    }
}

/* --------------------------------------------------------------------------
 * 2. SlotMinHeap (最小堆積 — 自動分配離入口最近空車位)
 * -------------------------------------------------------------------------- */
class SlotMinHeap {
    /**
     * @param {string} prefix 車位前綴 (例如 "A-" 代表汽車, "M-" 代表機車)
     * @param {number} maxSlots 最大車位數
     */
    constructor(prefix, maxSlots) {
        this.prefix = prefix;
        this.maxSlots = maxSlots;
        this.heap = [];
        this.reset();
    }

    reset() {
        this.heap = [];
        for (let i = 1; i <= this.maxSlots; i++) {
            this.insertNumber(i);
        }
    }

    /**
     * 插入空車位編號並上濾 (Heapify Up) — 時間複雜度 O(log N)
     * @param {number} num
     */
    insertNumber(num) {
        if (this.heap.includes(num)) return;
        this.heap.push(num);
        this._bubbleUp(this.heap.length - 1);
    }

    /**
     * 歸還車位字串 (例如 "A-03")
     * @param {string} slotId
     */
    releaseSlot(slotId) {
        if (!slotId) return;
        const num = parseInt(String(slotId).replace(/[^0-9]/g, ''), 10);
        if (!isNaN(num) && num >= 1 && num <= this.maxSlots) {
            this.insertNumber(num);
        }
    }

    /**
     * 取出最小編號空車位並下濾 (Heapify Down) — 時間複雜度 O(log N)
     * @returns {string|null} 例如 "A-01"
     */
    extractMinSlot() {
        if (this.heap.length === 0) return null;
        const minNum = this.heap[0];
        const last = this.heap.pop();
        if (this.heap.length > 0) {
            this.heap[0] = last;
            this._sinkDown(0);
        }
        return `${this.prefix}${String(minNum).padStart(2, '0')}`;
    }

    /**
     * 指定佔用特定車位 (用於還原 localStorage 或初始展示資料)
     * @param {string} slotId
     */
    occupySpecificSlot(slotId) {
        const num = parseInt(String(slotId).replace(/[^0-9]/g, ''), 10);
        const idx = this.heap.indexOf(num);
        if (idx === -1) return false;
        const last = this.heap.pop();
        if (idx < this.heap.length) {
            this.heap[idx] = last;
            this._bubbleUp(idx);
            this._sinkDown(idx);
        }
        return true;
    }

    peekMinSlot() {
        if (this.heap.length === 0) return null;
        return `${this.prefix}${String(this.heap[0]).padStart(2, '0')}`;
    }

    getAvailableCount() {
        return this.heap.length;
    }

    _bubbleUp(index) {
        while (index > 0) {
            const parent = Math.floor((index - 1) / 2);
            if (this.heap[parent] <= this.heap[index]) break;
            [this.heap[parent], this.heap[index]] = [this.heap[index], this.heap[parent]];
            index = parent;
        }
    }

    _sinkDown(index) {
        const len = this.heap.length;
        while (true) {
            let smallest = index;
            const left = 2 * index + 1;
            const right = 2 * index + 2;

            if (left < len && this.heap[left] < this.heap[smallest]) {
                smallest = left;
            }
            if (right < len && this.heap[right] < this.heap[smallest]) {
                smallest = right;
            }
            if (smallest === index) break;
            [this.heap[index], this.heap[smallest]] = [this.heap[smallest], this.heap[index]];
            index = smallest;
        }
    }
}

/* --------------------------------------------------------------------------
 * 3. DoublyLinkedList (雙向鏈結串列) + MergeSort (合併排序)
 *    用於管理歷史出場與收費紀錄
 * -------------------------------------------------------------------------- */
class DoublyListNode {
    constructor(data) {
        this.data = data;
        this.prev = null;
        this.next = null;
    }
}

class HistoryLinkedList {
    constructor() {
        this.head = null;
        this.tail = null;
        this.length = 0;
    }

    /**
     * 從頭端插入最新出場紀錄 — 時間複雜度 O(1)
     * @param {object} record
     */
    prepend(record) {
        const newNode = new DoublyListNode(record);
        if (!this.head) {
            this.head = this.tail = newNode;
        } else {
            newNode.next = this.head;
            this.head.prev = newNode;
            this.head = newNode;
        }
        this.length++;
    }

    /**
     * 從尾端插入 (用於依序還原資料) — 時間複雜度 O(1)
     */
    append(record) {
        const newNode = new DoublyListNode(record);
        if (!this.tail) {
            this.head = this.tail = newNode;
        } else {
            newNode.prev = this.tail;
            this.tail.next = newNode;
            this.tail = newNode;
        }
        this.length++;
    }

    /**
     * 移除頭端最新一筆紀錄 (用於 Undo 復原出場) — 時間複雜度 O(1)
     */
    removeFirst() {
        if (!this.head) return null;
        const removed = this.head.data;
        if (this.head === this.tail) {
            this.head = this.tail = null;
        } else {
            this.head = this.head.next;
            this.head.prev = null;
        }
        this.length--;
        return removed;
    }

    /**
     * 依指定條件刪除節點
     */
    removeByPredicate(predicate) {
        let current = this.head;
        while (current) {
            if (predicate(current.data)) {
                if (current.prev) current.prev.next = current.next;
                else this.head = current.next;

                if (current.next) current.next.prev = current.prev;
                else this.tail = current.prev;

                this.length--;
                return current.data;
            }
            current = current.next;
        }
        return null;
    }

    toArray() {
        const arr = [];
        let current = this.head;
        while (current) {
            arr.push(current.data);
            current = current.next;
        }
        return arr;
    }

    /**
     * 使用合併排序 (Merge Sort) 進行穩定排序 — 時間複雜度 O(N log N)
     * @param {'TIME_DESC'|'FEE_DESC'|'DURATION_DESC'} sortBy
     * @returns {Array<object>}
     */
    getSortedArray(sortBy = 'TIME_DESC') {
        const arr = this.toArray();
        const comparator = (a, b) => {
            if (sortBy === 'FEE_DESC') return b.fee - a.fee;
            if (sortBy === 'DURATION_DESC') return (b.totalMinutes || 0) - (a.totalMinutes || 0);
            return new Date(b.exitTime) - new Date(a.exitTime);
        };
        return HistoryLinkedList.mergeSort(arr, comparator);
    }

    static mergeSort(arr, compareFn) {
        if (arr.length <= 1) return arr;
        const mid = Math.floor(arr.length / 2);
        const left = HistoryLinkedList.mergeSort(arr.slice(0, mid), compareFn);
        const right = HistoryLinkedList.mergeSort(arr.slice(mid), compareFn);
        return HistoryLinkedList._merge(left, right, compareFn);
    }

    static _merge(left, right, compareFn) {
        const merged = [];
        let i = 0;
        let j = 0;
        while (i < left.length && j < right.length) {
            if (compareFn(left[i], right[j]) <= 0) {
                merged.push(left[i++]);
            } else {
                merged.push(right[j++]);
            }
        }
        while (i < left.length) merged.push(left[i++]);
        while (j < right.length) merged.push(right[j++]);
        return merged;
    }

    getTotalRevenue() {
        let sum = 0;
        let current = this.head;
        while (current) {
            sum += Number(current.data.fee || 0);
            current = current.next;
        }
        return sum;
    }

    clear() {
        this.head = null;
        this.tail = null;
        this.length = 0;
    }
}

/* --------------------------------------------------------------------------
 * 4. EntryQueue (佇列 FIFO — 入口車道排隊佇列)
 * -------------------------------------------------------------------------- */
class QueueNode {
    constructor(value) {
        this.value = value;
        this.next = null;
    }
}

class EntryQueue {
    constructor() {
        this.front = null;
        this.rear = null;
        this.size = 0;
    }

    /**
     * 車輛加入排隊車道尾端 — 時間複雜度 O(1)
     */
    enqueue(item) {
        const node = new QueueNode(item);
        if (!this.rear) {
            this.front = this.rear = node;
        } else {
            this.rear.next = node;
            this.rear = node;
        }
        this.size++;
    }

    /**
     * 取出隊首車輛進行進場 — 時間複雜度 O(1)
     */
    dequeue() {
        if (!this.front) return null;
        const item = this.front.value;
        this.front = this.front.next;
        if (!this.front) {
            this.rear = null;
        }
        this.size--;
        return item;
    }

    peek() {
        return this.front ? this.front.value : null;
    }

    isEmpty() {
        return this.size === 0;
    }

    toArray() {
        const arr = [];
        let current = this.front;
        while (current) {
            arr.push(current.value);
            current = current.next;
        }
        return arr;
    }

    clear() {
        this.front = null;
        this.rear = null;
        this.size = 0;
    }
}

/* --------------------------------------------------------------------------
 * 5. OperationStack (堆疊 LIFO — 系統日誌與一鍵復原 Undo 堆疊)
 * -------------------------------------------------------------------------- */
class OperationStack {
    constructor(maxSize = 50) {
        this.items = [];
        this.maxSize = maxSize;
    }

    /**
     * 壓入一筆操作紀錄 — 時間複雜度 O(1)
     * @param {{ action: string, plate: string, detail: string, timestamp: string, undoPayload?: object }} op
     */
    push(op) {
        this.items.push(op);
        if (this.items.length > this.maxSize) {
            this.items.shift();
        }
    }

    /**
     * 彈出最近一筆操作 (用於 Undo) — 時間複雜度 O(1)
     */
    pop() {
        if (this.items.length === 0) return null;
        return this.items.pop();
    }

    peek() {
        if (this.items.length === 0) return null;
        return this.items[this.items.length - 1];
    }

    size() {
        return this.items.length;
    }

    /**
     * 回傳由新到舊的操作堆疊清單 (Top 在最上方)
     */
    toReversedArray() {
        return [...this.items].reverse();
    }

    clear() {
        this.items = [];
    }
}

/* --------------------------------------------------------------------------
 * 6. PlateTrie (前綴樹 — 車牌前綴 O(L) 即時搜尋與自動補全)
 * -------------------------------------------------------------------------- */
class TrieNode {
    constructor() {
        this.children = {};
        this.isEndOfPlate = false;
        this.plate = null;
    }
}

class PlateTrie {
    constructor() {
        this.root = new TrieNode();
    }

    /**
     * 插入車牌字串 — 時間複雜度 O(L), L 為車牌長度
     */
    insert(plate) {
        const clean = String(plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
        let node = this.root;
        for (const ch of clean) {
            if (!node.children[ch]) {
                node.children[ch] = new TrieNode();
            }
            node = node.children[ch];
        }
        node.isEndOfPlate = true;
        node.plate = plate;
    }

    /**
     * 刪除車牌字串 — 時間複雜度 O(L)
     */
    delete(plate) {
        const clean = String(plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
        const _remove = (node, depth) => {
            if (!node) return false;
            if (depth === clean.length) {
                if (!node.isEndOfPlate) return false;
                node.isEndOfPlate = false;
                node.plate = null;
                return Object.keys(node.children).length === 0;
            }
            const ch = clean[depth];
            if (!node.children[ch]) return false;
            const shouldDeleteChild = _remove(node.children[ch], depth + 1);
            if (shouldDeleteChild) {
                delete node.children[ch];
                return !node.isEndOfPlate && Object.keys(node.children).length === 0;
            }
            return false;
        };
        _remove(this.root, 0);
    }

    /**
     * 前綴查詢：回傳所有符合前綴的場內車牌 — 時間複雜度 O(L + K)
     * @param {string} prefix
     * @returns {Array<string>}
     */
    searchByPrefix(prefix) {
        const clean = String(prefix).toUpperCase().replace(/[^A-Z0-9]/g, '');
        let node = this.root;
        for (const ch of clean) {
            if (!node.children[ch]) {
                return [];
            }
            node = node.children[ch];
        }
        const results = [];
        const dfs = (curr) => {
            if (curr.isEndOfPlate && curr.plate) {
                results.push(curr.plate);
            }
            for (const key of Object.keys(curr.children)) {
                dfs(curr.children[key]);
            }
        };
        dfs(node);
        return results;
    }

    clear() {
        this.root = new TrieNode();
    }
}

// 掛載至全域供 app.js 呼叫
window.DS = {
    ParkingHashTable,
    SlotMinHeap,
    HistoryLinkedList,
    EntryQueue,
    OperationStack,
    PlateTrie
};
