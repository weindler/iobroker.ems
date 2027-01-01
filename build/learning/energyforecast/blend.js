"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BLEND_MIN_WEIGHT = exports.BLEND_MIN_DAYS = void 0;
exports.blendWeights = blendWeights;
exports.blendPriceSlots = blendPriceSlots;
exports.isGermanNationalHoliday = isGermanNationalHoliday;
exports.BLEND_MIN_DAYS = 7;
exports.BLEND_MIN_WEIGHT = 0.2;
function blendWeights(args) {
    const { efMaeCt, akkMaeCt } = args;
    if (efMaeCt === null || akkMaeCt === null || !(efMaeCt > 0) || !(akkMaeCt > 0))
        return null;
    if (args.efDays < exports.BLEND_MIN_DAYS || args.akkDays < exports.BLEND_MIN_DAYS)
        return null;
    const a = 1 / (efMaeCt * efMaeCt);
    const b = 1 / (akkMaeCt * akkMaeCt);
    let ef = a / (a + b);
    ef = Math.min(1 - exports.BLEND_MIN_WEIGHT, Math.max(exports.BLEND_MIN_WEIGHT, ef));
    return { ef: Math.round(ef * 1000) / 1000, akk: Math.round((1 - ef) * 1000) / 1000 };
}
/**
 * Veröffentlichte Preise (ohne origin "forecast") bleiben unverändert. Für Prognose-Viertelstunden, die beide Quellen
 * haben, wird gewichtet gemischt; sonst die vorhandene Quelle (Akkudoktor nur nach dem letzten veröffentlichten Preis).
 */
function blendPriceSlots(ef, akk, w) {
    const published = ef.filter((s) => s.origin !== "forecast");
    const lastPublished = published.length ? Math.max(...published.map((s) => s.slotStartMs)) : -Infinity;
    const efF = new Map(ef.filter((s) => s.origin === "forecast").map((s) => [s.slotStartMs, s.priceCtPerKwh]));
    const akkF = new Map(akk.filter((s) => s.slotStartMs > lastPublished).map((s) => [s.slotStartMs, s.priceCtPerKwh]));
    const out = [...published];
    for (const start of new Set([...efF.keys(), ...akkF.keys()])) {
        if (start <= lastPublished)
            continue;
        const e = efF.get(start);
        const k = akkF.get(start);
        const price = e !== undefined && k !== undefined ? w.ef * e + w.akk * k : (e ?? k);
        out.push({ slotStartMs: start, priceCtPerKwh: Math.round(price * 1000) / 1000, origin: "forecast" });
    }
    return out.sort((x, y) => x.slotStartMs - y.slotStartMs);
}
function easterSunday(year) {
    // Gauß/Anonymous Gregorian
    const a = year % 19, b = Math.floor(year / 100), c = year % 100;
    const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(Date.UTC(year, month - 1, day));
}
/** Bundesweite Feiertage (der Strommarkt ist deutschlandweit, regionale Feiertage bewegen den Preis kaum). */
function isGermanNationalHoliday(date) {
    const [y, m, d] = date.split("-").map(Number);
    const md = `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (["01-01", "05-01", "10-03", "12-25", "12-26"].includes(md))
        return true;
    const easter = easterSunday(y).getTime();
    const t = Date.UTC(y, m - 1, d);
    return [-2, 1, 39, 50].some((off) => t === easter + off * 86_400_000);
}
