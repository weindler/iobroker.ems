"use strict";
/**
 * Tagesbericht-Daten (rein, ohne I/O): Haus gestern und Autoladung für gestern, Woche, Monat
 * und Jahr. Alle Zeiträume enden mit dem gestrigen Tag (vollständige Tage); am Montag ist die
 * Woche also die Vorwoche, am Monatsersten der Vormonat.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.weekStartKey = weekStartKey;
exports.evPeriod = evPeriod;
exports.buildStatisticsReport = buildStatisticsReport;
function addDays(dateKey, delta) {
    const d = new Date(`${dateKey}T12:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
}
/** Montag der Woche, in der dateKey liegt. */
function weekStartKey(dateKey) {
    const dow = new Date(`${dateKey}T12:00:00.000Z`).getUTCDay(); // 0 = So
    return addDays(dateKey, -((dow + 6) % 7));
}
const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;
function evDay(day) {
    if (!day)
        return { kwh: 0, pv: 0, cost: 0 };
    const mob = day.mobility;
    const legacy = (mob.homePvKwh ?? 0) + (mob.homeGridKwh ?? 0);
    const kwh = day.energy?.evChargedKwh != null && day.energy.evChargedKwh > 0 ? day.energy.evChargedKwh : legacy;
    if (!(kwh > 0))
        return { kwh: 0, pv: 0, cost: 0 };
    const pvRaw = day.energy?.evPvKwh ?? mob.homePvKwh ?? 0;
    const pv = Math.min(kwh, Math.max(0, pvRaw));
    let cost = null;
    if (mob.provisionalCostEur != null && Number.isFinite(mob.provisionalCostEur))
        cost = mob.provisionalCostEur;
    else if (mob.homePvCostEur != null || mob.homeGridCostEur != null)
        cost = (mob.homePvCostEur ?? 0) + (mob.homeGridCostEur ?? 0);
    return { kwh, pv, cost };
}
function evPeriod(days, fromKey, toKey) {
    let kwh = 0;
    let pv = 0;
    let cost = 0;
    let missing = false;
    for (let k = fromKey; k <= toKey; k = addDays(k, 1)) {
        const d = evDay(days[k]);
        if (!(d.kwh > 0))
            continue;
        kwh += d.kwh;
        pv += d.pv;
        if (d.cost == null)
            missing = true;
        else
            cost += d.cost;
    }
    const costEur = missing ? null : r2(cost);
    return {
        fromKey,
        toKey,
        kwh: r3(kwh),
        pvKwh: r3(pv),
        gridKwh: r3(Math.max(0, kwh - pv)),
        costEur,
        avgCt: costEur != null && kwh > 0 ? Math.round((costEur / kwh) * 1000) / 10 : null,
    };
}
function buildStatisticsReport(days, todayKey) {
    const y = addDays(todayKey, -1);
    const day = days[y];
    const e = day?.energy ?? null;
    const h = day?.home ?? null;
    return {
        yesterdayKey: y,
        home: {
            pvKwh: e?.pvGenerationKwh ?? null,
            houseKwh: e?.houseConsumptionKwh ?? null,
            gridImportKwh: h?.gridImportKwh ?? e?.gridImportKwh ?? null,
            gridImportEur: h?.dynamicCostEur ?? null,
            gridExportKwh: h?.gridExportKwh ?? e?.gridExportKwh ?? null,
            feedInEur: h?.feedInCreditEur ?? null,
            selfConsumptionPct: e?.selfConsumptionPct ?? null,
            autonomyPct: e?.autonomyPct ?? null,
        },
        ev: {
            yesterday: evPeriod(days, y, y),
            week: evPeriod(days, weekStartKey(y), y),
            month: evPeriod(days, `${y.slice(0, 7)}-01`, y),
            year: evPeriod(days, `${y.slice(0, 4)}-01-01`, y),
        },
    };
}
