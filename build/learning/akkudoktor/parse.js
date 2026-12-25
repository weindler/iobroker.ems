"use strict";
/**
 * Akkudoktor-Strompreisprognose (tools.akkudoktor.net/strompreis): Börsenpreis DE-LU in ct/kWh netto,
 * Stundenmittel, mit Unsicherheitsband. Zwei frei abrufbare Dateien:
 * - forecast.json: { issued, published_until, known: [[t, ct]], forecast: [[t, p, q05, q10, q25, q75, q90, q95, median]] }
 * - review.json:   { days: [{ date, actual: [24], runs: [{ lead, p: [24], lo, hi }] }] } — Archiv Prognose gegen echt.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.AKK_OFFSET_WINDOW_MS = exports.AKK_REVIEW_URL = exports.AKK_FORECAST_URL = void 0;
exports.parseAkkForecast = parseAkkForecast;
exports.akkAccuracyFromReview = akkAccuracyFromReview;
exports.learnAkkOffsetCt = learnAkkOffsetCt;
exports.AKK_FORECAST_URL = "https://tools.akkudoktor.net/strompreis/forecast.json";
exports.AKK_REVIEW_URL = "https://tools.akkudoktor.net/strompreis/review.json";
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
function parseAkkForecast(raw) {
    if (!raw || typeof raw !== "object")
        return null;
    const d = raw;
    const issuedMs = num(d.issued);
    if (issuedMs === null || !Array.isArray(d.forecast) || !Array.isArray(d.known))
        return null;
    const known = [];
    for (const k of d.known) {
        if (!Array.isArray(k))
            continue;
        const t = num(k[0]);
        const ct = num(k[1]);
        if (t !== null && ct !== null)
            known.push([t, ct]);
    }
    const hours = [];
    for (const f of d.forecast) {
        if (!Array.isArray(f))
            continue;
        const t = num(f[0]);
        const p = num(f[1]);
        if (t === null || p === null)
            continue;
        hours.push({ startMs: t, p, lo: num(f[3]), hi: num(f[6]) });
    }
    hours.sort((a, b) => a.startMs - b.startMs);
    if (hours.length === 0)
        return null;
    return { issuedMs, publishedUntilMs: num(d.published_until), known, hours };
}
/**
 * Genauigkeit aus dem Archiv. „lead 2“ bei Akkudoktor = Modelltag zwei Tage vor dem Zieltag, also am Vortag
 * abrufbar — entspricht Vorlauf 1 Tag bei Energyforecast.
 */
function akkAccuracyFromReview(raw, vatFactor, lastDays = 14, lead = 2) {
    const empty = { days: 0, maeCt: null, biasCt: null, forecastSpreadCt: null, actualSpreadCt: null };
    if (!raw || typeof raw !== "object" || !Array.isArray(raw.days))
        return empty;
    const days = raw.days.slice(-lastDays);
    let n = 0, abs = 0, bias = 0, nDays = 0, spF = 0, spA = 0;
    for (const day of days) {
        if (!day || typeof day !== "object")
            continue;
        const actual = day.actual;
        const runs = day.runs;
        if (!Array.isArray(actual) || !Array.isArray(runs))
            continue;
        const run = runs.find((r) => r && typeof r === "object" && r.lead === lead);
        if (!run || !Array.isArray(run.p))
            continue;
        const pairs = [];
        for (let h = 0; h < Math.min(actual.length, run.p.length); h++) {
            const a = num(actual[h]);
            const p = num(run.p[h]);
            if (a !== null && p !== null)
                pairs.push([p, a]);
        }
        if (pairs.length < 20)
            continue;
        nDays++;
        for (const [p, a] of pairs) {
            n++;
            abs += Math.abs(p - a);
            bias += p - a;
        }
        spF += Math.max(...pairs.map(([p]) => p)) - Math.min(...pairs.map(([p]) => p));
        spA += Math.max(...pairs.map(([, a]) => a)) - Math.min(...pairs.map(([, a]) => a));
    }
    if (n === 0)
        return empty;
    const r2 = (v) => Math.round(v * 100) / 100;
    return {
        days: nDays,
        maeCt: r2((abs / n) * vatFactor),
        biasCt: r2((bias / n) * vatFactor),
        forecastSpreadCt: r2((spF / nDays) * vatFactor),
        actualSpreadCt: r2((spA / nDays) * vatFactor),
    };
}
/**
 * Gelernter Aufschlag: Tibber-Endpreis = Börse × MwSt + Aufschlag. Aus Stunden, für die sowohl der
 * Börsenpreis (Akkudoktor „known“) als auch alle vier Tibber-Viertelstunden bekannt sind; Median.
 */
/** Aufschlag nur aus den neuesten 24 Stunden lernen. */
exports.AKK_OFFSET_WINDOW_MS = 24 * 3_600_000;
function learnAkkOffsetCt(known, tibber, vatFactor) {
    const diffs = [];
    // Nur die neuesten 24 Stunden mit Tibber-Preis: Ändern sich Netzentgelte, Umlagen oder Steuern
    // (z. B. 1. Januar), gilt der neue Aufschlag sofort und wird nicht mit dem alten gemischt.
    const paired = known.filter(([t]) => [0, 1, 2, 3].every((i) => tibber.has(t + i * 900_000)));
    const newest = paired.length ? Math.max(...paired.map(([t]) => t)) : 0;
    const recent = paired.filter(([t]) => t > newest - exports.AKK_OFFSET_WINDOW_MS);
    for (const [t, spot] of recent) {
        const q = [0, 1, 2, 3].map((i) => tibber.get(t + i * 900_000));
        if (q.some((v) => v === undefined))
            continue;
        const avg = q.reduce((a, b) => a + b, 0) / 4;
        diffs.push(avg - spot * vatFactor);
    }
    if (diffs.length < 6)
        return { offsetCt: null, pairs: diffs.length };
    diffs.sort((a, b) => a - b);
    const mid = Math.floor(diffs.length / 2);
    const med = diffs.length % 2 ? diffs[mid] : (diffs[mid - 1] + diffs[mid]) / 2;
    return { offsetCt: Math.round(med * 1000) / 1000, pairs: diffs.length };
}
