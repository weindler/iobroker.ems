"use strict";
/**
 * Zweite PV-Rohquelle (Standard: BrightSky `solar_estimate`) neben dem Hauptforecast (z. B. Solcast
 * über pvforecast). Zwei Aufgaben, beide ohne Geräte-Writes:
 *
 * 1. Vergleich: Die Alt-Quelle wird einmal pro Tag zur Freeze-Zeit eingefroren und in
 *    pv_bias_daily_v1.json neben Hauptforecast und Ist abgelegt → Trefferquote je Quelle.
 * 2. Guard: Liegt der korrigierte Hauptforecast deutlich über der Alt-Quelle und ist das
 *    Bias-Modell schwach belegt, rechnet die Planung mit dem niedrigeren Wert (Reserve-sicher).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.BLEND_MIN_PAIRED_DAYS = exports.ALT_COMPARE_MAX_DAYS = exports.ALT_GUARD_WEAK_SAMPLE_DAYS_14D = exports.ALT_GUARD_WEAK_CONFIDENCE_PCT = exports.ALT_GUARD_MIN_FACTOR = exports.ALT_GUARD_RATIO = exports.DEFAULT_ALT_TOMORROW_STATE = exports.DEFAULT_ALT_TODAY_STATE = void 0;
exports.altSourceConfigFromAdapter = altSourceConfigFromAdapter;
exports.altTodayForGuard = altTodayForGuard;
exports.modelIsWeak = modelIsWeak;
exports.applyAltSourceGuard = applyAltSourceGuard;
exports.buildSourceCompare = buildSourceCompare;
exports.blendSources = blendSources;
exports.pvSourceLabel = pvSourceLabel;
exports.pvBlendStatusDe = pvBlendStatusDe;
exports.DEFAULT_ALT_TODAY_STATE = "brightsky.0.daily.00.solar_estimate";
exports.DEFAULT_ALT_TOMORROW_STATE = "brightsky.0.daily.01.solar_estimate";
/** Guard greift ab diesem Verhältnis korrigierter Hauptforecast / Alt-Quelle. */
exports.ALT_GUARD_RATIO = 1.25;
/**
 * Guard senkt höchstens auf diesen Anteil des Hauptforecasts ab. Liegt die Zweitquelle noch tiefer,
 * gilt sie als Ausreißer (Fall 14.12.: BrightSky 0,146 kWh, Hauptforecast 1,83 kWh, Ist 1,74 kWh).
 */
exports.ALT_GUARD_MIN_FACTOR = 0.5;
/** Modell gilt als schwach belegt unterhalb dieser Confidence oder bei weniger gültigen 14d-Tagen. */
exports.ALT_GUARD_WEAK_CONFIDENCE_PCT = 60;
exports.ALT_GUARD_WEAK_SAMPLE_DAYS_14D = 5;
/** Anzahl Tage im Vergleichs-JSON. */
exports.ALT_COMPARE_MAX_DAYS = 21;
function strField(c, key) {
    const v = c[key];
    return typeof v === "string" ? v.trim() : "";
}
function altSourceConfigFromAdapter(config) {
    const c = config && typeof config === "object" ? config : {};
    const g = c.learning_pv_alt_guard_enabled;
    const guardEnabled = typeof g === "boolean" ? g : typeof g === "string" ? !["false", "0", "off"].includes(g.trim().toLowerCase()) : true;
    return {
        todayStateId: strField(c, "learning_pv_alt_today_state") || exports.DEFAULT_ALT_TODAY_STATE,
        tomorrowStateId: strField(c, "learning_pv_alt_tomorrow_state") || exports.DEFAULT_ALT_TOMORROW_STATE,
        guardEnabled,
    };
}
/**
 * Alt-Quelle für "heute" im Guard: nur der zur Freeze-Zeit eingefrorene Wert. Der Live-Tageswert
 * (z. B. BrightSky daily.00) schrumpft im Tagesverlauf auf den Rest des Tages und ist ungeeignet.
 */
function altTodayForGuard(persist, dateKey) {
    const v = persist?.days?.[dateKey]?.altForecastKwh;
    return v !== undefined && v !== null && Number.isFinite(v) && v > 0 ? v : null;
}
function validPos(n) {
    return n !== null && Number.isFinite(n) && n > 0;
}
function modelIsWeak(confidencePct, sampleDays14d) {
    return confidencePct < exports.ALT_GUARD_WEAK_CONFIDENCE_PCT || sampleDays14d < exports.ALT_GUARD_WEAK_SAMPLE_DAYS_14D;
}
function guardOne(corrected, alt, weak) {
    if (!weak || !validPos(corrected) || !validPos(alt))
        return { value: corrected, active: false };
    if (corrected > alt * exports.ALT_GUARD_RATIO) {
        const floored = Math.max(alt, corrected * exports.ALT_GUARD_MIN_FACTOR);
        return { value: Math.round(floored * 1000) / 1000, active: true };
    }
    return { value: corrected, active: false };
}
function applyAltSourceGuard(input) {
    const weak = modelIsWeak(input.confidencePct, input.sampleDays14d);
    const t = guardOne(input.correctedTodayKwh, input.altTodayKwh, weak);
    const m = guardOne(input.correctedTomorrowKwh, input.altTomorrowKwh, weak);
    let reasonDe = "Kein Guard nötig.";
    if (t.active || m.active) {
        const parts = [];
        if (t.active)
            parts.push(`heute ${input.correctedTodayKwh} → ${t.value} kWh`);
        if (m.active)
            parts.push(`morgen ${input.correctedTomorrowKwh} → ${m.value} kWh`);
        reasonDe = `Zweitquelle deutlich niedriger, Bias-Modell schwach belegt: ${parts.join(", ")} (niedrigerer Wert, höchstens auf die Hälfte abgesenkt).`;
    }
    else if (!weak) {
        reasonDe = "Bias-Modell ausreichend belegt — Guard aus.";
    }
    return {
        correctedTodayKwh: t.value,
        correctedTomorrowKwh: m.value,
        guardToday: t.active,
        guardTomorrow: m.active,
        reasonDe,
    };
}
function buildSourceCompare(persist, maxDays = exports.ALT_COMPARE_MAX_DAYS) {
    const rows = Object.values(persist?.days ?? {})
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-maxDays)
        .map((r) => ({
        date: r.date,
        main: r.forecastKwh ?? null,
        alt: r.altForecastKwh ?? null,
        actual: r.actualKwh ?? null,
    }));
    const paired = rows.filter((r) => validPos(r.main) && validPos(r.alt) && validPos(r.actual));
    const stat = (pick) => {
        if (!paired.length)
            return { mape: null, bias: null };
        let ape = 0;
        let sumF = 0;
        let sumA = 0;
        for (const r of paired) {
            const f = pick(r);
            const a = r.actual;
            ape += Math.abs(f - a) / a;
            sumF += f;
            sumA += a;
        }
        return {
            mape: Math.round((ape / paired.length) * 1000) / 10,
            // Bias = Forecast gegen Ist (positiv = Forecast zu hoch)
            bias: Math.round(((sumF - sumA) / sumA) * 1000) / 10,
        };
    };
    const m = stat((r) => r.main);
    const a = stat((r) => r.alt);
    return {
        days: rows,
        pairedDays: paired.length,
        mainMapePct: m.mape,
        altMapePct: a.mape,
        mainBiasPct: m.bias,
        altBiasPct: a.bias,
    };
}
/** Mindestzahl gemeinsamer Tage, ab der beide Quellen nach ihrem Fehler gemischt werden. */
exports.BLEND_MIN_PAIRED_DAYS = 7;
/**
 * Hauptquelle (bias-korrigiert) und Zweitquelle (um ihren eigenen gemessenen Fehler korrigiert) nach dem
 * mittleren Fehler der letzten Wochen mischen: Die Quelle, die zuletzt genauer war, zählt mehr.
 * Ersetzt die frühere „Bremse“, die bei schwachem Modell immer den niedrigeren Wert nahm — bei dir lagen
 * beide Quellen meist zu niedrig, die Bremse drückte die Planung zusätzlich nach unten (1.1.2027: 7,9 → 6,2, Ist 13).
 */
function blendSources(input) {
    const { correctedMainKwh: main, altKwh: alt, compare: c } = input;
    if (!validPos(main))
        return { valueKwh: main, active: false, weightAlt: 0, reasonDe: "Keine Hauptprognose." };
    if (!validPos(alt) || c.pairedDays < exports.BLEND_MIN_PAIRED_DAYS || c.mainMapePct === null || c.altMapePct === null) {
        return { valueKwh: main, active: false, weightAlt: 0, reasonDe: `Zu wenig Vergleichstage (${c.pairedDays}) — nur Hauptquelle.` };
    }
    const bias = Math.max(-60, Math.min(150, c.altBiasPct ?? 0));
    const altCorr = alt / (1 + bias / 100);
    const em = Math.max(5, c.mainMapePct);
    const ea = Math.max(5, c.altMapePct);
    // Gewicht ~ 1/Fehler²: deutlich genauere Quelle dominiert, gleich gute werden halbiert.
    const wA = (1 / (ea * ea)) / (1 / (em * em) + 1 / (ea * ea));
    const v = Math.round(((1 - wA) * main + wA * altCorr) * 1000) / 1000;
    return {
        valueKwh: v,
        active: true,
        weightAlt: Math.round(wA * 100) / 100,
        reasonDe: `Gemischt nach Fehler der letzten ${c.pairedDays} Tage (Haupt ${em} %, Zweit ${ea} %): ${main.toFixed(2)} und ${altCorr.toFixed(2)} kWh → ${v.toFixed(2)} kWh.`,
    };
}
/** Anzeigename einer Prognosequelle aus ihrer State-ID (für den VIS-Text). */
function pvSourceLabel(stateId, fallback) {
    const id = (stateId ?? "").toLowerCase();
    if (id.includes("brightsky"))
        return "Bright Sky";
    if (id.includes("solcast"))
        return "Solcast";
    if (id.includes("pvforecast"))
        return "Solcast";
    if (id.includes("forecastsolar") || id.includes("forecast_solar"))
        return "Forecast.Solar";
    return fallback;
}
/** Kurzer Klartext für die Betriebsseite. */
function pvBlendStatusDe(args) {
    const f = (v) => (v === null ? "—" : v.toFixed(1).replace(".", ","));
    const wa = Math.round(args.weightAlt * 100);
    return `Wetterdienste gemischt (${args.mainLabel} ${100 - wa} %, ${args.altLabel} ${wa} %, nach ihrem Fehler der letzten ${args.pairedDays} Tage): heute ${f(args.todayKwh)} kWh, morgen ${f(args.tomorrowKwh)} kWh. Tagsüber wird „heute“ mit der Messung nachkorrigiert.`;
}
