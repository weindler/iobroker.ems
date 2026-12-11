"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.localDateKey = exports.freezeInstantMs = exports.FROZEN_TOMORROW_STATE_ID = exports.FROZEN_TODAY_STATE_ID = void 0;
exports.decideForecastFreeze = decideForecastFreeze;
exports.buildFreezeSnapshot = buildFreezeSnapshot;
exports.runForecastFreeze = runForecastFreeze;
exports.rollFrozenForecast = rollFrozenForecast;
exports.readFrozenForecast = readFrozenForecast;
const state_util_1 = require("../../ems_light/state_util");
const snapshot_1 = require("./snapshot");
const dates_1 = require("./dates");
exports.FROZEN_TODAY_STATE_ID = "learning.pv_bias.frozen_today_kwh";
exports.FROZEN_TOMORROW_STATE_ID = "learning.pv_bias.frozen_tomorrow_kwh";
var dates_2 = require("./dates");
Object.defineProperty(exports, "freezeInstantMs", { enumerable: true, get: function () { return dates_2.freezeInstantMs; } });
Object.defineProperty(exports, "localDateKey", { enumerable: true, get: function () { return dates_2.localDateKey; } });
/**
 * Entscheidet, ob ein neuer Forecast-Snapshot erstellt werden soll.
 * Maximal ein Freeze pro Kalendertag; Neustart ändert nichts, wenn heute bereits eingefroren.
 */
function decideForecastFreeze(now, freezeEnabled, configuredFreezeTime, frozenAtTs) {
    if (!freezeEnabled) {
        return {
            shouldFreeze: false,
            status: "disabled",
            reason: "Forecast-Freeze in Admin deaktiviert.",
        };
    }
    const freezeMs = (0, dates_1.freezeInstantMs)(configuredFreezeTime, now);
    if (freezeMs === null) {
        return {
            shouldFreeze: false,
            status: "error",
            reason: `Ungültige Freeze-Zeit: ${configuredFreezeTime}`,
        };
    }
    if (now.getTime() < freezeMs) {
        return {
            shouldFreeze: false,
            status: "waiting",
            reason: `Warte auf Freeze um ${configuredFreezeTime}.`,
        };
    }
    if (frozenAtTs) {
        const frozenAt = new Date(frozenAtTs);
        if (!Number.isNaN(frozenAt.getTime()) && (0, dates_1.localDateKey)(frozenAt) === (0, dates_1.localDateKey)(now)) {
            return {
                shouldFreeze: false,
                status: "ready",
                reason: `Forecast bereits um ${frozenAtTs} eingefroren.`,
            };
        }
    }
    return {
        shouldFreeze: true,
        status: "waiting",
        reason: `Erstelle Forecast-Snapshot (${configuredFreezeTime}).`,
    };
}
/** Validiert Live-Forecast vor dem Freeze — fehlende Werte → kein Snapshot, kein 0. */
function buildFreezeSnapshot(now, freezeTime, frozenTodayKwh, frozenTomorrowKwh, frozenSource) {
    if (frozenTodayKwh === null || !Number.isFinite(frozenTodayKwh)) {
        return { ok: false, reason: "Rohforecast heute fehlt — kein Freeze-Snapshot." };
    }
    if (frozenTodayKwh <= 0) {
        return { ok: false, reason: "Rohforecast heute ungültig (≤ 0) — kein Freeze-Snapshot." };
    }
    const tomorrow = frozenTomorrowKwh !== null && Number.isFinite(frozenTomorrowKwh) && frozenTomorrowKwh > 0
        ? frozenTomorrowKwh
        : null;
    return {
        ok: true,
        snapshot: {
            frozenAtTs: now.toISOString(),
            freezeTime,
            frozenTodayKwh,
            frozenTomorrowKwh: tomorrow,
            frozenSource,
        },
    };
}
async function readForeignNum(host, stateId) {
    if (!stateId) {
        return null;
    }
    try {
        const read = host.getForeignStateAsync ?? host.getStateAsync;
        const st = await read.call(host, stateId);
        return (0, state_util_1.asNum)(st?.val);
    }
    catch {
        return null;
    }
}
async function readLiveRawForecast(host, cfg) {
    const fromTodayConfig = await readForeignNum(host, cfg.rawTodayStateId);
    if (fromTodayConfig !== null) {
        const tomorrow = await readForeignNum(host, cfg.rawTomorrowStateId);
        return { today: fromTodayConfig, tomorrow, source: cfg.rawTodayStateId };
    }
    const localToday = await host.getStateAsync("forecast.pv.today_kwh");
    const today = (0, state_util_1.asNum)(localToday?.val);
    if (today !== null) {
        const localTomorrow = await host.getStateAsync("forecast.pv.tomorrow_kwh");
        return {
            today,
            tomorrow: (0, state_util_1.asNum)(localTomorrow?.val),
            source: "forecast.pv.today_kwh",
        };
    }
    return { today: null, tomorrow: null, source: "—" };
}
async function setNumIfValid(host, id, value) {
    if (value !== null && Number.isFinite(value)) {
        await host.setStateAsync(id, { val: Math.round(value * 1000) / 1000, ack: true });
    }
}
async function writeFreezeMeta(host, status, _reason) {
    await host.setStateAsync("learning.pv_bias.freeze_status", { val: status, ack: true });
}
/** Snapshot nur zum konfigurierten Freeze-Zeitpunkt — danach unverändert bis zum nächsten Tag. */
async function runForecastFreeze(host, cfg) {
    const frozenAtSt = await host.getStateAsync("learning.pv_bias.frozen_at_ts");
    const frozenAtTs = typeof frozenAtSt?.val === "string" ? frozenAtSt.val : null;
    const decision = decideForecastFreeze(new Date(), cfg.freezeEnabled, cfg.freezeTime, frozenAtTs);
    if (!cfg.freezeEnabled) {
        await writeFreezeMeta(host, decision.status, decision.reason);
        return;
    }
    if (!decision.shouldFreeze) {
        await writeFreezeMeta(host, decision.status, decision.reason);
        return;
    }
    const live = await readLiveRawForecast(host, cfg);
    const built = buildFreezeSnapshot(new Date(), cfg.freezeTime, live.today, live.tomorrow, live.source);
    if (!built.ok) {
        host.log.warn(`PV-Bias Freeze: ${built.reason}`);
        await writeFreezeMeta(host, "error", built.reason);
        return;
    }
    const snap = built.snapshot;
    await setNumIfValid(host, exports.FROZEN_TODAY_STATE_ID, snap.frozenTodayKwh);
    await setNumIfValid(host, exports.FROZEN_TOMORROW_STATE_ID, snap.frozenTomorrowKwh);
    await host.setStateAsync("learning.pv_bias.frozen_at_ts", { val: snap.frozenAtTs, ack: true });
    await writeFreezeMeta(host, "ready", `Forecast-Snapshot um ${snap.frozenAtTs} erstellt.`);
    host.log.debug?.(`PV-Bias Freeze: today=${snap.frozenTodayKwh} kWh source=${snap.frozenSource}`);
    await (0, snapshot_1.recordForecastDailySnapshot)(host, cfg, snap.frozenTodayKwh, snap.frozenSource);
}
/**
 * Tageswechsel zwischen Mitternacht und dem nächsten Freeze: Der gestern eingefrorene Wert für
 * „morgen“ ist jetzt der Wert für „heute“. Ohne diese Verschiebung galt nachts der Forecast von
 * gestern als „heute“ (z. B. 1,9 statt 6,4 kWh) und der Plan lud entsprechend zu viel nach.
 * Ist der Snapshot älter als einen Tag, gibt es keinen gültigen eingefrorenen Wert.
 */
function rollFrozenForecast(frozen, frozenAtTs, now) {
    if (!frozenAtTs)
        return { ...frozen, rolled: false };
    const at = new Date(frozenAtTs);
    if (Number.isNaN(at.getTime()))
        return { ...frozen, rolled: false };
    const dayMs = 24 * 3_600_000;
    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfDay(now) - startOfDay(at)) / dayMs);
    if (diffDays <= 0)
        return { ...frozen, rolled: false };
    if (diffDays === 1)
        return { today: frozen.tomorrow, tomorrow: null, rolled: true };
    return { today: null, tomorrow: null, rolled: true };
}
async function readFrozenForecast(host, now = new Date()) {
    const todaySt = await host.getStateAsync(exports.FROZEN_TODAY_STATE_ID);
    const tomorrowSt = await host.getStateAsync(exports.FROZEN_TOMORROW_STATE_ID);
    const atSt = await host.getStateAsync("learning.pv_bias.frozen_at_ts");
    return rollFrozenForecast({ today: (0, state_util_1.asNum)(todaySt?.val), tomorrow: (0, state_util_1.asNum)(tomorrowSt?.val) }, typeof atSt?.val === "string" ? atSt.val : null, now);
}
