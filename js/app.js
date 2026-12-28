/**
 * ============================================================================
 * 115-1 資料結構期末專案 — 系統主控模組 (js/app.js)
 * ============================================================================
 * 完整資料流向概覽 (供程式碼講解影片與紙筆流程圖對照)：
 *
 * 【流程 1：偵測車牌入場 + 阻擋重複入場】
 *   handleOCRScan() / simulateEntry()
 *     → normalizePlate() 清洗並驗證格式
 *     → blacklistSet.has(plate) 檢查黑名單 (若命中 → triggerBlockedAlert)
 *     → parkingHashTable.has(plate) [O(1)] 檢查是否已在場內
 *         ├─ true  → triggerBlockedAlert('DUPLICATE_ENTRY') 阻擋重複入場、鎖定柵欄、記錄至 operationStack
 *         └─ false → carSlotHeap / motoSlotHeap.extractMinSlot() [O(log N)] 分配最近空車位
 *                 → parkingHashTable.insert(plate, record) [O(1)] 存入雜湊表
 *                 → plateTrie.insert(plate) [O(L)] 建立前綴索引
 *                 → operationStack.push(ENTRY) [O(1)] 寫入操作堆疊 (支援 Undo)
 *                 → saveStateToStorage() 寫入 LocalStorage
 *                 → openGateWithAutoClose() 開啟電動柵欄 + renderAll() 更新 UI/地圖/雜湊視覺化
 *
 * 【流程 2：偵測車牌出場 + 阻擋不在場車牌出場 + 出場結算時間與金額】
 *   simulateExitLookup(plate)
 *     → parkingHashTable.get(plate) [O(1)] 查詢在場紀錄
 *         ├─ null  → triggerBlockedAlert('NOT_IN_LOT') 阻擋不在場車牌出場、鎖定柵欄、記錄至 operationStack
 *         └─ found → BillingEngine.calculateParkingFee(type, entryTime, exitTime, opts)
 *                      計算停留時數、跨 01:00 次數、分段計費明細與總金額
 *                 → renderBillingDetailCard(pendingCheckoutCalc) 顯示帳單明細
 *   confirmPaymentAndOpenGate()
 *     → parkingHashTable.delete(plate) [O(1)] 自雜湊表移除
 *     → plateTrie.delete(plate) [O(L)] 自前綴樹移除
 *     → carSlotHeap / motoSlotHeap.releaseSlot(slotId) [O(log N)] 歸還車位至最小堆積
 *     → historyLinkedList.prepend(historyRecord) [O(1)] 寫入雙向鏈結串列
 *     → operationStack.push(EXIT) [O(1)] 寫入操作堆疊
 *     → saveStateToStorage() → openGateWithAutoClose() → renderAll()
 * ============================================================================
 */

/********************************************************************
 * 1. 全域常數與六大資料結構實體
 ********************************************************************/
const STORAGE_KEY = 'smart_parking_ds_final_v2';
const MAX_CAR_SPACES = 30;
const MAX_MOTO_SPACES = 50;

// 六大核心資料結構實例 (定義於 js/dataStructures.js)
const parkingHashTable = new window.DS.ParkingHashTable(16);
const carSlotHeap = new window.DS.SlotMinHeap('A-', MAX_CAR_SPACES);
const motoSlotHeap = new window.DS.SlotMinHeap('M-', MAX_MOTO_SPACES);
const historyLinkedList = new window.DS.HistoryLinkedList();
const entryQueue = new window.DS.EntryQueue();
const operationStack = new window.DS.OperationStack(40);
const plateTrie = new window.DS.PlateTrie();

// 名單集合 (Hash Set: O(1) 查詢)
let vipSet = new Set(['VIP-8888', 'CAT-9999']);
let blacklistSet = new Set(['BAD-0000', 'ERR-9487']);

// 系統執行狀態
let currentVehicleType = 'MOTO'; // 'MOTO' | 'CAR'
let currentCamChannel = 'ENTRY'; // 'ENTRY' | 'EXIT'
let currentHistorySort = 'TIME_DESC'; // 'TIME_DESC' | 'FEE_DESC' | 'DURATION_DESC'
let currentMapFilter = 'ALL'; // 'ALL' | 'CAR' | 'MOTO'
let currentSearchPrefix = '';
let isGateOpen = false;
let isSoundEnabled = true;
let isSimTimeLocked = false;
let enableGracePeriod = true;
let gateAutoCloseTimer = null;
let gateCountdownInterval = null;
let activeWebcamStream = null;
let pendingCheckoutCalc = null;
let lastHighlightedBucket = -1;
let blockedEventCount = 0;

/********************************************************************
 * 2. 時間與字串格式化輔助函式
 ********************************************************************/
function padZero(num) {
    return String(num).padStart(2, '0');
}

function formatDateTime(dateObj) {
    const d = new Date(dateObj);
    return `${d.getFullYear()}-${padZero(d.getMonth() + 1)}-${padZero(d.getDate())} ${padZero(d.getHours())}:${padZero(d.getMinutes())}`;
}

function formatDateTimeSec(dateObj) {
    const d = new Date(dateObj);
    return `${formatDateTime(d)}:${padZero(d.getSeconds())}`;
}

function toDatetimeLocalValue(dateObj) {
    const d = new Date(dateObj);
    return `${d.getFullYear()}-${padZero(d.getMonth() + 1)}-${padZero(d.getDate())}T${padZero(d.getHours())}:${padZero(d.getMinutes())}`;
}

function getSimulatedTime() {
    const inputVal = document.getElementById('simTimeInput').value;
    return inputVal ? new Date(inputVal) : new Date();
}

function normalizePlate(raw) {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').trim();
}

/********************************************************************
 * 3. 音效合成器 (Web Audio API) & Toast 通知
 ********************************************************************/
function playSoundEffect(type) {
    if (!isSoundEnabled) return;
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const now = ctx.currentTime;

        if (type === 'SCAN') {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(880, now);
            osc.frequency.setValueAtTime(1320, now + 0.08);
            gain.gain.setValueAtTime(0.12, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.22);
        } else if (type === 'GATE_OPEN') {
            [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'triangle';
                osc.frequency.setValueAtTime(freq, now + idx * 0.07);
                gain.gain.setValueAtTime(0.12, now + idx * 0.07);
                gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.07 + 0.25);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + idx * 0.07);
                osc.stop(now + idx * 0.07 + 0.25);
            });
        } else if (type === 'BLOCKED') {
            // 雙重低頻警報聲 (強調阻擋重複入場 / 阻擋不在場出場)
            [0, 0.18].forEach((offset) => {
                const osc = ctx.createOscillator();
                const gain = ctx.createGain();
                osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(210, now + offset);
                osc.frequency.linearRampToValueAtTime(150, now + offset + 0.14);
                gain.gain.setValueAtTime(0.15, now + offset);
                gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.15);
                osc.connect(gain);
                gain.connect(ctx.destination);
                osc.start(now + offset);
                osc.stop(now + offset + 0.15);
            });
        }
    } catch (e) {
        // 忽略自動播放限制
    }
}

function toggleSound() {
    isSoundEnabled = !isSoundEnabled;
    const icon = document.getElementById('soundIcon');
    const btn = document.getElementById('soundToggleBtn');
    if (isSoundEnabled) {
        icon.className = 'fa-solid fa-volume-high text-cyan-400';
        btn.querySelector('span').textContent = '音效開啟';
        showToast('已開啟系統音效提示', 'info');
    } else {
        icon.className = 'fa-solid fa-volume-xmark text-slate-500';
        btn.querySelector('span').textContent = '音效靜音';
    }
}

function showToast(message, type = 'success') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');

    let borderColor = 'border-emerald-500/60';
    let iconHtml = '<i class="fa-solid fa-circle-check text-emerald-400 text-lg"></i>';
    if (type === 'error') {
        borderColor = 'border-rose-500/80';
        iconHtml = '<i class="fa-solid fa-ban text-rose-400 text-lg"></i>';
    } else if (type === 'warning') {
        borderColor = 'border-amber-500/60';
        iconHtml = '<i class="fa-solid fa-triangle-exclamation text-amber-400 text-lg"></i>';
    } else if (type === 'info') {
        borderColor = 'border-cyan-500/60';
        iconHtml = '<i class="fa-solid fa-circle-info text-cyan-400 text-lg"></i>';
    }

    toast.className = `pointer-events-auto bg-slate-900/95 backdrop-blur-md border-2 ${borderColor} rounded-xl p-3.5 shadow-2xl flex items-center gap-3 transform transition-all duration-300 translate-y-2 opacity-0`;
    toast.innerHTML = `${iconHtml}<div class="text-xs sm:text-sm font-medium text-slate-100 flex-1">${message}</div>`;

    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.remove('translate-y-2', 'opacity-0'));

    setTimeout(() => {
        toast.classList.add('opacity-0', 'translate-y-2');
        setTimeout(() => toast.remove(), 300);
    }, 4200);
}

/********************************************************************
 * 4. 動態柵欄 (Barrier Gate) 與異常攔截警示控制
 ********************************************************************/
function openGateWithAutoClose(ledMessage = '車牌辨識成功 請通行') {
    const arm = document.getElementById('barrierArm');
    const lightRed = document.getElementById('lightRed');
    const lightGreen = document.getElementById('lightGreen');
    const stateText = document.getElementById('gateStateText');
    const ledBoard = document.getElementById('ledBoardText');
    const axisDot = document.getElementById('pillarAxisDot');
    const timerBadge = document.getElementById('gateTimerBadge');
    const alertBanner = document.getElementById('gateAlertBanner');

    alertBanner.classList.add('hidden');
    isGateOpen = true;
    arm.classList.add('open');

    lightRed.className = 'w-5 h-5 rounded-full bg-red-950 border border-red-800 transition-all duration-300';
    lightGreen.className = 'w-5 h-5 rounded-full bg-emerald-400 shadow-[0_0_15px_#34d399] transition-all duration-300';
    axisDot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-400';

    stateText.textContent = '柵欄升起 (綠燈通行)';
    stateText.className = 'ml-1.5 text-xs font-bold text-emerald-400';
    ledBoard.className = 'truncate text-emerald-300';
    ledBoard.textContent = ledMessage;

    playSoundEffect('GATE_OPEN');

    if (gateAutoCloseTimer) clearTimeout(gateAutoCloseTimer);
    if (gateCountdownInterval) clearInterval(gateCountdownInterval);

    let secondsLeft = 4;
    timerBadge.classList.remove('hidden');
    timerBadge.textContent = `通行倒數: ${secondsLeft}s`;

    gateCountdownInterval = setInterval(() => {
        secondsLeft--;
        if (secondsLeft > 0) {
            timerBadge.textContent = `通行倒數: ${secondsLeft}s`;
        } else {
            clearInterval(gateCountdownInterval);
        }
    }, 1000);

    gateAutoCloseTimer = setTimeout(() => {
        closeGate();
    }, 4200);
}

function closeGate() {
    const arm = document.getElementById('barrierArm');
    const lightRed = document.getElementById('lightRed');
    const lightGreen = document.getElementById('lightGreen');
    const stateText = document.getElementById('gateStateText');
    const ledBoard = document.getElementById('ledBoardText');
    const axisDot = document.getElementById('pillarAxisDot');
    const timerBadge = document.getElementById('gateTimerBadge');

    isGateOpen = false;
    arm.classList.remove('open');

    lightRed.className = 'w-5 h-5 rounded-full bg-red-500 shadow-[0_0_15px_#ef4444] transition-all duration-300';
    lightGreen.className = 'w-5 h-5 rounded-full bg-emerald-950 border border-emerald-800 transition-all duration-300';
    axisDot.className = 'w-2.5 h-2.5 rounded-full bg-red-500';

    stateText.textContent = '柵欄關閉 (禁止通行)';
    stateText.className = 'ml-1.5 text-xs font-bold text-red-400';
    ledBoard.className = 'truncate text-amber-400';
    ledBoard.textContent = '歡迎光臨智慧停車場 請減速進行車牌辨識';
    timerBadge.classList.add('hidden');

    if (gateAutoCloseTimer) clearTimeout(gateAutoCloseTimer);
    if (gateCountdownInterval) clearInterval(gateCountdownInterval);
}

function manualToggleGate() {
    if (isGateOpen) {
        closeGate();
        showToast('已手動降下電動柵欄', 'info');
    } else {
        openGateWithAutoClose('手動開啟柵欄測試 請注意安全');
        showToast('已手動升起電動柵欄 (4秒後自動降下)', 'info');
    }
}

/**
 * 觸發【阻擋異常通行】視覺與音效警示 (重複入場 / 不在場出場 / 黑名單)
 */
function triggerBlockedAlert(reasonCode, plate, title, detail) {
    closeGate();
    blockedEventCount++;
    playSoundEffect('BLOCKED');

    const gateCard = document.getElementById('gateSimulatorCard');
    const ledBoard = document.getElementById('ledBoardText');
    const camStatus = document.getElementById('camStatusBadge');
    const alertBanner = document.getElementById('gateAlertBanner');
    const alertTitle = document.getElementById('gateAlertTitle');
    const alertDesc = document.getElementById('gateAlertDesc');

    // 視覺震動與紅框警示
    gateCard.classList.remove('gate-alert-shake');
    void gateCard.offsetWidth; // 強制重繪以重觸動畫
    gateCard.classList.add('gate-alert-shake');

    ledBoard.className = 'truncate text-rose-400 font-bold';
    ledBoard.textContent = `⛔ 攔截警報：${title} [${plate}]`;
    camStatus.textContent = `BLOCKED: ${reasonCode}`;
    camStatus.className = 'text-rose-400 font-bold';

    alertTitle.textContent = `⛔ ${title} (${plate})`;
    alertDesc.textContent = detail;
    alertBanner.classList.remove('hidden');

    // 寫入操作堆疊 (不可 Undo 之稽核事件)
    operationStack.push({
        action: reasonCode,
        plate,
        detail,
        timestamp: formatDateTimeSec(getSimulatedTime()),
        undoable: false
    });

    showToast(`⛔ ${title}：${detail}`, 'error');
    renderAll();
}

/********************************************************************
 * 5. Webcam 切換 & 真實 OCR 影像車牌辨識流程
 ********************************************************************/
function switchCamChannel(channel) {
    currentCamChannel = channel;
    const tabEntry = document.getElementById('camTabEntry');
    const tabExit = document.getElementById('camTabExit');
    const label = document.getElementById('camChannelLabel');

    if (channel === 'ENTRY') {
        tabEntry.className = 'px-2.5 py-1 rounded-md bg-cyan-500/20 text-cyan-300 font-medium transition';
        tabExit.className = 'px-2.5 py-1 rounded-md text-slate-400 hover:text-slate-200 transition';
        label.textContent = 'CH-01 進場車道 ANPR 辨識鏡頭';
    } else {
        tabExit.className = 'px-2.5 py-1 rounded-md bg-amber-500/20 text-amber-300 font-medium transition';
        tabEntry.className = 'px-2.5 py-1 rounded-md text-slate-400 hover:text-slate-200 transition';
        label.textContent = 'CH-02 出場車道計費辨識鏡頭';
    }
}

async function toggleRealWebcam() {
    const videoEl = document.getElementById('webcamVideo');
    const btnText = document.getElementById('realWebcamBtnText');
    const snapBtn = document.getElementById('webcamOcrBtn');

    if (activeWebcamStream) {
        activeWebcamStream.getTracks().forEach(track => track.stop());
        activeWebcamStream = null;
        videoEl.classList.add('hidden');
        snapBtn.classList.add('hidden');
        btnText.textContent = '開啟真實鏡頭';
        showToast('已切換回 AI 模擬車道監控畫面', 'info');
        return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showToast('此瀏覽器環境不支援 WebRTC 鏡頭，請使用「上傳照片辨識」或「OCR 樣本辨識」', 'warning');
        return;
    }

    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'environment' },
            audio: false
        });
        activeWebcamStream = stream;
        videoEl.srcObject = stream;
        videoEl.classList.remove('hidden');
        snapBtn.classList.remove('hidden');
        btnText.textContent = '關閉真實鏡頭';
        showToast('已開啟真實 Webcam！將車牌對準鏡頭後點「拍照 OCR 辨識」', 'success');
    } catch (err) {
        showToast('無法取得鏡頭權限，可改用「上傳車牌圖片」或「一鍵合成車牌 OCR 辨識」', 'warning');
    }
}

function setOcrProgressUI(visible, pct = 0, text = '') {
    const box = document.getElementById('ocrProgressBox');
    const bar = document.getElementById('ocrProgressBar');
    const label = document.getElementById('ocrProgressText');
    if (!visible) {
        box.classList.add('hidden');
        return;
    }
    box.classList.remove('hidden');
    bar.style.width = `${pct}%`;
    label.textContent = text;
}

function applyOcrResultToUI(res) {
    const confidenceText = document.getElementById('aiConfidenceText');
    const camStatus = document.getElementById('camStatusBadge');

    if (res.plate) {
        document.getElementById('plateInput').value = res.plate;
        document.getElementById('camPlatePreview').textContent = res.plate;
        confidenceText.textContent = `Tesseract OCR 辨識完成 | 信心度: ${res.confidence}%`;
        camStatus.textContent = `OCR DETECTED: ${res.plate}`;
        camStatus.className = 'text-emerald-400 font-bold';
        playSoundEffect('SCAN');
        showToast(`AI OCR 成功辨識車牌：[${res.plate}] (信心度 ${res.confidence}%)`, 'success');
    } else {
        confidenceText.textContent = 'OCR 未檢出有效台灣車牌格式，請調整角度重試';
        showToast('未從圖片辨識出標準車牌格式，請換較清晰正面車牌照或手動微調', 'warning');
    }
}

/**
 * 從真實 Webcam 畫面擷取並執行 Tesseract OCR
 */
async function captureWebcamForOCR() {
    const videoEl = document.getElementById('webcamVideo');
    try {
        setOcrProgressUI(true, 10, '擷取 Webcam 影格中...');
        const res = await window.OCRScanner.recognizeFromVideo(videoEl, (pct, msg) => {
            setOcrProgressUI(true, pct, msg);
        });
        applyOcrResultToUI(res);
    } catch (err) {
        showToast(err.message, 'warning');
    } finally {
        setTimeout(() => setOcrProgressUI(false), 1800);
    }
}

/**
 * 使用者上傳車牌圖片進行真實 OCR 辨識
 */
async function handleUploadPlateImage(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
        setOcrProgressUI(true, 10, `讀取圖片 ${file.name}...`);
        const res = await window.OCRScanner.recognizeFromFile(file, (pct, msg) => {
            setOcrProgressUI(true, pct, msg);
        });
        // 顯示辨識縮圖預覽
        const thumb = document.getElementById('ocrSnapshotThumb');
        thumb.src = res.previewDataUrl;
        thumb.classList.remove('hidden');
        applyOcrResultToUI(res);
    } catch (err) {
        showToast(err.message, 'warning');
    } finally {
        event.target.value = '';
        setTimeout(() => setOcrProgressUI(false), 1800);
    }
}

/**
 * 一鍵產生合成車牌影像並送入真實 Tesseract OCR 辨識管線 (錄影 Demo 神器)
 */
async function runRealOcrDemoScan() {
    const currentInput = normalizePlate(document.getElementById('plateInput').value) || 'KPA-7788';
    try {
        setOcrProgressUI(true, 12, `生成車牌影像 [${currentInput}] 並啟動 Tesseract OCR...`);
        const res = await window.OCRScanner.recognizeSyntheticPlate(currentInput, (pct, msg) => {
            setOcrProgressUI(true, pct, msg);
        });
        const thumb = document.getElementById('ocrSnapshotThumb');
        thumb.src = res.previewDataUrl;
        thumb.classList.remove('hidden');
        applyOcrResultToUI(res);
    } catch (err) {
        showToast(err.message, 'warning');
    } finally {
        setTimeout(() => setOcrProgressUI(false), 1800);
    }
}

/********************************************************************
 * 6. 車種選擇、車牌產生與時間模擬器
 ********************************************************************/
function selectVehicleType(type) {
    currentVehicleType = type;
    const btnMoto = document.getElementById('btnTypeMoto');
    const btnCar = document.getElementById('btnTypeCar');
    const previewIcon = document.getElementById('previewVehicleIcon');
    const previewLabel = document.getElementById('previewVehicleTypeLabel');

    if (type === 'MOTO') {
        btnMoto.className = 'p-3 rounded-xl border-2 border-amber-500 bg-amber-500/15 text-amber-300 flex items-center justify-center gap-2.5 font-bold transition';
        btnCar.className = 'p-3 rounded-xl border-2 border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 flex items-center justify-center gap-2.5 font-bold transition';
        previewIcon.className = 'fa-solid fa-motorcycle text-amber-400';
        previewLabel.textContent = '機車 (Motorcycle) 進入感應區';
    } else {
        btnCar.className = 'p-3 rounded-xl border-2 border-sky-500 bg-sky-500/15 text-sky-300 flex items-center justify-center gap-2.5 font-bold transition';
        btnMoto.className = 'p-3 rounded-xl border-2 border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200 flex items-center justify-center gap-2.5 font-bold transition';
        previewIcon.className = 'fa-solid fa-car-side text-sky-400';
        previewLabel.textContent = '汽車 (Car) 進入感應區';
    }
}

function handlePlateInputChange(val) {
    const clean = normalizePlate(val);
    document.getElementById('plateInput').value = clean;
    document.getElementById('camPlatePreview').textContent = clean || '---';
}

function generateRandomPlate() {
    const motoPrefixes = ['MBM', 'MCN', 'NAA', 'NBB', 'KJA', 'LAA', 'EAK'];
    const carPrefixes = ['ABC', 'BHG', 'CAT', 'EAL', 'KPA', 'RAA', 'TDC', 'VVV'];
    const pool = currentVehicleType === 'MOTO' ? motoPrefixes : carPrefixes;
    const prefix = pool[Math.floor(Math.random() * pool.length)];
    const digits = Math.floor(1000 + Math.random() * 9000);
    const newPlate = `${prefix}-${digits}`;

    document.getElementById('plateInput').value = newPlate;
    document.getElementById('camPlatePreview').textContent = newPlate;

    const card = document.getElementById('simulatedVehicleCard');
    card.classList.add('scale-105');
    setTimeout(() => card.classList.remove('scale-105'), 200);
    playSoundEffect('SCAN');
}

function onSimTimeManualChange() {
    isSimTimeLocked = true;
    renderActiveVehiclesTable();
    if (pendingCheckoutCalc) {
        simulateExitLookup(pendingCheckoutCalc.plate, true);
    }
}

function resetSimTimeToNow() {
    isSimTimeLocked = false;
    const now = new Date();
    document.getElementById('simTimeInput').value = toDatetimeLocalValue(now);
    renderActiveVehiclesTable();
    showToast('模擬器時間已同步回系統當下時間', 'info');
}

function addSimMinutes(mins) {
    isSimTimeLocked = true;
    const cur = getSimulatedTime();
    cur.setMinutes(cur.getMinutes() + mins);
    document.getElementById('simTimeInput').value = toDatetimeLocalValue(cur);
    renderActiveVehiclesTable();

    if (pendingCheckoutCalc) {
        simulateExitLookup(pendingCheckoutCalc.plate, true);
    }
    showToast(`模擬時間已快轉 +${mins} 分鐘`, 'info');
}

function jumpToNext1AM(after1AM = true) {
    isSimTimeLocked = true;
    const cur = getSimulatedTime();
    const next1AM = window.BillingEngine.getNext1AMBoundary(cur);
    if (after1AM) {
        next1AM.setMinutes(15);
        showToast('已快轉至隔日凌晨 01:15 (已跨越 01:00 計費切點！)', 'warning');
    } else {
        next1AM.setHours(0, 50, 0, 0);
        showToast('已快轉至凌晨 00:50 (尚未跨越 01:00 切點)', 'info');
    }
    document.getElementById('simTimeInput').value = toDatetimeLocalValue(next1AM);
    renderActiveVehiclesTable();

    if (pendingCheckoutCalc) {
        simulateExitLookup(pendingCheckoutCalc.plate, true);
    }
}

function toggleGracePeriodSetting() {
    enableGracePeriod = document.getElementById('gracePeriodToggle').checked;
    renderActiveVehiclesTable();
    if (pendingCheckoutCalc) {
        simulateExitLookup(pendingCheckoutCalc.plate, true);
    }
    showToast(enableGracePeriod ? '已開啟 15 分鐘免費緩衝期' : '已關閉 15 分鐘免費緩衝期', 'info');
}

/********************************************************************
 * 7. 核心業務流程 (一)：偵測車牌入場 & 阻擋重複入場 & 黑名單攔截
 ********************************************************************/
function simulateEntry(overridePlate = null, overrideType = null) {
    const plate = normalizePlate(overridePlate || document.getElementById('plateInput').value);
    const vehicleType = overrideType || currentVehicleType;

    if (!plate || plate.length < 4) {
        playSoundEffect('BLOCKED');
        showToast('請輸入有效的車牌號碼 (至少 4 碼)！', 'warning');
        return false;
    }

    switchCamChannel('ENTRY');
    document.getElementById('plateInput').value = plate;
    document.getElementById('camPlatePreview').textContent = plate;

    // 步驟 1：黑名單檢查 (O(1) Set 查詢)
    if (blacklistSet.has(plate)) {
        triggerBlockedAlert(
            'BLACKLIST_BLOCKED',
            plate,
            '黑名單車輛禁止入場',
            `車牌 ${plate} 列於系統異常黑名單內，柵門維持關閉並拒絕入場！`
        );
        return false;
    }

    // 步驟 2：【評分核心】透過自製 HashTable O(1) 檢查重複入場
    const bucketIdx = parkingHashTable.hash(plate);
    lastHighlightedBucket = bucketIdx;

    if (parkingHashTable.has(plate)) {
        const existing = parkingHashTable.get(plate);
        triggerBlockedAlert(
            'DUPLICATE_ENTRY',
            plate,
            '阻擋重複入場！',
            `HashTable Bucket #${bucketIdx} 已存在 [${plate}] (車位 ${existing.slotId}，進場於 ${formatDateTime(existing.entryTime)})，系統自動鎖定柵門！`
        );
        return false;
    }

    // 步驟 3：從 MinHeap (O(log N)) 自動取出離入口最近的空車位
    const heap = vehicleType === 'CAR' ? carSlotHeap : motoSlotHeap;
    const assignedSlot = heap.extractMinSlot();
    if (!assignedSlot) {
        triggerBlockedAlert(
            'LOT_FULL',
            plate,
            `${vehicleType === 'CAR' ? '汽車' : '機車'}車位已滿`,
            `目前無可用車位，請先點選「加入排隊佇列 (Queue)」等候空位。`
        );
        return false;
    }

    // 步驟 4：寫入 HashTable (O(1)) 與 PlateTrie (O(L))
    const entryTime = getSimulatedTime();
    const isVip = vipSet.has(plate);
    const vehicleRecord = {
        plate,
        type: vehicleType,
        entryTime: entryTime.toISOString(),
        slotId: assignedSlot,
        isVip
    };

    const insertRes = parkingHashTable.insert(plate, vehicleRecord);
    plateTrie.insert(plate);

    // 步驟 5：壓入 OperationStack (支援一鍵 Undo 復原)
    operationStack.push({
        action: 'ENTRY',
        plate,
        detail: `入場分配車位 ${assignedSlot} → 存入 HashTable Bucket #${insertRes.bucketIndex}${insertRes.collided ? ' (鏈結處理碰撞)' : ''}${isVip ? ' [VIP]' : ''}`,
        timestamp: formatDateTimeSec(entryTime),
        undoable: true,
        undoPayload: { vehicleRecord }
    });

    const camStatus = document.getElementById('camStatusBadge');
    camStatus.textContent = `ENTRY OK: ${plate} → ${assignedSlot}`;
    camStatus.className = 'text-emerald-400 font-bold';

    const typeName = vehicleType === 'MOTO' ? '機車' : '汽車';
    openGateWithAutoClose(`歡迎 ${plate} (${typeName}${isVip ? ' VIP' : ''}) 請停至 ${assignedSlot}`);
    showToast(
        `${typeName} [${plate}] 入場成功！MinHeap 分配車位 ${assignedSlot}，存入 HashTable Bucket #${insertRes.bucketIndex}。`,
        'success'
    );

    saveStateToStorage();
    renderAll();
    return true;
}

/********************************************************************
 * 8. 核心業務流程 (二)：入口排隊佇列 (EntryQueue - FIFO)
 ********************************************************************/
function enqueueCurrentVehicle() {
    const plate = normalizePlate(document.getElementById('plateInput').value);
    if (!plate || plate.length < 4) {
        showToast('請先輸入有效車牌再加入排隊車道！', 'warning');
        return;
    }
    const alreadyQueued = entryQueue.toArray().some(item => item.plate === plate);
    if (alreadyQueued) {
        showToast(`車牌 [${plate}] 已在入口排隊佇列中！`, 'warning');
        return;
    }

    entryQueue.enqueue({
        plate,
        type: currentVehicleType,
        queuedAt: formatDateTimeSec(getSimulatedTime())
    });

    operationStack.push({
        action: 'QUEUE_IN',
        plate,
        detail: `加入入口排隊佇列 Queue (目前排隊人數: ${entryQueue.size})`,
        timestamp: formatDateTimeSec(getSimulatedTime()),
        undoable: false
    });

    playSoundEffect('SCAN');
    showToast(`車牌 [${plate}] 已加入入口 FIFO 排隊佇列 (第 ${entryQueue.size} 順位)`, 'info');
    generateRandomPlate(); // 自動換下一個隨機車牌方便連點展示排隊
    renderAll();
}

function processNextQueuedVehicle() {
    if (entryQueue.isEmpty()) {
        showToast('目前入口排隊佇列為空！', 'info');
        return;
    }
    const nextItem = entryQueue.dequeue();
    selectVehicleType(nextItem.type);
    const ok = simulateEntry(nextItem.plate, nextItem.type);
    if (!ok) {
        renderAll();
    }
}

/********************************************************************
 * 9. 核心業務流程 (三)：偵測車牌出場、阻擋不在場出場 & 時間金額結算
 ********************************************************************/
function quickTriggerExitFromTable(plate) {
    const vehicle = parkingHashTable.get(plate);
    if (!vehicle) return;

    document.getElementById('plateInput').value = vehicle.plate;
    document.getElementById('camPlatePreview').textContent = vehicle.plate;
    selectVehicleType(vehicle.type);

    const simExit = getSimulatedTime();
    const vEntry = new Date(vehicle.entryTime);
    if (simExit <= vEntry) {
        const adjusted = new Date(vEntry.getTime() + 65 * 60 * 1000);
        isSimTimeLocked = true;
        document.getElementById('simTimeInput').value = toDatetimeLocalValue(adjusted);
    }

    simulateExitLookup(vehicle.plate, false);
}

function simulateExitLookup(overridePlate = null, silentToast = false) {
    const plate = normalizePlate(overridePlate || document.getElementById('plateInput').value);
    if (!plate) {
        playSoundEffect('BLOCKED');
        showToast('請輸入欲出場的車牌號碼！', 'warning');
        return false;
    }

    switchCamChannel('EXIT');
    document.getElementById('plateInput').value = plate;
    document.getElementById('camPlatePreview').textContent = plate;

    // 【評分核心】透過自製 HashTable O(1) 查詢是否在場內
    const bucketIdx = parkingHashTable.hash(plate);
    lastHighlightedBucket = bucketIdx;
    const vehicle = parkingHashTable.get(plate);

    if (!vehicle) {
        triggerBlockedAlert(
            'NOT_IN_LOT',
            plate,
            '阻擋不在場車牌出場！',
            `搜尋 HashTable Bucket #${bucketIdx} 查無 [${plate}] 的入場紀錄，系統自動鎖定出場柵門防止異常放行！`
        );
        return false;
    }

    selectVehicleType(vehicle.type);
    const camStatus = document.getElementById('camStatusBadge');
    camStatus.textContent = `BILLING: ${vehicle.plate} (${vehicle.slotId})`;
    camStatus.className = 'text-amber-400 font-bold';

    let exitTime = getSimulatedTime();
    const entryTime = new Date(vehicle.entryTime);
    if (exitTime <= entryTime) {
        exitTime = new Date(entryTime.getTime() + 45 * 60 * 1000);
        isSimTimeLocked = true;
        document.getElementById('simTimeInput').value = toDatetimeLocalValue(exitTime);
    }

    // 呼叫計費引擎計算總時間、跨 01:00 次數與金額
    const calc = window.BillingEngine.calculateParkingFee(
        vehicle.type,
        entryTime,
        exitTime,
        { isVip: vehicle.isVip || vipSet.has(vehicle.plate), enableGracePeriod }
    );

    pendingCheckoutCalc = {
        plate: vehicle.plate,
        slotId: vehicle.slotId,
        ...calc
    };

    renderBillingDetailCard(pendingCheckoutCalc);
    renderDataStructureInspector();

    if (!silentToast) {
        playSoundEffect('SCAN');
        showToast(
            `HashTable O(1) 查獲 [${vehicle.plate}] (車位 ${vehicle.slotId})，應繳金額 NT$ ${calc.totalFee}！`,
            'info'
        );
    }
    return true;
}

function renderBillingDetailCard(calc) {
    document.getElementById('billingEmptyHint').classList.add('hidden');
    document.getElementById('billingDetailsContent').classList.remove('hidden');

    const statusTag = document.getElementById('billStatusTag');
    statusTag.textContent = calc.totalFee === 0 ? '免繳費快速放行' : '待繳費放行';
    statusTag.className = calc.totalFee === 0
        ? 'px-2.5 py-0.5 text-xs font-mono font-bold rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
        : 'px-2.5 py-0.5 text-xs font-mono font-bold rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40';

    document.getElementById('billPlateAndType').textContent =
        `${calc.plate} (${calc.vehicleType === 'MOTO' ? '機車' : '汽車'} / ${calc.slotId})${calc.isVip ? ' ★VIP' : ''}`;
    document.getElementById('billCrossCount').textContent =
        calc.cross1AMCount > 0 ? `跨過 ${calc.cross1AMCount} 次 01:00` : '0 次 (同計費日)';

    document.getElementById('billEntryTime').textContent = formatDateTime(calc.entryTime);
    document.getElementById('billExitTime').textContent = formatDateTime(calc.exitTime);
    document.getElementById('billTotalDuration').textContent = calc.durationText;
    document.getElementById('billFinalFee').textContent = calc.totalFee;

    const segContainer = document.getElementById('billSegmentsList');
    segContainer.innerHTML = calc.segments.map(seg => `
        <div class="p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between gap-2">
            <div>
                <div class="font-mono text-[11px] text-slate-400">
                    第 ${seg.index} 週期：${formatDateTime(seg.start)} → ${formatDateTime(seg.end)}
                    ${seg.endedAt1AM ? '<span class="ml-1 px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 text-[10px]">01:00切點</span>' : ''}
                </div>
                <div class="text-xs text-slate-200 mt-0.5">${seg.formulaNote}</div>
            </div>
            <div class="font-mono font-bold text-amber-400 text-sm shrink-0">$${seg.fee}</div>
        </div>
    `).join('');
}

function confirmPaymentAndOpenGate() {
    if (!pendingCheckoutCalc) return;

    const { plate, slotId, vehicleType, entryTime, exitTime, totalMinutes, durationText, cross1AMCount, totalFee, isVip } = pendingCheckoutCalc;

    // 步驟 1：從 HashTable (O(1)) 與 PlateTrie (O(L)) 移除
    const removedVehicle = parkingHashTable.delete(plate);
    plateTrie.delete(plate);

    // 步驟 2：將車位歸還給 MinHeap (O(log N))
    const heap = vehicleType === 'CAR' ? carSlotHeap : motoSlotHeap;
    heap.releaseSlot(slotId);

    // 步驟 3：將結帳收據寫入 DoublyLinkedList (O(1) prepend)
    const historyRecord = {
        id: `${plate}_${exitTime.getTime()}`,
        plate,
        type: vehicleType,
        slotId,
        isVip,
        entryTime: entryTime.toISOString(),
        exitTime: exitTime.toISOString(),
        totalMinutes,
        durationText,
        cross1AMCount,
        fee: totalFee
    };
    historyLinkedList.prepend(historyRecord);

    // 步驟 4：壓入 OperationStack (支援 Undo 復原出場)
    operationStack.push({
        action: 'EXIT',
        plate,
        detail: `出場結算 NT$ ${totalFee} (${durationText})，歸還車位 ${slotId} 至 MinHeap`,
        timestamp: formatDateTimeSec(exitTime),
        undoable: true,
        undoPayload: {
            vehicleRecord: removedVehicle || { plate, type: vehicleType, entryTime: entryTime.toISOString(), slotId, isVip },
            historyId: historyRecord.id
        }
    });

    openGateWithAutoClose(`${plate} 繳費完成 ($${totalFee}) 釋放車位 ${slotId} 祝您順風`);
    showToast(`車輛 [${plate}] 結算 NT$ ${totalFee} 完成！車位 ${slotId} 已歸還 MinHeap，柵欄升起放行！`, 'success');

    pendingCheckoutCalc = null;
    document.getElementById('billingDetailsContent').classList.add('hidden');
    document.getElementById('billingEmptyHint').classList.remove('hidden');
    document.getElementById('billStatusTag').textContent = '已完成出場放行';
    document.getElementById('billStatusTag').className = 'px-2.5 py-0.5 text-xs font-mono font-bold rounded-full bg-emerald-500/20 text-emerald-300';

    saveStateToStorage();
    renderAll();
}

/********************************************************************
 * 10. 堆疊復原功能 (OperationStack.pop() → Undo)
 ********************************************************************/
function undoLastOperation() {
    // 尋找最近一筆可復原的 ENTRY 或 EXIT 操作
    const poppedList = [];
    let targetOp = null;

    while (operationStack.size() > 0) {
        const op = operationStack.pop();
        if (op.undoable) {
            targetOp = op;
            break;
        }
        poppedList.push(op);
    }

    if (!targetOp) {
        // 把非復原稽核事件放回堆疊
        while (poppedList.length > 0) operationStack.push(poppedList.pop());
        showToast('堆疊中沒有可復原的進出場操作！', 'warning');
        return;
    }

    if (targetOp.action === 'ENTRY') {
        const rec = targetOp.undoPayload.vehicleRecord;
        parkingHashTable.delete(rec.plate);
        plateTrie.delete(rec.plate);
        (rec.type === 'CAR' ? carSlotHeap : motoSlotHeap).releaseSlot(rec.slotId);
        showToast(`Stack Undo 成功：已撤銷 [${rec.plate}] 的進場登記並歸還車位 ${rec.slotId}`, 'info');
    } else if (targetOp.action === 'EXIT') {
        const rec = targetOp.undoPayload.vehicleRecord;
        const heap = rec.type === 'CAR' ? carSlotHeap : motoSlotHeap;
        heap.occupySpecificSlot(rec.slotId);
        parkingHashTable.insert(rec.plate, rec);
        plateTrie.insert(rec.plate);
        historyLinkedList.removeByPredicate(item => item.id === targetOp.undoPayload.historyId);
        showToast(`Stack Undo 成功：已復原 [${rec.plate}] 回到場內車位 ${rec.slotId} 並撤銷該筆收費`, 'info');
    }

    saveStateToStorage();
    renderAll();
}

/********************************************************************
 * 11. Trie 前綴即時搜尋、歷史合併排序 & VIP/黑名單管理
 ********************************************************************/
function handleTrieSearchInput(val) {
    currentSearchPrefix = normalizePlate(val);
    renderActiveVehiclesTable();
}

function changeHistorySort(sortMode) {
    currentHistorySort = sortMode;
    renderHistoryTable();
}

function setMapFilter(filter) {
    currentMapFilter = filter;
    ['ALL', 'CAR', 'MOTO'].forEach(f => {
        const btn = document.getElementById(`mapTab_${f}`);
        if (!btn) return;
        btn.className = f === filter
            ? 'px-2.5 py-1 rounded-md bg-cyan-500/20 text-cyan-300 font-semibold text-xs transition'
            : 'px-2.5 py-1 rounded-md text-slate-400 hover:text-slate-200 text-xs transition';
    });
    renderParkingLotMap();
}

function addPlateToSpecialList(listType) {
    const input = document.getElementById('specialPlateInput');
    const plate = normalizePlate(input.value);
    if (!plate || plate.length < 4) {
        showToast('請輸入有效車牌號碼！', 'warning');
        return;
    }
    if (listType === 'VIP') {
        blacklistSet.delete(plate);
        vipSet.add(plate);
        showToast(`已將 [${plate}] 加入 VIP 月租免繳名單`, 'success');
    } else {
        vipSet.delete(plate);
        blacklistSet.add(plate);
        showToast(`已將 [${plate}] 加入異常黑名單 (入場時將自動攔截)`, 'warning');
    }
    input.value = '';
    saveStateToStorage();
    renderAll();
}

function removeFromSpecialList(listType, plate) {
    if (listType === 'VIP') vipSet.delete(plate);
    else blacklistSet.delete(plate);
    saveStateToStorage();
    renderAll();
    showToast(`已將 [${plate}] 從名單移除`, 'info');
}

/********************************************************************
 * 12. 畫面渲染總管 (統計卡、2D車位圖、資料結構檢視器、雙表格)
 ********************************************************************/
function renderAll() {
    const allActive = parkingHashTable.toArray();
    const carCount = allActive.filter(v => v.type === 'CAR').length;
    const motoCount = allActive.filter(v => v.type === 'MOTO').length;
    const totalSpaces = MAX_CAR_SPACES + MAX_MOTO_SPACES;
    const available = Math.max(0, totalSpaces - carCount - motoCount);
    const totalRevenue = historyLinkedList.getTotalRevenue();

    document.getElementById('statCarCount').textContent = carCount;
    document.getElementById('statMotoCount').textContent = motoCount;
    document.getElementById('statAvailableSpaces').textContent = available;
    document.getElementById('statTotalRevenue').textContent = totalRevenue.toLocaleString();
    document.getElementById('statCompletedCount').textContent = historyLinkedList.length;
    document.getElementById('statBlockedCount').textContent = blockedEventCount;

    const occPercent = Math.min(100, Math.round(((carCount + motoCount) / totalSpaces) * 100));
    document.getElementById('occupancyProgressBar').style.width = `${Math.max(4, occPercent)}%`;

    renderActiveVehiclesTable();
    renderHistoryTable();
    renderParkingLotMap();
    renderDataStructureInspector();
    renderSpecialLists();
}

function renderActiveVehiclesTable() {
    const tbody = document.getElementById('activeVehiclesTableBody');
    const allActive = parkingHashTable.toArray();
    document.getElementById('activeListBadge').textContent = `${allActive.length} 輛`;

    // 若搜尋框有字，透過 PlateTrie (O(L)) 進行前綴搜尋
    let displayList = allActive;
    const trieHint = document.getElementById('trieSearchHint');
    if (currentSearchPrefix) {
        const matchedPlates = new Set(plateTrie.searchByPrefix(currentSearchPrefix));
        displayList = allActive.filter(v => matchedPlates.has(v.plate));
        trieHint.textContent = `Trie O(L) 命中 ${displayList.length} 輛`;
        trieHint.classList.remove('hidden');
    } else {
        trieHint.classList.add('hidden');
    }

    if (displayList.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="6" class="py-8 text-center text-slate-500 text-xs">
                    ${currentSearchPrefix ? `Trie 前綴搜尋查無符合 "${currentSearchPrefix}" 的場內車牌。` : '目前場內無停放車輛，請由上方控制台點擊「模擬進場辨識」新增車輛。'}
                </td>
            </tr>
        `;
        return;
    }

    const simNow = getSimulatedTime();
    tbody.innerHTML = displayList.map(v => {
        const calc = window.BillingEngine.calculateParkingFee(v.type, v.entryTime, simNow, {
            isVip: v.isVip || vipSet.has(v.plate),
            enableGracePeriod
        });
        const typeBadge = v.type === 'MOTO'
            ? '<span class="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-xs"><i class="fa-solid fa-motorcycle mr-1"></i>機車</span>'
            : '<span class="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 text-xs"><i class="fa-solid fa-car-side mr-1"></i>汽車</span>';

        return `
            <tr class="hover:bg-slate-800/40 transition">
                <td class="py-2.5 px-2 font-bold text-white">
                    ${v.plate}
                    ${v.isVip ? '<span class="ml-1 px-1.5 py-0.2 rounded bg-purple-500/20 text-purple-300 text-[10px]">VIP</span>' : ''}
                </td>
                <td class="py-2.5 px-2">
                    <span class="px-2 py-0.5 rounded bg-slate-800 text-cyan-300 text-xs font-bold border border-slate-700">${v.slotId}</span>
                </td>
                <td class="py-2.5 px-2">${typeBadge}</td>
                <td class="py-2.5 px-2 text-xs text-slate-300">${formatDateTime(v.entryTime)}</td>
                <td class="py-2.5 px-2">
                    <div class="text-xs text-slate-200">${calc.durationText}</div>
                    <div class="text-[11px] text-amber-400 font-bold">
                        預估 $${calc.totalFee}
                        ${calc.cross1AMCount > 0 ? `<span class="text-rose-400">(跨01:00×${calc.cross1AMCount})</span>` : ''}
                    </div>
                </td>
                <td class="py-2.5 px-2 text-right">
                    <button onclick="quickTriggerExitFromTable('${v.plate}')" class="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500 text-amber-300 hover:text-slate-950 font-sans font-bold text-xs border border-amber-500/40 transition">
                        模擬出場
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

function renderHistoryTable() {
    const tbody = document.getElementById('historyVehiclesTableBody');
    document.getElementById('historyListBadge').textContent = `${historyLinkedList.length} 筆`;

    if (historyLinkedList.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="4" class="py-8 text-center text-slate-500 text-xs">
                    尚無已出場收費紀錄。
                </td>
            </tr>
        `;
        return;
    }

    // 透過 DoublyLinkedList 內建的 MergeSort (O(N log N)) 取得排序結果
    const sorted = historyLinkedList.getSortedArray(currentHistorySort);

    tbody.innerHTML = sorted.map(r => {
        const typeTag = r.type === 'MOTO'
            ? '<span class="text-amber-400 text-xs">機車</span>'
            : '<span class="text-sky-400 text-xs">汽車</span>';

        return `
            <tr class="hover:bg-slate-800/40 transition">
                <td class="py-2.5 px-2">
                    <div class="font-bold text-white">${r.plate} <span class="text-[10px] text-slate-400 font-normal">(${r.slotId || '-'})</span></div>
                    <div>${typeTag} ${r.isVip ? '<span class="text-purple-400 text-[10px]">★VIP</span>' : ''}</div>
                </td>
                <td class="py-2.5 px-2 text-[11px] text-slate-300">
                    <div>進: ${formatDateTime(r.entryTime)}</div>
                    <div class="text-cyan-300">出: ${formatDateTime(r.exitTime)}</div>
                </td>
                <td class="py-2.5 px-2 text-xs">
                    <div class="text-slate-200">${r.durationText}</div>
                    <div class="text-[10px] ${r.cross1AMCount > 0 ? 'text-rose-400' : 'text-slate-500'}">
                        跨01:00切點: ${r.cross1AMCount} 次
                    </div>
                </td>
                <td class="py-2.5 px-2 text-right font-extrabold text-emerald-400 text-sm">
                    NT$ ${r.fee}
                </td>
            </tr>
        `;
    }).join('');
}

/**
 * 渲染 2D 互動式停車場平面車位地圖 (與 MinHeap 同步)
 */
function renderParkingLotMap() {
    const container = document.getElementById('parkingLotMapGrid');
    if (!container) return;

    const occupiedMap = new Map();
    parkingHashTable.toArray().forEach(v => occupiedMap.set(v.slotId, v));

    const slotsHtml = [];
    const buildSection = (prefix, maxCount, label, colorClass) => {
        const cards = [];
        for (let i = 1; i <= maxCount; i++) {
            const id = `${prefix}${padZero(i)}`;
            const vehicle = occupiedMap.get(id);
            if (vehicle) {
                cards.push(`
                    <button onclick="quickTriggerExitFromTable('${vehicle.plate}')" title="點擊對 ${vehicle.plate} 進行模擬出場" class="parking-slot-cell p-1.5 rounded-lg border ${prefix === 'A-' ? 'bg-sky-500/20 border-sky-400/60 text-sky-200' : 'bg-amber-500/20 border-amber-400/60 text-amber-200'} text-center">
                        <div class="text-[10px] font-mono font-bold opacity-80">${id}</div>
                        <div class="text-[10px] font-mono font-extrabold truncate">${vehicle.plate}</div>
                    </button>
                `);
            } else {
                cards.push(`
                    <div class="parking-slot-cell p-1.5 rounded-lg border border-slate-800 bg-slate-950/60 text-slate-500 text-center">
                        <div class="text-[10px] font-mono">${id}</div>
                        <div class="text-[9px] text-emerald-500/70">空位</div>
                    </div>
                `);
            }
        }
        return `
            <div class="space-y-2">
                <div class="flex items-center justify-between text-xs">
                    <span class="font-bold ${colorClass}">${label}</span>
                    <span class="font-mono text-[11px] text-slate-400">MinHeap 下一個分配車位：<strong class="text-emerald-400">${prefix === 'A-' ? (carSlotHeap.peekMinSlot() || '已滿') : (motoSlotHeap.peekMinSlot() || '已滿')}</strong></span>
                </div>
                <div class="grid grid-cols-5 sm:grid-cols-10 gap-1.5">${cards.join('')}</div>
            </div>
        `;
    };

    if (currentMapFilter === 'ALL' || currentMapFilter === 'CAR') {
        slotsHtml.push(buildSection('A-', MAX_CAR_SPACES, '汽車專區 (A-01 ~ A-30)', 'text-sky-400'));
    }
    if (currentMapFilter === 'ALL' || currentMapFilter === 'MOTO') {
        slotsHtml.push(buildSection('M-', MAX_MOTO_SPACES, '機車專區 (M-01 ~ M-50)', 'text-amber-400'));
    }

    container.innerHTML = slotsHtml.join('');
}

/**
 * 渲染【六大資料結構即時視覺化檢視器 (DS Inspector)】
 */
function renderDataStructureInspector() {
    // 1. HashTable 雜湊桶即時鏈結視覺化
    const bucketsEl = document.getElementById('dsHashTableBuckets');
    const snapshot = parkingHashTable.getBucketsSnapshot();
    document.getElementById('dsHashStats').textContent =
        `Size: ${parkingHashTable.size} | Capacity: ${parkingHashTable.capacity} | Load Factor: ${parkingHashTable.getLoadFactor()} | 碰撞鏈結數: ${parkingHashTable.collisionCount}`;

    bucketsEl.innerHTML = snapshot.map(b => {
        const isHighlighted = b.bucketIndex === lastHighlightedBucket;
        const chainHtml = b.chain.length === 0
            ? '<span class="text-slate-600 text-[10px] font-mono">null</span>'
            : b.chain.map(node => `
                <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 text-[10px] font-mono font-bold">
                    ${node.plate}<span class="text-slate-400">(${node.slotId})</span>
                </span>
            `).join('<span class="text-slate-500 text-[10px] mx-0.5">→</span>');

        return `
            <div class="p-2 rounded-lg border ${b.chain.length > 0 ? 'border-slate-700 bg-slate-950' : 'border-slate-800/60 bg-slate-950/40'} ${isHighlighted ? 'bucket-highlight' : ''} flex items-center gap-2 overflow-x-auto">
                <span class="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 shrink-0">#${padZero(b.bucketIndex)}</span>
                <div class="flex items-center flex-wrap gap-1">${chainHtml}</div>
            </div>
        `;
    }).join('');

    // 2. EntryQueue 入口排隊佇列
    const queueEl = document.getElementById('dsQueueList');
    const qArr = entryQueue.toArray();
    document.getElementById('dsQueueCount').textContent = `${qArr.length} 輛等候中`;
    if (qArr.length === 0) {
        queueEl.innerHTML = '<div class="text-xs text-slate-500 py-2">目前排隊車道空暢 (Front → null)</div>';
    } else {
        queueEl.innerHTML = qArr.map((item, idx) => `
            <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-500/40 text-indigo-200 text-xs font-mono">
                <span class="text-[10px] text-indigo-400">${idx === 0 ? 'FRONT' : `#${idx + 1}`}</span>
                <strong>${item.plate}</strong>
                <span class="text-[10px] opacity-75">(${item.type === 'CAR' ? '汽' : '機'})</span>
            </span>
        `).join('<i class="fa-solid fa-arrow-right text-slate-600 text-xs mx-1"></i>');
    }

    // 3. OperationStack 操作堆疊 (LIFO)
    const stackEl = document.getElementById('dsStackList');
    const stackItems = operationStack.toReversedArray().slice(0, 8);
    document.getElementById('dsStackCount').textContent = `${operationStack.size()} 筆`;
    if (stackItems.length === 0) {
        stackEl.innerHTML = '<div class="text-xs text-slate-500 py-2">尚無操作紀錄</div>';
    } else {
        stackEl.innerHTML = stackItems.map((op, idx) => {
            let badgeColor = 'bg-emerald-500/20 text-emerald-300';
            if (op.action === 'EXIT') badgeColor = 'bg-amber-500/20 text-amber-300';
            else if (op.action.includes('BLOCK') || op.action === 'DUPLICATE_ENTRY' || op.action === 'NOT_IN_LOT' || op.action === 'LOT_FULL') {
                badgeColor = 'bg-rose-500/20 text-rose-300';
            } else if (op.action === 'QUEUE_IN') {
                badgeColor = 'bg-indigo-500/20 text-indigo-300';
            }
            return `
                <div class="p-2 rounded-lg bg-slate-950 border border-slate-800 flex items-start justify-between gap-2 text-xs">
                    <div class="space-y-0.5">
                        <div class="flex items-center gap-1.5">
                            ${idx === 0 ? '<span class="px-1 rounded bg-cyan-500 text-slate-950 text-[9px] font-black">TOP</span>' : ''}
                            <span class="px-1.5 py-0.5 rounded ${badgeColor} font-mono text-[10px] font-bold">${op.action}</span>
                            <span class="font-mono font-bold text-white">${op.plate}</span>
                        </div>
                        <div class="text-[11px] text-slate-400">${op.detail}</div>
                    </div>
                    <span class="text-[10px] font-mono text-slate-500 shrink-0">${op.timestamp.slice(11)}</span>
                </div>
            `;
        }).join('');
    }
}

function renderSpecialLists() {
    const vipEl = document.getElementById('vipListContainer');
    const blackEl = document.getElementById('blacklistContainer');

    vipEl.innerHTML = vipSet.size === 0
        ? '<span class="text-xs text-slate-500">無</span>'
        : [...vipSet].map(p => `
            <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/40 text-purple-300 text-xs font-mono">
                ${p}
                <button onclick="removeFromSpecialList('VIP','${p}')" class="hover:text-white">×</button>
            </span>
        `).join('');

    blackEl.innerHTML = blacklistSet.size === 0
        ? '<span class="text-xs text-slate-500">無</span>'
        : [...blacklistSet].map(p => `
            <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs font-mono">
                ${p}
                <button onclick="removeFromSpecialList('BLACKLIST','${p}')" class="hover:text-white">×</button>
            </span>
        `).join('');
}

/********************************************************************
 * 13. LocalStorage 持久化儲存、匯出報表與展示資料初始化
 ********************************************************************/
function saveStateToStorage() {
    try {
        const payload = {
            activeVehicles: parkingHashTable.toArray(),
            historyRecords: historyLinkedList.toArray(),
            vipList: [...vipSet],
            blacklist: [...blacklistSet],
            blockedEventCount
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
        // 忽略無痕模式配額錯誤
    }
}

function loadStateFromStorage() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return false;
        const data = JSON.parse(raw);

        parkingHashTable.clear();
        plateTrie.clear();
        carSlotHeap.reset();
        motoSlotHeap.reset();
        historyLinkedList.clear();

        if (Array.isArray(data.vipList)) vipSet = new Set(data.vipList);
        if (Array.isArray(data.blacklist)) blacklistSet = new Set(data.blacklist);
        blockedEventCount = Number(data.blockedEventCount || 0);

        if (Array.isArray(data.activeVehicles)) {
            data.activeVehicles.forEach(v => {
                const heap = v.type === 'CAR' ? carSlotHeap : motoSlotHeap;
                if (v.slotId) heap.occupySpecificSlot(v.slotId);
                else v.slotId = heap.extractMinSlot();
                parkingHashTable.insert(v.plate, v);
                plateTrie.insert(v.plate);
            });
        }

        if (Array.isArray(data.historyRecords)) {
            data.historyRecords.forEach(r => historyLinkedList.append(r));
        }

        return true;
    } catch (e) {
        return false;
    }
}

function resetDemoData() {
    localStorage.removeItem(STORAGE_KEY);
    parkingHashTable.clear();
    plateTrie.clear();
    carSlotHeap.reset();
    motoSlotHeap.reset();
    historyLinkedList.clear();
    entryQueue.clear();
    operationStack.clear();
    vipSet = new Set(['VIP-8888', 'CAT-9999']);
    blacklistSet = new Set(['BAD-0000', 'ERR-9487']);
    blockedEventCount = 0;
    pendingCheckoutCalc = null;
    lastHighlightedBucket = -1;

    document.getElementById('billingDetailsContent').classList.add('hidden');
    document.getElementById('billingEmptyHint').classList.remove('hidden');
    document.getElementById('gateAlertBanner').classList.add('hidden');

    initDefaultDemoRecords();
    saveStateToStorage();
    renderAll();
    showToast('已重置為預設期末展示資料！', 'info');
}

function initDefaultDemoRecords() {
    const now = new Date();
    document.getElementById('simTimeInput').value = toDatetimeLocalValue(now);

    const seedActive = [
        { plate: 'MBM-5678', type: 'MOTO', entryTime: new Date(now.getTime() - 95 * 60 * 1000).toISOString(), isVip: false },
        { plate: 'NAA-8899', type: 'MOTO', entryTime: new Date(now.getTime() - 250 * 60 * 1000).toISOString(), isVip: false },
        { plate: 'ABC-1234', type: 'CAR', entryTime: new Date(now.getTime() - 140 * 60 * 1000).toISOString(), isVip: false },
        { plate: 'VIP-8888', type: 'CAR', entryTime: new Date(now.getTime() - 75 * 60 * 1000).toISOString(), isVip: true }
    ];

    seedActive.forEach(item => {
        const heap = item.type === 'CAR' ? carSlotHeap : motoSlotHeap;
        const slotId = heap.extractMinSlot();
        const rec = { ...item, slotId };
        parkingHashTable.insert(rec.plate, rec);
        plateTrie.insert(rec.plate);
    });

    const histEntry = new Date(now.getTime() - 360 * 60 * 1000);
    const histExit = new Date(now.getTime() - 60 * 60 * 1000);
    const demoCalc = window.BillingEngine.calculateParkingFee('CAR', histEntry, histExit, { isVip: false, enableGracePeriod: true });

    historyLinkedList.prepend({
        id: 'CAT-9999_seed',
        plate: 'CAT-9999',
        type: 'CAR',
        slotId: 'A-09',
        isVip: false,
        entryTime: histEntry.toISOString(),
        exitTime: histExit.toISOString(),
        totalMinutes: demoCalc.totalMinutes,
        durationText: demoCalc.durationText,
        cross1AMCount: demoCalc.cross1AMCount,
        fee: demoCalc.totalFee
    });

    operationStack.push({
        action: 'INIT',
        plate: 'SYSTEM',
        detail: '系統啟動：初始化 HashTable(16)、MinHeap(80格)、Trie、Queue 與 DoublyLinkedList',
        timestamp: formatDateTimeSec(now),
        undoable: false
    });
}

function exportHistoryCSV() {
    const records = historyLinkedList.getSortedArray(currentHistorySort);
    if (records.length === 0) {
        showToast('目前無歷史收費紀錄可供匯出！', 'warning');
        return;
    }

    const headers = ['車牌號碼', '車種', '分配車位', 'VIP', '進場時間', '出場時間', '停留時間', '跨凌晨1點次數', '實收金額(NT$)'];
    const rows = records.map(r => [
        r.plate,
        r.type === 'MOTO' ? '機車' : '汽車',
        r.slotId || '-',
        r.isVip ? '是' : '否',
        formatDateTime(r.entryTime),
        formatDateTime(r.exitTime),
        r.durationText,
        r.cross1AMCount,
        r.fee
    ]);

    const csvContent = '\uFEFF' + [headers, ...rows].map(e => e.join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `智慧停車場收費報表_${formatDateTime(new Date()).replace(/[: ]/g, '_')}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    showToast('已成功匯出 CSV 歷史收費報表！', 'success');
}

function clearHistoryRecords() {
    historyLinkedList.clear();
    saveStateToStorage();
    renderAll();
    showToast('已清除雙向鏈結串列中的歷史紀錄', 'info');
}

function toggleModal(modalId, show) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    if (show) modal.classList.remove('hidden');
    else modal.classList.add('hidden');
}

/********************************************************************
 * 14. 系統時鐘與啟動入口
 ********************************************************************/
function startSystemClock() {
    const tick = () => {
        const now = new Date();
        const formatted = formatDateTimeSec(now);
        document.getElementById('liveClock').textContent = formatted;
        document.getElementById('camOsdTime').textContent = formatted;

        if (!isSimTimeLocked) {
            document.getElementById('simTimeInput').value = toDatetimeLocalValue(now);
        }
    };
    tick();
    setInterval(tick, 1000);
}

window.onload = function () {
    startSystemClock();
    const restored = loadStateFromStorage();
    if (!restored) {
        initDefaultDemoRecords();
        saveStateToStorage();
    } else {
        document.getElementById('simTimeInput').value = toDatetimeLocalValue(new Date());
    }
    renderAll();
};
