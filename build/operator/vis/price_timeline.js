"use strict";
/**
 * Read-only VIS price board: reshape existing grid-supply prices + Daily-Plan
 * allocations. No second optimiser, no invented prices, no planner math.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.VIS_PRICE_TIMEZONE = exports.VIS_PRICE_QUARTER_AHEAD_HOURS = exports.VIS_PRICE_MAX_AHEAD_HOURS = exports.VIS_PRICE_MIN_AHEAD_HOURS = exports.VIS_PRICE_HISTORY_HOURS = exports.VIS_PRICE_LOOKBACK_HOURS = exports.VIS_PRICE_TIMELINE_STATE_ID = void 0;
exports.emptyVisPriceTimeline = emptyVisPriceTimeline;
exports.buildVisPriceTimeline = buildVisPriceTimeline;
const contribution_ids_1 = require("../contribution_ids");
const time_1 = require("../time");
const addon_plan_publish_1 = require("../daily_plan/addon_plan_publish");
exports.VIS_PRICE_TIMELINE_STATE_ID = "operator.vis.price_timeline_json";
/** So weit zurück bleiben Viertelstunden einzeln; Älteres wird zu Stundenmitteln verdichtet. */
exports.VIS_PRICE_LOOKBACK_HOURS = 6;
/** So weit zurück reicht der Rückblick der Preisachse (gespeicherte echte Preise + frühere Prognose). */
exports.VIS_PRICE_HISTORY_HOURS = 48;
/** Mindestens so weit voraus zeigt die Preisachse (Tibber + Energyforecast, soweit vorhanden). */
exports.VIS_PRICE_MIN_AHEAD_HOURS = 18;
/** Obergrenze der Preisachse (Energyforecast Business: bis 12 Tage). */
exports.VIS_PRICE_MAX_AHEAD_HOURS = 14 * 24;
/** Ab dieser Entfernung werden Viertelstunden zu Stundenmittelwerten verdichtet (Größe des Datenpunkts). */
exports.VIS_PRICE_QUARTER_AHEAD_HOURS = 48;
exports.VIS_PRICE_TIMEZONE = "Europe/Berlin";
function finitePrice(v) {
    if (v === null || v === undefined || v === "")
        return null;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : null;
}
function parseIsoMs(iso) {
    if (!iso || typeof iso !== "string")
        return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : null;
}
function hourKeyLocal(ms, timezone) {
    const d = new Date(ms);
    const key = (0, time_1.localDateKeyInTimezone)(d, timezone);
    const hour = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        hour: "2-digit",
        hour12: false,
    }).format(d);
    return `${key}T${hour}`;
}
function isRunnable(entry) {
    const w = finitePrice(entry.allocatedPowerW);
    return w !== null && w >= addon_plan_publish_1.RUNNABLE_ALLOCATION_FLOOR_W;
}
function isBatteryGridCharge(entry) {
    if (!isRunnable(entry))
        return false;
    const cid = String(entry.contributionId ?? "");
    if (cid !== contribution_ids_1.CONTRIBUTION_IDS.BATTERY_CHARGE && !cid.startsWith("battery.charge"))
        return false;
    if (entry.energySource === "grid")
        return true;
    const gridW = finitePrice(entry.gridPowerW) ?? 0;
    return gridW >= addon_plan_publish_1.RUNNABLE_ALLOCATION_FLOOR_W;
}
function classifyAlloc(entry) {
    if (!isRunnable(entry))
        return null;
    const cid = String(entry.contributionId ?? "");
    if (cid.startsWith("wallbox.") || cid === contribution_ids_1.CONTRIBUTION_IDS.WALLBOX_EV_SESSION)
        return "ev";
    if (cid.startsWith("immersion_heater.") || cid === contribution_ids_1.CONTRIBUTION_IDS.IMMERSION_MANDATORY || cid === contribution_ids_1.CONTRIBUTION_IDS.IMMERSION_FLEXIBLE) {
        return "immersion";
    }
    if (cid.startsWith("air_conditioning."))
        return "climate";
    if (isBatteryGridCharge(entry))
        return "battery_grid";
    return null;
}
function actionStarts(entries, kind) {
    const out = new Set();
    for (const entry of entries) {
        if (classifyAlloc(entry) !== kind)
            continue;
        const start = entry.slot?.startIso;
        if (start)
            out.add(start);
    }
    return out;
}
function pickExtreme(slots, which) {
    if (!slots.length)
        return null;
    let best = slots[0];
    for (const s of slots) {
        if (which === "min" ? s.priceCt < best.priceCt : s.priceCt > best.priceCt)
            best = s;
    }
    return { priceCt: best.priceCt, startIso: best.startIso };
}
function emptyVisPriceTimeline(now, timezone = exports.VIS_PRICE_TIMEZONE) {
    const nowIso = now.toISOString();
    return {
        generatedAt: nowIso,
        source: "grid_supply+allocation",
        nowIso,
        timezone,
        currentPriceCt: null,
        gbMinPriceCt: null,
        gbPriceAllowed: null,
        dayMin: null,
        dayMax: null,
        windowStartIso: nowIso,
        windowEndIso: nowIso,
        slots: [],
    };
}
/** Stundenmittel: Ladestand am Ende der Stunde, Modus wenn er überwiegt. */
function lastBat(bucket) {
    const out = {};
    for (let i = bucket.length - 1; i >= 0; i--)
        if (out.soc === undefined && bucket[i].soc !== undefined)
            out.soc = bucket[i].soc;
    for (let i = bucket.length - 1; i >= 0; i--)
        if (out.socPlan === undefined && bucket[i].socPlan !== undefined)
            out.socPlan = bucket[i].socPlan;
    const c = bucket.filter((b) => b.bat === "c").length;
    const h = bucket.filter((b) => b.bat === "h").length;
    if (c * 2 >= bucket.length && c > 0)
        out.bat = "c";
    else if (h * 2 >= bucket.length && h > 0)
        out.bat = "h";
    return out;
}
function avgField(bucket, key) {
    const vals = bucket.map((b) => b[key]).filter((v) => typeof v === "number");
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null;
}
function akkFields(a, r2) {
    return {
        akkCt: r2(a.ct),
        ...(a.lo === null ? {} : { akkLo: r2(a.lo) }),
        ...(a.hi === null ? {} : { akkHi: r2(a.hi) }),
    };
}
/** Compact VIS payload from already-published prices + allocations. */
function buildVisPriceTimeline(input) {
    const timezone = input.timezone?.trim() || exports.VIS_PRICE_TIMEZONE;
    const nowMs = input.now.getTime();
    const nowIso = input.now.toISOString();
    const pastCompactBeforeMs = nowMs - exports.VIS_PRICE_LOOKBACK_HOURS * 3600_000;
    const maxAheadMs = exports.VIS_PRICE_MAX_AHEAD_HOURS * 3600_000;
    const quarterAheadMs = exports.VIS_PRICE_QUARTER_AHEAD_HOURS * 3600_000;
    const forecastStarts = input.forecastStartsMs ?? new Set();
    const frozen = input.frozenForecastCt ?? new Map();
    const frozenAkk = input.frozenAkkCt ?? new Map();
    const efFc = input.efForecastCt ?? new Map();
    const akkFc = input.akkForecast ?? new Map();
    const r2 = (v) => Math.round(v * 100) / 100;
    const priced = [];
    for (const raw of input.gridSlots) {
        const startIso = typeof raw.startIso === "string" ? raw.startIso : "";
        const startMs = parseIsoMs(startIso);
        if (startMs === null)
            continue;
        const endIso = typeof raw.endIso === "string" && parseIsoMs(raw.endIso) !== null
            ? raw.endIso
            : new Date(startMs + 15 * 60_000).toISOString();
        const endMs = parseIsoMs(endIso) ?? startMs + 15 * 60_000;
        priced.push({
            startIso,
            endIso,
            startMs,
            endMs,
            priceCt: finitePrice(raw.priceCtPerKwh),
        });
    }
    priced.sort((a, b) => a.startMs - b.startMs);
    const windowStartMs = nowMs - exports.VIS_PRICE_HISTORY_HOURS * 3600_000;
    const lastPricedEndMs = priced.length ? priced[priced.length - 1].endMs : nowMs;
    const windowEndMs = Math.min(Math.max(lastPricedEndMs, nowMs + exports.VIS_PRICE_MIN_AHEAD_HOURS * 3600_000), nowMs + maxAheadMs);
    const todayKey = (0, time_1.localDateKeyInTimezone)(input.now, timezone);
    const nowHourKey = hourKeyLocal(nowMs, timezone);
    const gbMin = finitePrice(input.gbMinPriceCt);
    const batStarts = actionStarts(input.batteryAlloc, "battery_grid");
    const evStarts = actionStarts(input.wallboxAlloc, "ev");
    const ihStarts = actionStarts(input.immersionAlloc, "immersion");
    const acStarts = actionStarts(input.climateAlloc, "climate");
    const dayPriced = [];
    const slots = [];
    const batPlan = new Map();
    for (const b of input.batteryPlan ?? []) {
        const ms = parseIsoMs(b.startIso);
        if (ms !== null)
            batPlan.set(ms, b);
    }
    const socHist = [...(input.socHistory ?? [])].filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1])).sort((a, b) => a[0] - b[0]);
    /** Letzter gemessener Ladestand bis zu diesem Zeitpunkt (höchstens 40 min alt). */
    const socAt = (ms) => {
        let lo = 0, hi = socHist.length - 1, best = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (socHist[mid][0] <= ms) {
                best = mid;
                lo = mid + 1;
            }
            else
                hi = mid - 1;
        }
        return best >= 0 && ms - socHist[best][0] <= 40 * 60_000 ? socHist[best][1] : null;
    };
    const socNow = typeof input.socNow === "number" && Number.isFinite(input.socNow) ? input.socNow : null;
    for (const s of priced) {
        if (s.priceCt !== null && (0, time_1.localDateKeyInTimezone)(new Date(s.startMs), timezone) === todayKey) {
            dayPriced.push({ startIso: s.startIso, priceCt: s.priceCt });
        }
        if (s.endMs <= windowStartMs || s.startMs >= windowEndMs)
            continue;
        const actions = [];
        if (batStarts.has(s.startIso))
            actions.push("battery_grid");
        if (evStarts.has(s.startIso))
            actions.push("ev");
        if (ihStarts.has(s.startIso))
            actions.push("immersion");
        if (acStarts.has(s.startIso))
            actions.push("climate");
        const gbPriceOk = gbMin !== null && s.priceCt !== null && s.priceCt >= gbMin;
        const isCurrent = nowMs >= s.startMs && nowMs < s.endMs;
        const bp = batPlan.get(s.startMs);
        const socPast = isCurrent ? socNow : s.endMs <= nowMs ? socAt(s.endMs) : null;
        const batFields = {};
        if (socPast !== null)
            batFields.soc = Math.round(socPast);
        if (s.startMs >= nowMs - 15 * 60_000 && bp && bp.socEndPct !== null)
            batFields.socPlan = Math.round(bp.socEndPct * 10) / 10;
        if (bp?.action === "grid_charge")
            batFields.bat = "c";
        else if (bp?.action === "hold")
            batFields.bat = "h";
        slots.push({
            startIso: s.startIso,
            endIso: s.endIso,
            priceCt: s.priceCt,
            current: isCurrent,
            currentHour: hourKeyLocal(s.startMs, timezone) === nowHourKey,
            gbPriceOk,
            actions,
            ...(forecastStarts.has(s.startMs) ? { forecast: true } : {}),
            ...(!forecastStarts.has(s.startMs) && s.priceCt !== null && frozen.has(s.startMs)
                ? { forecastCt: Math.round(frozen.get(s.startMs) * 100) / 100 }
                : {}),
            ...(!forecastStarts.has(s.startMs) && s.priceCt !== null && frozenAkk.has(s.startMs)
                ? { forecastAkkCt: r2(frozenAkk.get(s.startMs)) }
                : {}),
            ...(forecastStarts.has(s.startMs) && efFc.has(s.startMs) ? { efCt: r2(efFc.get(s.startMs)) } : {}),
            ...(forecastStarts.has(s.startMs) && akkFc.has(s.startMs) ? akkFields(akkFc.get(s.startMs), r2) : {}),
            ...batFields,
        });
    }
    // Weit in der Zukunft: Stundenmittel statt Viertelstunden, damit der Datenpunkt klein bleibt.
    const compact = [];
    const farFrom = nowMs + quarterAheadMs;
    let bucket = [];
    const flush = () => {
        if (!bucket.length)
            return;
        const priceSlots = bucket.filter((b) => b.priceCt !== null);
        const fcAvg = avgField(bucket, "forecastCt");
        const extra = {};
        for (const k of ["forecastAkkCt", "efCt", "akkCt", "akkLo", "akkHi"]) {
            const v = avgField(bucket, k);
            if (v !== null)
                extra[k] = v;
        }
        const avg = priceSlots.length ? priceSlots.reduce((sum, b) => sum + b.priceCt, 0) / priceSlots.length : null;
        compact.push({
            startIso: bucket[0].startIso,
            endIso: bucket[bucket.length - 1].endIso,
            priceCt: avg === null ? null : Math.round(avg * 100) / 100,
            current: false,
            currentHour: false,
            gbPriceOk: gbMin !== null && avg !== null && avg >= gbMin,
            actions: [],
            ...(bucket.every((b) => b.forecast) ? { forecast: true } : {}),
            ...(fcAvg === null ? {} : { forecastCt: fcAvg }),
            ...extra,
            ...lastBat(bucket),
        });
        bucket = [];
    };
    for (const slot of slots) {
        const slotStart = Date.parse(slot.startIso);
        if (slotStart >= pastCompactBeforeMs && slotStart < farFrom) {
            flush();
            compact.push(slot);
            continue;
        }
        if (bucket.length && hourKeyLocal(Date.parse(bucket[0].startIso), timezone) !== hourKeyLocal(Date.parse(slot.startIso), timezone))
            flush();
        bucket.push(slot);
    }
    flush();
    return {
        generatedAt: input.generatedAt ?? nowIso,
        source: "grid_supply+allocation",
        nowIso,
        timezone,
        currentPriceCt: finitePrice(input.currentPriceCt),
        gbMinPriceCt: gbMin,
        gbPriceAllowed: input.gbPriceAllowed,
        dayMin: pickExtreme(dayPriced, "min"),
        dayMax: pickExtreme(dayPriced, "max"),
        windowStartIso: new Date(windowStartMs).toISOString(),
        windowEndIso: new Date(windowEndMs).toISOString(),
        forecastSource: input.forecastSource ?? null,
        forecastBlend: input.forecastSource ? (input.forecastBlend ?? null) : null,
        slots: compact,
    };
}
