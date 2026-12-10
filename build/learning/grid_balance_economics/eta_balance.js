"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REGRESSION_MIN_X_SPREAD_KWH = exports.REGRESSION_MIN_R2 = exports.REGRESSION_MIN_DAYS = exports.BALANCE_MIN_SOC_COVERAGE = exports.BALANCE_MIN_DISCHARGED_KWH = exports.BALANCE_MIN_CHARGED_KWH = exports.BALANCE_MIN_DAYS = void 0;
exports.regressBalance = regressBalance;
exports.etaFromBalance = etaFromBalance;
/**
 * Wirkungsgrad aus der Gesamtbilanz mehrerer zusammenhängender Tage:
 *
 *   η = entladene Energie / (geladene Energie − Zunahme des Speicherinhalts)
 *
 * Tagesweise Lade→Entlade-Sitzungen taugen dafür nicht: abends/nachts wird nach Mitternacht
 * entladen, was zu einem anderen Tag gehört. Die Bilanz über mehrere Tage umgeht das, weil
 * der Speicherinhalt am Anfang und Ende über den Ladestand (SOC) berücksichtigt wird.
 */
const constants_1 = require("./constants");
exports.BALANCE_MIN_DAYS = 4;
exports.BALANCE_MIN_CHARGED_KWH = 12;
exports.BALANCE_MIN_DISCHARGED_KWH = 8;
exports.BALANCE_MIN_SOC_COVERAGE = 0.5;
/** Regression Entladung = η·Basis − Standby: mindestens so viele Tage, so viel Streuung und so gute Passung. */
exports.REGRESSION_MIN_DAYS = 10;
exports.REGRESSION_MIN_R2 = 0.6;
exports.REGRESSION_MIN_X_SPREAD_KWH = 2;
/**
 * Trennt den Zyklus-Wirkungsgrad vom festen Eigenverbrauch: y = η·x − s je Tag, mit
 * x = geladen − Zunahme des Speicherinhalts, y = entladen. Der Eigenverbrauch (Standby, Wechselrichter-Leerlauf)
 * fällt auch ohne Laden an und gehört nicht zu den Grenzkosten einer zusätzlich geladenen kWh.
 */
function regressBalance(points) {
    const n = points.length;
    if (n < exports.REGRESSION_MIN_DAYS)
        return null;
    const mx = points.reduce((a, p) => a + p.x, 0) / n;
    const my = points.reduce((a, p) => a + p.y, 0) / n;
    let sxx = 0, sxy = 0, syy = 0;
    for (const p of points) {
        sxx += (p.x - mx) ** 2;
        sxy += (p.x - mx) * (p.y - my);
        syy += (p.y - my) ** 2;
    }
    if (sxx <= 0 || syy <= 0)
        return null;
    const spread = Math.max(...points.map((p) => p.x)) - Math.min(...points.map((p) => p.x));
    if (spread < exports.REGRESSION_MIN_X_SPREAD_KWH)
        return null;
    const slope = sxy / sxx;
    const intercept = my - slope * mx;
    const r2 = (sxy * sxy) / (sxx * syy);
    return { slope, standbyKwhPerDay: -intercept, r2 };
}
function nextKey(key) {
    return new Date(Date.parse(`${key}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}
function none(reasonDe, days = 0) {
    return { eta: null, days, chargedKwh: 0, dischargedKwh: 0, storedChangeKwh: 0, reasonDe };
}
/** Längste zusammenhängende, vollständige Tagesfolge, die am neuesten Tag endet. */
function etaFromBalance(allDays, capacityKwh) {
    if (capacityKwh === null || !(capacityKwh > 0))
        return none("Batteriekapazität fehlt — keine Bilanz möglich.");
    const sorted = allDays.slice().sort((a, b) => a.dateKey.localeCompare(b.dateKey));
    const usable = (d) => d.chargedKwh !== null &&
        d.dischargedKwh !== null &&
        d.socFirstPct !== null &&
        d.socLastPct !== null &&
        d.socCoverage >= exports.BALANCE_MIN_SOC_COVERAGE;
    const run = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
        const d = sorted[i];
        if (!usable(d))
            break;
        const later = run[0];
        if (later && nextKey(d.dateKey) !== later.dateKey)
            break;
        run.unshift(d);
    }
    if (run.length < exports.BALANCE_MIN_DAYS) {
        return none(`Bilanz: erst ${run.length} lückenlose Tage mit Batteriedaten (mind. ${exports.BALANCE_MIN_DAYS}).`, run.length);
    }
    const charged = run.reduce((s, d) => s + (d.chargedKwh ?? 0), 0);
    const discharged = run.reduce((s, d) => s + (d.dischargedKwh ?? 0), 0);
    const storedChange = ((run[run.length - 1].socLastPct - run[0].socFirstPct) / 100) * capacityKwh;
    const base = charged - storedChange;
    if (charged < exports.BALANCE_MIN_CHARGED_KWH || discharged < exports.BALANCE_MIN_DISCHARGED_KWH || base < exports.BALANCE_MIN_DISCHARGED_KWH) {
        return { ...none(`Bilanz: zu wenig Energie (${charged.toFixed(1)} kWh geladen, ${discharged.toFixed(1)} kWh entladen).`, run.length), chargedKwh: charged, dischargedKwh: discharged, storedChangeKwh: storedChange };
    }
    const eta = discharged / base;
    const r = { days: run.length, chargedKwh: charged, dischargedKwh: discharged, storedChangeKwh: storedChange };
    const reg = regressBalance(run.map((d) => ({
        x: (d.chargedKwh ?? 0) - (((d.socLastPct ?? 0) - (d.socFirstPct ?? 0)) / 100) * capacityKwh,
        y: d.dischargedKwh ?? 0,
    })));
    if (reg &&
        reg.r2 >= exports.REGRESSION_MIN_R2 &&
        reg.slope >= constants_1.ETA_PLAUSIBLE_MIN &&
        reg.slope <= 1 &&
        reg.standbyKwhPerDay >= 0) {
        const etaM = Math.round(reg.slope * 1000) / 1000;
        return {
            ...r,
            eta: etaM,
            etaTotal: Number.isFinite(eta) ? Math.round(eta * 1000) / 1000 : null,
            standbyKwhPerDay: Math.round(reg.standbyKwhPerDay * 100) / 100,
            reasonDe: `Zyklus-Wirkungsgrad ${(etaM * 100).toFixed(0)} % aus ${run.length} Tagen (Regression, Passung ${(reg.r2 * 100).toFixed(0)} %); fester Eigenverbrauch ${reg.standbyKwhPerDay.toFixed(2)} kWh/Tag. Gesamtbilanz inkl. Eigenverbrauch: ${discharged.toFixed(1)} kWh entladen bei ${charged.toFixed(1)} kWh geladen (Speicherinhalt ${storedChange >= 0 ? "+" : ""}${storedChange.toFixed(1)} kWh) = ${(eta * 100).toFixed(0)} %.`,
        };
    }
    if (!Number.isFinite(eta) || eta < constants_1.ETA_PLAUSIBLE_MIN || eta > constants_1.ETA_PLAUSIBLE_MAX) {
        return { ...r, eta: null, reasonDe: `Bilanz ${run.length} Tage ergab ${(eta * 100).toFixed(0)} % — unplausibel, verworfen.` };
    }
    const regNote = !reg
        ? `Regression nicht möglich (${run.length} Tage, mind. ${exports.REGRESSION_MIN_DAYS} und genug Streuung der Ladung nötig).`
        : `Regression verworfen (η ${(reg.slope * 100).toFixed(0)} %, Eigenverbrauch ${reg.standbyKwhPerDay.toFixed(2)} kWh/Tag, Passung ${(reg.r2 * 100).toFixed(0)} %; verlangt Passung ≥ ${Math.round(exports.REGRESSION_MIN_R2 * 100)} %, η ${Math.round(constants_1.ETA_PLAUSIBLE_MIN * 100)}–100 %, Eigenverbrauch ≥ 0).`;
    return {
        ...r,
        eta: Math.round(eta * 1000) / 1000,
        reasonDe: `Aus der Gesamtbilanz der letzten ${run.length} Tage: ${discharged.toFixed(1)} kWh entladen bei ${charged.toFixed(1)} kWh geladen (Speicherinhalt ${storedChange >= 0 ? "+" : ""}${storedChange.toFixed(1)} kWh). ${regNote}`,
    };
}
