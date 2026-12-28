/**
 * ============================================================================
 * 115-1 資料結構期末專案 — 智慧計費引擎模組 (js/billingEngine.js)
 * ============================================================================
 * 計費規則：
 *  1. 每日結算切點：凌晨 01:00 (01:00 AM)，跨過 01:00 自動拆分為多段計費週期累加。
 *  2. 15 分鐘免費緩衝期 (Grace Period)：若總停車時間 <= 15 分鐘，免費離場 ($0)。
 *  3. VIP / 月租車輛：系統辨識為 VIP 名單時，享月租免費通關 ($0) 並記錄免繳明細。
 *  4. 機車 (MOTO)：每小時 $10 (未滿 1 小時以 1 小時計算)，單一計費日最高上限 $30。
 *  5. 汽車 (CAR)：計次收費，每計費週期 $120。
 * ============================================================================
 */

const BillingEngine = (() => {
    const GRACE_PERIOD_MINUTES = 15;
    const MOTO_HOURLY_RATE = 10;
    const MOTO_DAILY_CAP = 30;
    const CAR_PERIOD_RATE = 120;

    /**
     * 取得指定時間點之後的「下一個凌晨 01:00」切算點
     * @param {Date} fromDate
     * @returns {Date}
     */
    function getNext1AMBoundary(fromDate) {
        const boundary = new Date(fromDate);
        boundary.setHours(1, 0, 0, 0);
        if (fromDate >= boundary) {
            boundary.setDate(boundary.getDate() + 1);
        }
        return boundary;
    }

    /**
     * 核心結算函式：計算停車時間、跨 01:00 次數、分段明細與最終金額
     * @param {string} vehicleType 'MOTO' | 'CAR'
     * @param {Date|string} entryTimeInput 進場時間
     * @param {Date|string} exitTimeInput 出場時間
     * @param {object} options { isVip?: boolean, enableGracePeriod?: boolean }
     * @returns {object} 結算明細物件
     */
    function calculateParkingFee(vehicleType, entryTimeInput, exitTimeInput, options = {}) {
        const { isVip = false, enableGracePeriod = true } = options;

        const entryTime = new Date(entryTimeInput);
        let exitTime = new Date(exitTimeInput);

        // 防呆保護：若模擬出場時間早於進場時間，自動往後推 10 分鐘
        if (exitTime <= entryTime) {
            exitTime = new Date(entryTime.getTime() + 10 * 60 * 1000);
        }

        const totalMs = exitTime - entryTime;
        const totalMinutes = Math.max(1, Math.ceil(totalMs / 60000));
        const totalHoursFloor = Math.floor(totalMinutes / 60);
        const remainMinutes = totalMinutes % 60;
        const durationText = `${totalHoursFloor} 小時 ${remainMinutes} 分鐘`;

        // 情況 1：VIP 月租車免費通關
        if (isVip) {
            return {
                vehicleType,
                entryTime,
                exitTime,
                totalMinutes,
                durationText,
                cross1AMCount: 0,
                isVip: true,
                isGracePeriod: false,
                segments: [{
                    index: 1,
                    start: new Date(entryTime),
                    end: new Date(exitTime),
                    minutes: totalMinutes,
                    hoursCeil: Math.ceil(totalMinutes / 60),
                    fee: 0,
                    formulaNote: 'VIP / 月租會員專屬通行證 → 免收停車費 ($0)',
                    endedAt1AM: false
                }],
                totalFee: 0
            };
        }

        // 情況 2：15 分鐘免費離場緩衝期
        if (enableGracePeriod && totalMinutes <= GRACE_PERIOD_MINUTES) {
            return {
                vehicleType,
                entryTime,
                exitTime,
                totalMinutes,
                durationText,
                cross1AMCount: 0,
                isVip: false,
                isGracePeriod: true,
                segments: [{
                    index: 1,
                    start: new Date(entryTime),
                    end: new Date(exitTime),
                    minutes: totalMinutes,
                    hoursCeil: 1,
                    fee: 0,
                    formulaNote: `停留 ${totalMinutes} 分鐘 (≤ ${GRACE_PERIOD_MINUTES} 分鐘緩衝期) → 免費離場 ($0)`,
                    endedAt1AM: false
                }],
                totalFee: 0
            };
        }

        // 情況 3：正常以凌晨 01:00 跨日分段計算
        const segments = [];
        let cursor = new Date(entryTime);
        let totalFee = 0;
        let cross1AMCount = 0;
        let segmentIndex = 1;

        while (cursor < exitTime) {
            const next1AM = getNext1AMBoundary(cursor);
            const segEnd = (exitTime <= next1AM) ? new Date(exitTime) : new Date(next1AM);
            const crossedBoundary = exitTime > next1AM;

            if (crossedBoundary) {
                cross1AMCount++;
            }

            const segMinutes = Math.max(1, Math.ceil((segEnd - cursor) / 60000));
            const segHoursCeil = Math.ceil(segMinutes / 60);

            let segFee = 0;
            let formulaNote = '';

            if (vehicleType === 'MOTO') {
                const rawFee = segHoursCeil * MOTO_HOURLY_RATE;
                segFee = Math.min(MOTO_DAILY_CAP, rawFee);
                if (rawFee > MOTO_DAILY_CAP) {
                    formulaNote = `停 ${segHoursCeil} 小時 ($${rawFee}) → 觸發當日上限 $${MOTO_DAILY_CAP}`;
                } else {
                    formulaNote = `停 ${segHoursCeil} 小時 × $${MOTO_HOURLY_RATE} = $${segFee}`;
                }
            } else {
                segFee = CAR_PERIOD_RATE;
                formulaNote = `汽車計次收費 $${CAR_PERIOD_RATE} (01:00 前單一週期)`;
            }

            totalFee += segFee;
            segments.push({
                index: segmentIndex++,
                start: new Date(cursor),
                end: new Date(segEnd),
                minutes: segMinutes,
                hoursCeil: segHoursCeil,
                fee: segFee,
                formulaNote,
                endedAt1AM: crossedBoundary
            });

            cursor = segEnd;
        }

        return {
            vehicleType,
            entryTime,
            exitTime,
            totalMinutes,
            durationText,
            cross1AMCount,
            isVip: false,
            isGracePeriod: false,
            segments,
            totalFee
        };
    }

    return {
        GRACE_PERIOD_MINUTES,
        MOTO_HOURLY_RATE,
        MOTO_DAILY_CAP,
        CAR_PERIOD_RATE,
        getNext1AMBoundary,
        calculateParkingFee
    };
})();

window.BillingEngine = BillingEngine;
