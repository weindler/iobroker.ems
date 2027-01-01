"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EF_RETRY_429_MS = exports.EF_RETRY_MS = exports.EF_FETCH_INTERVAL_MS = void 0;
exports.energyforecastConfigFromAdapter = energyforecastConfigFromAdapter;
exports.fetchDue = fetchDue;
exports.getTibberActualPrices = getTibberActualPrices;
exports.recordTibberPrices = recordTibberPrices;
exports.frozenForecastFromSnapshots = frozenForecastFromSnapshots;
exports.getEnergyforecastFrozenForecast = getEnergyforecastFrozenForecast;
exports.getEnergyforecastPrice15MinSlots = getEnergyforecastPrice15MinSlots;
exports.resolvePriceForecastSource = resolvePriceForecastSource;
exports.getEnergyforecastForecastOnly = getEnergyforecastForecastOnly;
exports.runEnergyforecast = runEnergyforecast;
exports.resetEnergyforecastRunState = resetEnergyforecastRunState;
const client_1 = require("./client");
const compare_1 = require("./compare");
const persist_1 = require("./persist");
const bias_model_1 = require("./bias_model");
const blend_1 = require("./blend");
const parse_1 = require("./parse");
const run_1 = require("../akkudoktor/run");
/** Erfolgreicher Abruf: alle 6 h (die Quelle aktualisiert zweimal täglich, Free-Tarif: 50 Abrufe/Tag). */
exports.EF_FETCH_INTERVAL_MS = 6 * 3_600_000 - 10 * 60_000;
/** Nach Fehlern frühestens nach 55 Minuten wieder; bei Tageslimit (429) 6 Stunden. */
exports.EF_RETRY_MS = 55 * 60_000;
exports.EF_RETRY_429_MS = 6 * 3_600_000;
function energyforecastConfigFromAdapter(config) {
    const c = config && typeof config === "object" ? config : {};
    const e = c.energyforecast_enabled;
    const enabled = e === true || e === "true" || e === 1 || e === "1";
    const token = typeof c.energyforecast_token === "string" ? c.energyforecast_token.trim() : "";
    return { enabled, token };
}
function fetchDue(cache, nowMs) {
    if (!cache.fetchedAtIso && cache.lastAttemptMs === 0)
        return true;
    const sinceAttempt = nowMs - cache.lastAttemptMs;
    if (cache.lastError) {
        return sinceAttempt >= (cache.lastErrorStatus === 429 ? exports.EF_RETRY_429_MS : exports.EF_RETRY_MS);
    }
    return sinceAttempt >= exports.EF_FETCH_INTERVAL_MS;
}
async function setState(host, id, val) {
    await host.setStateAsync(`learning.energyforecast.${id}`, { val, ack: true });
}
let comparedOnce = false;
let memorySlots = [];
let memoryFrozen = new Map();
let memoryBias = [];
let tibberActual = new Map();
let tibberDirty = false;
/** Fehler Vorlauf 1 Tag (ct/kWh) aus dem Vergleich — für die automatische Wahl der Prognosequelle. */
let memoryEfMaeCt = null;
let memoryEfDays = 0;
let memorySource = "auto";
/** Echte Tibber-Preise je Viertelstunde (letzte 36 h) — auch für den Akkudoktor-Aufschlag. */
function getTibberActualPrices() {
    return tibberActual;
}
/** Echte (Tibber-)Preise der Planung melden: damit der Vergleich nicht auf den nächsten Energyforecast-Abruf wartet. */
function recordTibberPrices(prices, nowMs = Date.now()) {
    for (const [start, ct] of prices) {
        if (!Number.isFinite(start) || !Number.isFinite(ct))
            continue;
        if (tibberActual.get(start) !== ct) {
            tibberActual.set(start, ct);
            tibberDirty = true;
        }
    }
    for (const start of [...tibberActual.keys()]) {
        if (nowMs - start > 36 * 3_600_000)
            tibberActual.delete(start);
    }
}
function localHourBerlin(ms) {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hour12: false }).format(new Date(ms))) % 24;
}
/** Je Viertelstunde die zuletzt festgehaltene Prognose (ct/kWh) — für den Vergleich mit dem echten Preis. */
function frozenForecastFromSnapshots(snapshots) {
    const out = new Map();
    for (const snap of [...snapshots].sort((a, b) => a.atMs - b.atMs)) {
        for (const [start, ct] of snap.slots)
            out.set(start, ct);
    }
    return out;
}
function getEnergyforecastFrozenForecast() {
    return memoryFrozen;
}
/**
 * Preis-Slots für die Planung (Gesamtpreis ct/kWh, ab `fromMs`). Leer, solange Energyforecast aus ist,
 * kein Token da ist oder noch nichts abgerufen wurde. Prognose-Slots tragen `origin: "forecast"`.
 */
function getEnergyforecastPrice15MinSlots(fromMs) {
    const ef = energyforecastSlotsOnly(fromMs);
    const akk = (0, run_1.getAkkudoktorPrice15MinSlots)(fromMs);
    const w = currentBlendWeights(ef, akk);
    if (w)
        return (0, blend_1.blendPriceSlots)(ef, akk, w);
    if (pickSource(ef, akk) !== "akkudoktor")
        return ef;
    // Veröffentlichte Preise bleiben; Prognose-Stunden kommen von Akkudoktor.
    const published = ef.filter((s) => s.origin !== "forecast");
    const taken = new Set(published.map((s) => s.slotStartMs));
    const lastPublished = published.length ? Math.max(...published.map((s) => s.slotStartMs)) : -Infinity;
    const out = [...published, ...akk.filter((s) => !taken.has(s.slotStartMs) && s.slotStartMs > lastPublished)];
    return out.sort((a, b) => a.slotStartMs - b.slotStartMs);
}
/** Mischgewichte, wenn „auto“ eingestellt ist und beide Quellen lange genug verglichen wurden; sonst null. */
function currentBlendWeights(ef, akk) {
    let w = null;
    if (memorySource === "auto" && ef.some((s) => s.origin === "forecast") && akk.length > 0) {
        const acc = (0, run_1.getAkkudoktorAccuracy)();
        w = (0, blend_1.blendWeights)({ efMaeCt: memoryEfMaeCt, efDays: memoryEfDays, akkMaeCt: acc?.maeCt ?? null, akkDays: acc?.days ?? 0 });
    }
    (0, run_1.setPriceBlendWeights)(w);
    return w;
}
function pickSource(ef, akk) {
    return (0, run_1.chooseForecastSource)({
        source: memorySource,
        efMaeCt: memoryEfMaeCt,
        efAvailable: ef.some((s) => s.origin === "forecast"),
        akkAvailable: akk.length > 0,
    });
}
/** Welche Prognosequelle die Planung jetzt nimmt (setzt auch die Anzeige „Planung nutzt …“). */
function resolvePriceForecastSource(fromMs) {
    const ef = energyforecastSlotsOnly(fromMs);
    const akk = (0, run_1.getAkkudoktorPrice15MinSlots)(fromMs);
    currentBlendWeights(ef, akk);
    return pickSource(ef, akk);
}
/** Nur die Energyforecast-Prognose (korrigiert) je Viertelstunde, ab `fromMs` — für die Vergleichsgrafik. */
function getEnergyforecastForecastOnly(fromMs) {
    const out = new Map();
    for (const s of energyforecastSlotsOnly(fromMs))
        if (s.origin === "forecast")
            out.set(s.slotStartMs, s.priceCtPerKwh);
    return out;
}
function energyforecastSlotsOnly(fromMs) {
    const out = [];
    for (const s of memorySlots) {
        if (s.startMs < fromMs)
            continue;
        let price = s.totalCt;
        if (s.origin === "forecast") {
            // Gelernte Verzerrung abziehen (erst ab genug verglichenen Tagen, je Stunde und Tagestyp).
            const date = (0, parse_1.localDay)(s.startMs);
            const lead = Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${(0, parse_1.localDay)(fromMs)}T12:00:00Z`)) / 86_400_000);
            const bias = (0, bias_model_1.estimateBiasCt)(memoryBias, localHourBerlin(s.startMs), (0, bias_model_1.dayTypeOf)(date), lead);
            if (bias !== null)
                price -= bias;
        }
        const slot = { slotStartMs: s.startMs, priceCtPerKwh: Math.round(price * 1000) / 1000 };
        if (s.origin === "forecast")
            slot.origin = "forecast";
        out.push(slot);
    }
    return out;
}
async function runEnergyforecast(host, nowMs = Date.now(), fetchFn) {
    const cfg = energyforecastConfigFromAdapter(host.config);
    memorySource = (0, run_1.priceForecastSourceFromConfig)(host.config);
    if (!cfg.enabled) {
        memorySlots = [];
        await setState(host, "status", "disabled");
        await setState(host, "status_de", "Energyforecast im Admin nicht aktiviert.");
        return;
    }
    if (!cfg.token) {
        memorySlots = [];
        await setState(host, "status", "no_token");
        await setState(host, "status_de", "Energyforecast aktiviert, aber kein API-Token eingetragen.");
        return;
    }
    if (typeof host.getAbsolutePath !== "function")
        return;
    const dir = host.getAbsolutePath("learning/energyforecast");
    let cache = await (0, persist_1.readCache)(dir);
    let fetched = false;
    if (fetchDue(cache, nowMs)) {
        cache = { ...cache, lastAttemptMs: nowMs };
        try {
            const parsed = (0, parse_1.parseEnergyforecastResponse)(await (0, client_1.fetchEnergyforecast)(cfg.token, fetchFn));
            if (parsed.slots.length === 0)
                throw new Error("Antwort ohne gültige Preise");
            cache = {
                version: 1,
                fetchedAtIso: new Date(nowMs).toISOString(),
                lastAttemptMs: nowMs,
                lastError: null,
                lastErrorStatus: null,
                plan: parsed.plan,
                generatedAtIso: parsed.generatedAtIso,
                validUntilIso: parsed.validUntilIso,
                slots: parsed.slots,
            };
            await (0, persist_1.writeCache)(dir, cache);
            await (0, persist_1.writeSnapshots)(dir, (0, persist_1.addFetchToSnapshots)(await (0, persist_1.readSnapshots)(dir), parsed, nowMs));
            fetched = true;
            host.log.debug?.(`Energyforecast: ${parsed.slots.length} Slots, Tarif ${parsed.plan ?? "?"}.`);
        }
        catch (e) {
            const msg = (0, parse_1.redactToken)(e instanceof Error ? e.message : String(e), cfg.token);
            cache = {
                ...cache,
                lastError: msg,
                lastErrorStatus: e instanceof client_1.EnergyforecastHttpError ? e.status : null,
            };
            await (0, persist_1.writeCache)(dir, cache);
            host.log.warn(`Energyforecast-Abruf fehlgeschlagen: ${msg}`);
        }
    }
    memorySlots = cache.slots;
    if (cache.lastError) {
        await setState(host, "status", "error");
        await setState(host, "status_de", `Abruf fehlgeschlagen: ${cache.lastError}`);
    }
    else if (cache.fetchedAtIso) {
        await setState(host, "status", "ok");
        await setState(host, "status_de", `Letzter Abruf ${cache.fetchedAtIso}.`);
    }
    if (cache.plan !== null)
        await setState(host, "plan", cache.plan);
    if (cache.slots.length > 0) {
        await setState(host, "days_ahead", (0, parse_1.fullDaysAhead)(cache.slots, nowMs));
        const cur = (0, parse_1.slotAt)(cache.slots, nowMs);
        if (cur)
            await setState(host, "price_now", Math.round(cur.totalCt * 100) / 100);
    }
    if (fetched || !comparedOnce || tibberDirty) {
        comparedOnce = true;
        tibberDirty = false;
        const file = await (0, persist_1.readSnapshots)(dir);
        let actualChanged = false;
        for (const [start, ct] of tibberActual) {
            if (file.actual[String(start)] !== ct) {
                file.actual[String(start)] = ct;
                actualChanged = true;
            }
        }
        if (actualChanged)
            await (0, persist_1.writeSnapshots)(dir, file);
        memoryFrozen = frozenForecastFromSnapshots(file.snapshots);
        memoryBias = (0, bias_model_1.mergeBiasHistory)(await (0, persist_1.readBiasHistory)(dir), (0, bias_model_1.dayHourBiases)(file.snapshots, file.actual), nowMs);
        await (0, persist_1.writeBiasHistory)(dir, memoryBias);
        const result = (0, compare_1.compareSnapshots)(file.snapshots, file.actual);
        const lead1 = result.perLead.find((l) => l.leadDays === 1);
        memoryEfMaeCt = lead1?.maeCt ?? null;
        memoryEfDays = lead1?.days ?? 0;
        await setState(host, "compare_json", JSON.stringify({
            updatedIso: new Date(nowMs).toISOString(),
            snapshots: file.snapshots.length,
            ...result,
            correction: {
                active: (0, bias_model_1.biasDaysAvailable)(memoryBias, 1) >= bias_model_1.BIAS_MIN_DAYS,
                days: (0, bias_model_1.biasDaysAvailable)(memoryBias, 1),
                minDays: bias_model_1.BIAS_MIN_DAYS,
            },
        }));
    }
}
/** Nur für Tests. */
function resetEnergyforecastRunState() {
    comparedOnce = false;
    memorySlots = [];
    memoryFrozen = new Map();
    memoryBias = [];
    tibberActual = new Map();
    tibberDirty = false;
    memoryEfMaeCt = null;
    memoryEfDays = 0;
    memorySource = "auto";
}
