"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EVCC_OUTPUT_INITIAL = exports.EVCC_MODE_KEEPALIVE_MS = void 0;
exports.decideEvccBatteryMode = decideEvccBatteryMode;
exports.planEvccOutputStep = planEvccOutputStep;
exports.resolveEvccSelectValue = resolveEvccSelectValue;
exports.evccSelectValueForMode = evccSelectValueForMode;
exports.evccSelectOptionsFromObject = evccSelectOptionsFromObject;
exports.isEvccLiveOwned = isEvccLiveOwned;
exports.__resetEvccLiveOwnedForTest = __resetEvccLiveOwnedForTest;
exports.releaseEvccBatteryModeIfOwned = releaseEvccBatteryModeIfOwned;
exports.writeEvccBatteryMode = writeEvccBatteryMode;
const device_write_1 = require("../../device_write");
/** Erneuerung deutlich unter dem 60-s-Auto-Reset von evcc. */
exports.EVCC_MODE_KEEPALIVE_MS = 25_000;
function decideEvccBatteryMode(input) {
    if (input.externalAuthority) {
        return { mode: null, reasonDe: "evcc/Tibber steuert die Batterie selbst — EMS schreibt nichts." };
    }
    const action = input.intent.action;
    if (action === "grid_charge" || (action === "charge" && input.intent.energySource === "grid")) {
        const target = input.intent.targetSocPct ?? null;
        const soc = input.socPct ?? null;
        if (target != null && soc != null) {
            // Ziel-SOC einhalten: bei Erreichen stoppen, Neustart erst 2 Prozentpunkte darunter (kein Flattern).
            if (soc >= target || (!input.currentlyCharging && soc > target - 2)) {
                return { mode: null, reasonDe: `Ladeziel ${Math.round(target)} % erreicht (Batterie ${Math.round(soc)} %) — evcc-Modus „normal“.` };
            }
        }
        return { mode: "charge", reasonDe: "Geplantes Netzladen — evcc-Modus „laden“." };
    }
    if (action === "hold" || action === "protect_reserve") {
        return { mode: "hold", reasonDe: "Batterie soll gehalten werden — evcc-Modus „halten“." };
    }
    return { mode: null, reasonDe: "Normalbetrieb — EMS schreibt nichts, evcc und Batterie laufen im Eigenverbrauch." };
}
exports.EVCC_OUTPUT_INITIAL = { lastWrittenMode: null, lastWriteMs: 0 };
/** Reine Ablaufentscheidung: Änderung sofort, gleicher Modus nur als Keepalive, Freigabe einmalig explizit. */
function planEvccOutputStep(desired, state, nowMs) {
    if (desired === null) {
        if (state.lastWrittenMode !== null && state.lastWrittenMode !== "normal") {
            return { write: "normal", next: { lastWrittenMode: "normal", lastWriteMs: nowMs } };
        }
        return { write: null, next: state };
    }
    if (state.lastWrittenMode !== desired || nowMs - state.lastWriteMs >= exports.EVCC_MODE_KEEPALIVE_MS) {
        return { write: desired, next: { lastWrittenMode: desired, lastWriteMs: nowMs } };
    }
    return { write: null, next: state };
}
/**
 * Wert, der tatsächlich an den evcc-Select geschrieben wird. Die Freigabe („normal“) hebt die externe
 * Vorgabe auf; ein stehengebliebenes „normal“ kann dem Optimizer Batteriesteuerung und Netzladen sperren.
 * Namen je nach ha-evcc-Version: neu `evccunknown` / `holddischarge` (evcc ≥ 0.320), alt `unknown` / `hold`.
 * Sind die Optionen des Selects bekannt, gilt der erste passende Name; sonst der neue.
 */
function resolveEvccSelectValue(mode, options) {
    const candidates = {
        normal: ["evccunknown", "unknown"],
        hold: ["holddischarge", "hold"],
        charge: ["charge"],
    };
    const list = candidates[mode];
    if (options && options.length > 0) {
        const lower = options.map((o) => o.toLowerCase());
        const hit = list.find((c) => lower.includes(c));
        if (hit)
            return hit;
    }
    return list[0];
}
/** Rückwärtskompatibel (Tests/Altaufrufer): ohne bekannte Optionen gelten die neuen Namen. */
function evccSelectValueForMode(mode) {
    return resolveEvccSelectValue(mode, null);
}
/** Optionen eines Selects aus dem ioBroker-Objekt (common.states) lesen; null = unbekannt. */
function evccSelectOptionsFromObject(obj) {
    const states = obj?.common?.states;
    if (!states)
        return null;
    const out = [];
    if (Array.isArray(states)) {
        for (const v of states)
            if (typeof v === "string")
                out.push(v);
    }
    else if (typeof states === "object") {
        for (const [k, v] of Object.entries(states)) {
            out.push(k);
            if (typeof v === "string")
                out.push(v);
        }
    }
    else if (typeof states === "string") {
        out.push(...states.split(/[;,]/).map((x) => x.split(":")[0].trim()));
    }
    return out.length > 0 ? out : null;
}
/**
 * Hat EMS gerade real (live) einen Nicht-Normal-Modus an evcc geschrieben? Nur dann ist eine
 * Freigabe nötig — in Trockenlauf-Zeiten wurde nie etwas geschrieben.
 */
let evccLiveOwned = false;
function isEvccLiveOwned() {
    return evccLiveOwned;
}
function __resetEvccLiveOwnedForTest() {
    evccLiveOwned = false;
}
/**
 * Erzwungene Freigabe („unknown“) außerhalb des regulären Ablaufs: Adapter-Stopp, Live → Dryrun/Aus,
 * Failsafe. Schreibt nur, wenn EMS zuvor real einen Modus gesetzt hat.
 */
async function releaseEvccBatteryModeIfOwned(host, stateId, reason) {
    if (!evccLiveOwned || !stateId.trim())
        return false;
    const r = await writeEvccBatteryMode(host, { stateId, mode: "normal", live: true, reason });
    return r.written;
}
async function writeEvccBatteryMode(host, params) {
    if (!params.stateId.trim())
        return { written: false, simulated: false, rejectCode: "missing_mapping" };
    if (!params.live) {
        host.log.debug(`battery evcc dryrun would_write ${params.mode} → ${params.stateId} (${params.reason})`);
        return { written: false, simulated: true, rejectCode: null };
    }
    try {
        let options = null;
        try {
            const getObj = host
                .getForeignObjectAsync;
            if (typeof getObj === "function") {
                options = evccSelectOptionsFromObject(await getObj.call(host, params.stateId));
            }
        }
        catch {
            options = null;
        }
        const value = resolveEvccSelectValue(params.mode, options);
        // force: der Modus ist kurzlebig; der gelesene Zustand kann nach dem Auto-Reset veraltet sein.
        const r = await (0, device_write_1.writeForeignIfChanged)(host, {
            stateId: params.stateId,
            value,
            reason: `battery evcc mode: ${params.reason}`,
            force: true,
        });
        if (r.blocked)
            return { written: false, simulated: false, rejectCode: r.blockReason ?? "blocked" };
        if (r.written)
            evccLiveOwned = params.mode !== "normal";
        return { written: r.written, simulated: false, rejectCode: null };
    }
    catch (e) {
        host.log.warn(`battery evcc mode write failed ${params.stateId}: ${String(e)}`);
        return { written: false, simulated: false, rejectCode: "write_failed" };
    }
}
