"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.AKK_AUTO_MIN_DAYS = exports.AKK_RETRY_MS = exports.AKK_REVIEW_INTERVAL_MS = exports.AKK_FORECAST_INTERVAL_MS = exports.AKK_VAT_FACTOR = void 0;
exports.priceForecastSourceFromConfig = priceForecastSourceFromConfig;
exports.setPriceBlendWeights = setPriceBlendWeights;
exports.getPriceBlendWeights = getPriceBlendWeights;
exports.runAkkudoktor = runAkkudoktor;
exports.akkudoktorStatusDe = akkudoktorStatusDe;
exports.getAkkudoktorFrozenForecast = getAkkudoktorFrozenForecast;
exports.getAkkudoktorForecastBand = getAkkudoktorForecastBand;
exports.getActivePriceForecastSource = getActivePriceForecastSource;
exports.getAkkudoktorAccuracy = getAkkudoktorAccuracy;
exports.getAkkudoktorPrice15MinSlots = getAkkudoktorPrice15MinSlots;
exports.chooseForecastSource = chooseForecastSource;
exports.setAkkudoktorStateForTests = setAkkudoktorStateForTests;
exports.resetAkkudoktorRunState = resetAkkudoktorRunState;
/**
 * Akkudoktor-Preisprognose abrufen, Tibber-Aufschlag lernen und als Prognose-Slots bereitstellen.
 * Welche Prognose die Planung nutzt (Energyforecast oder Akkudoktor), entscheidet `price_forecast_source`
 * im Admin; „auto“ nimmt die Quelle mit dem kleineren Fehler der letzten 14 Tage.
 */
const node_fs_1 = require("node:fs");
const path = __importStar(require("node:path"));
const parse_1 = require("./parse");
/** Deutsche MwSt auf den Börsenpreis; der Rest des Endpreises steckt im gelernten Aufschlag. */
exports.AKK_VAT_FACTOR = 1.19;
exports.AKK_FORECAST_INTERVAL_MS = 60 * 60_000;
exports.AKK_REVIEW_INTERVAL_MS = 6 * 3_600_000;
exports.AKK_RETRY_MS = 30 * 60_000;
/** Mindestens so viele verglichene Tage, bevor „auto“ Akkudoktor wählt. */
exports.AKK_AUTO_MIN_DAYS = 7;
function priceForecastSourceFromConfig(config) {
    const v = config && typeof config === "object" ? config.price_forecast_source : undefined;
    return v === "energyforecast" || v === "akkudoktor" ? v : "auto";
}
const EMPTY = {
    version: 1,
    forecast: null,
    forecastAtMs: 0,
    reviewAtMs: 0,
    accuracy: null,
    offsetCt: null,
    offsetAtMs: 0,
    lastAttemptMs: 0,
    lastError: null,
};
let memory = { ...EMPTY };
/** Welche Quelle die Planung gerade nutzt (für Anzeige/Tests). */
let activeSource = "energyforecast";
/** Aktuelle Mischgewichte (null = keine Mischung, eine Quelle allein). */
let blendWeightsNow = null;
function setPriceBlendWeights(w) {
    blendWeightsNow = w;
}
function getPriceBlendWeights() {
    return blendWeightsNow;
}
async function readCache(dir) {
    try {
        const raw = JSON.parse(await node_fs_1.promises.readFile(path.join(dir, "cache.json"), "utf8"));
        return raw && raw.version === 1 ? { ...EMPTY, ...raw } : { ...EMPTY };
    }
    catch {
        return { ...EMPTY };
    }
}
async function writeCache(dir, c) {
    await node_fs_1.promises.mkdir(dir, { recursive: true });
    await node_fs_1.promises.writeFile(path.join(dir, "cache.json"), JSON.stringify(c), "utf8");
}
async function fetchJson(url, fetchFn) {
    const r = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok)
        throw new Error(`HTTP ${r.status}`);
    return r.json();
}
/**
 * Ein Lauf: bei Bedarf Prognose (stündlich) und Archiv (alle 6 h) holen, Aufschlag lernen.
 * `tibberActual`: echte Tibber-Endpreise je Viertelstunde (ct/kWh).
 */
async function runAkkudoktor(host, tibberActual, nowMs = Date.now(), fetchFn = fetch) {
    const source = priceForecastSourceFromConfig(host.config);
    if (source === "energyforecast") {
        memory = { ...EMPTY };
        await host.setStateAsync("learning.energyforecast.akkudoktor_status_de", {
            val: "Akkudoktor nicht genutzt (Prognosequelle: Energyforecast).",
            ack: true,
        });
        return;
    }
    if (typeof host.getAbsolutePath !== "function")
        return;
    const dir = host.getAbsolutePath("learning/akkudoktor");
    if (memory.forecastAtMs === 0 && memory.lastAttemptMs === 0)
        memory = await readCache(dir);
    let changed = false;
    const retryOk = !memory.lastError || nowMs - memory.lastAttemptMs >= exports.AKK_RETRY_MS;
    if (retryOk && nowMs - memory.forecastAtMs >= exports.AKK_FORECAST_INTERVAL_MS) {
        memory.lastAttemptMs = nowMs;
        try {
            const f = (0, parse_1.parseAkkForecast)(await fetchJson(parse_1.AKK_FORECAST_URL, fetchFn));
            if (!f)
                throw new Error("Antwort ohne gültige Prognose");
            memory.forecast = f;
            memory.forecastAtMs = nowMs;
            memory.lastError = null;
        }
        catch (e) {
            memory.lastError = e instanceof Error ? e.message : String(e);
            host.log.warn(`Akkudoktor-Preisprognose: Abruf fehlgeschlagen (${memory.lastError})`);
        }
        changed = true;
    }
    if (retryOk && nowMs - memory.reviewAtMs >= exports.AKK_REVIEW_INTERVAL_MS) {
        try {
            memory.accuracy = (0, parse_1.akkAccuracyFromReview)(await fetchJson(parse_1.AKK_REVIEW_URL, fetchFn), exports.AKK_VAT_FACTOR);
            memory.reviewAtMs = nowMs;
        }
        catch (e) {
            host.log.debug?.(`Akkudoktor-Archiv: ${e instanceof Error ? e.message : String(e)}`);
            memory.reviewAtMs = nowMs - exports.AKK_REVIEW_INTERVAL_MS + exports.AKK_RETRY_MS;
        }
        changed = true;
    }
    if (memory.forecast) {
        const learned = (0, parse_1.learnAkkOffsetCt)(memory.forecast.known, tibberActual, exports.AKK_VAT_FACTOR);
        if (learned.offsetCt !== null && learned.offsetCt !== memory.offsetCt) {
            memory.offsetCt = learned.offsetCt;
            memory.offsetAtMs = nowMs;
            changed = true;
        }
    }
    if (freezeAkkForecast(nowMs))
        changed = true;
    if (changed)
        await writeCache(dir, memory);
    await host.setStateAsync("learning.energyforecast.akkudoktor_status_de", { val: akkudoktorStatusDe(nowMs), ack: true });
}
function akkudoktorStatusDe(nowMs = Date.now()) {
    const m = memory;
    const parts = [];
    if (m.lastError)
        parts.push(`Abruf fehlgeschlagen: ${m.lastError}.`);
    if (m.forecast) {
        const lastH = m.forecast.hours.at(-1).startMs;
        parts.push(`Prognose bis ${new Date(lastH).toLocaleString("de-DE", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", minute: "2-digit" })} Uhr.`);
    }
    else
        parts.push("Noch keine Prognose abgerufen.");
    parts.push(m.offsetCt !== null ? `Tibber-Aufschlag gelernt: ${m.offsetCt.toFixed(2)} ct/kWh.` : "Tibber-Aufschlag noch nicht gelernt.");
    if (m.accuracy && m.accuracy.maeCt !== null)
        parts.push(`Fehler letzte ${m.accuracy.days} Tage: ${m.accuracy.maeCt.toFixed(2)} ct/kWh.`);
    parts.push(blendWeightsNow
        ? `Planung nutzt: Mischung Energyforecast ${Math.round(blendWeightsNow.ef * 100)} % / Akkudoktor ${Math.round(blendWeightsNow.akk * 100)} % (nach Fehler über mehrere Wochen).`
        : `Planung nutzt: ${activeSource === "akkudoktor" ? "Akkudoktor" : "Energyforecast"}.`);
    void nowMs;
    return parts.join(" ");
}
const AKK_FROZEN_KEEP_MS = 4 * 86_400_000;
function akkEndCt(netCt, offsetCt) {
    return Math.round((netCt * exports.AKK_VAT_FACTOR + offsetCt) * 100) / 100;
}
/** Letzte Prognose je noch nicht veröffentlichter Stunde merken (für den Rückblick in der Grafik). */
function freezeAkkForecast(nowMs) {
    const f = memory.forecast;
    if (!f || memory.offsetCt === null)
        return false;
    const known = new Set(f.known.map((k) => k[0]));
    const frozen = { ...(memory.frozen ?? {}) };
    let changed = false;
    for (const h of f.hours) {
        if (known.has(h.startMs))
            continue;
        const ct = akkEndCt(h.p, memory.offsetCt);
        if (frozen[String(h.startMs)] !== ct) {
            frozen[String(h.startMs)] = ct;
            changed = true;
        }
    }
    for (const k of Object.keys(frozen)) {
        if (nowMs - Number(k) > AKK_FROZEN_KEEP_MS) {
            delete frozen[k];
            changed = true;
        }
    }
    if (changed)
        memory.frozen = frozen;
    return changed;
}
/** Viertelstunde (ms) → früher festgehaltene Akkudoktor-Prognose (ct/kWh). */
function getAkkudoktorFrozenForecast() {
    const out = new Map();
    for (const [k, ct] of Object.entries(memory.frozen ?? {})) {
        const h = Number(k);
        if (!Number.isFinite(h) || typeof ct !== "number")
            continue;
        for (let i = 0; i < 4; i++)
            out.set(h + i * 900_000, ct);
    }
    return out;
}
/** Akkudoktor-Prognose mit 80-%-Band (Endpreis ct/kWh) je Viertelstunde ab `fromMs` — für die Vergleichsgrafik. */
function getAkkudoktorForecastBand(fromMs) {
    const out = new Map();
    const f = memory.forecast;
    if (!f || memory.offsetCt === null)
        return out;
    const off = memory.offsetCt;
    for (const h of f.hours) {
        const slot = {
            ct: akkEndCt(h.p, off),
            lo: h.lo === null ? null : akkEndCt(h.lo, off),
            hi: h.hi === null ? null : akkEndCt(h.hi, off),
        };
        for (let i = 0; i < 4; i++) {
            const start = h.startMs + i * 900_000;
            if (start >= fromMs)
                out.set(start, slot);
        }
    }
    return out;
}
/** Quelle, die die Planung zuletzt gewählt hat. */
function getActivePriceForecastSource() {
    return activeSource;
}
function getAkkudoktorAccuracy() {
    return memory.accuracy;
}
/**
 * Prognose-Slots (Endpreis ct/kWh) ab `fromMs`, nur Stunden nach den veröffentlichten Preisen.
 * Leer, solange keine Prognose oder kein gelernter Aufschlag da ist.
 */
function getAkkudoktorPrice15MinSlots(fromMs) {
    const f = memory.forecast;
    if (!f || memory.offsetCt === null)
        return [];
    const out = [];
    for (const h of f.hours) {
        const price = Math.round((h.p * exports.AKK_VAT_FACTOR + memory.offsetCt) * 1000) / 1000;
        for (let i = 0; i < 4; i++) {
            const start = h.startMs + i * 900_000;
            if (start < fromMs)
                continue;
            out.push({ slotStartMs: start, priceCtPerKwh: price, origin: "forecast" });
        }
    }
    return out;
}
/**
 * Welche Prognose nutzt die Planung? Fest eingestellt oder „auto“: Akkudoktor, wenn genug Archivtage da sind
 * und der Fehler kleiner ist als der von Energyforecast (oder Energyforecast nichts liefert).
 */
function chooseForecastSource(args) {
    const acc = memory.accuracy;
    let pick;
    if (!args.akkAvailable)
        pick = "energyforecast";
    else if (args.source === "akkudoktor" || !args.efAvailable)
        pick = "akkudoktor";
    else if (args.source === "energyforecast")
        pick = "energyforecast";
    else if (acc && acc.days >= exports.AKK_AUTO_MIN_DAYS && acc.maeCt !== null && (args.efMaeCt === null || acc.maeCt < args.efMaeCt))
        pick = "akkudoktor";
    else
        pick = "energyforecast";
    activeSource = pick;
    return pick;
}
/** Nur für Tests. */
function setAkkudoktorStateForTests(c) {
    memory = { ...EMPTY, ...c };
}
function resetAkkudoktorRunState() {
    memory = { ...EMPTY };
    activeSource = "energyforecast";
    blendWeightsNow = null;
}
