"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const parse_1 = require("./parse");
const run_1 = require("./run");
const run_2 = require("../energyforecast/run");
const H = 3_600_000;
const T0 = Date.parse("2026-12-23T23:00:00.000Z"); // 24.12. 00:00 Ortszeit
/** Ausschnitt aus der echten forecast.json vom 23.12.2026. */
const forecastJson = {
    demo: false,
    issued: Date.parse("2026-12-23T07:00:00Z"),
    generated_at: Date.parse("2026-12-23T07:00:00Z"),
    published_until: T0,
    unit: "ct/kWh",
    known: [
        [T0 - 3 * H, 9.23],
        [T0 - 2 * H, 8.18],
        [T0 - 1 * H, 5],
    ],
    forecast: [
        [T0, 3.46, null, 0.92, 2.31, 6.33, 8.28, null, 4.38],
        [T0 + H, 3.36, null, 0.41, 2.15, 6.1, 7.93, null, 4.31],
        [T0 + 2 * H, 3.12, null, 0.46, 1.84, 6.14, 7.88, null, 4.3],
        [T0 + 3 * H, 2.61, null, -0.15, 1.29, 5.25, 7.57, null, 3.92],
        [T0 + 4 * H, 2.54, null, -0.67, 1.04, 5.25, 7.57, null, 3.25],
    ],
};
/** Tibber-Endpreis = (Börse + 12,847) × 1,19 — dein Tarif. */
const tibber = (spot) => (spot + 12.847) * 1.19;
function tibberMap(known) {
    const m = new Map();
    for (const [t, spot] of known)
        for (let i = 0; i < 4; i++)
            m.set(t + i * 900_000, tibber(spot));
    return m;
}
(0, node_test_1.describe)("Akkudoktor-Preisprognose", () => {
    (0, node_test_1.beforeEach)(() => {
        (0, run_1.resetAkkudoktorRunState)();
        (0, run_2.resetEnergyforecastRunState)();
    });
    (0, node_test_1.it)("liest forecast.json (Mittelwert und 80-%-Band)", () => {
        const f = (0, parse_1.parseAkkForecast)(forecastJson);
        strict_1.default.equal(f.hours.length, 5);
        strict_1.default.equal(f.hours[0].p, 3.46);
        strict_1.default.equal(f.hours[0].lo, 0.92);
        strict_1.default.equal(f.hours[0].hi, 8.28);
        strict_1.default.equal(f.known.length, 3);
        strict_1.default.equal((0, parse_1.parseAkkForecast)({ foo: 1 }), null);
    });
    (0, node_test_1.it)("lernt den Tibber-Aufschlag aus echten Preisen (dein Tarif: 12,847 × 1,19 = 15,29 ct)", () => {
        const known = Array.from({ length: 8 }, (_, i) => [T0 - (8 - i) * H, 5 + i * 2]);
        const r = (0, parse_1.learnAkkOffsetCt)(known, tibberMap(known), run_1.AKK_VAT_FACTOR);
        strict_1.default.ok(Math.abs(r.offsetCt - 15.288) < 0.01, String(r.offsetCt));
        strict_1.default.equal(r.pairs, 8);
        strict_1.default.equal((0, parse_1.learnAkkOffsetCt)(known.slice(0, 3), tibberMap(known), run_1.AKK_VAT_FACTOR).offsetCt, null, "zu wenige Stunden");
    });
    (0, node_test_1.it)("Neujahr: Aufschlag springt von 15,285 auf 17,372 ct — gilt sofort, nicht gemischt", () => {
        // 31.12. (alter Aufschlag) und 1.1. (neuer, Tibber-Mail vom 24.12.) je 24 Stunden
        const m = new Map();
        const known = [];
        const newYear = Date.parse("2026-12-31T23:00:00Z");
        for (let h = -24; h < 24; h++) {
            const t = newYear + h * H, spot = 8 + (h % 5);
            known.push([t, spot]);
            const offset = h < 0 ? 15.285 : 17.372;
            for (let i = 0; i < 4; i++)
                m.set(t + i * 900_000, spot * run_1.AKK_VAT_FACTOR + offset);
        }
        const r = (0, parse_1.learnAkkOffsetCt)(known, m, run_1.AKK_VAT_FACTOR);
        strict_1.default.ok(Math.abs(r.offsetCt - 17.372) < 0.01, `gelernt ${r.offsetCt}`);
        // Am 31.12. mittags (1.1. noch nicht veröffentlicht) gilt noch der alte Aufschlag
        const before = new Map([...m].filter(([t]) => t < newYear));
        strict_1.default.ok(Math.abs((0, parse_1.learnAkkOffsetCt)(known, before, run_1.AKK_VAT_FACTOR).offsetCt - 15.285) < 0.01);
    });
    (0, node_test_1.it)("Fall 24.12.: Nacht 2,5–3,5 ct Börse ergibt etwa 18 ct Endpreis wie bei Tibber", () => {
        (0, run_1.setAkkudoktorStateForTests)({ forecast: (0, parse_1.parseAkkForecast)(forecastJson), offsetCt: 15.288, forecastAtMs: 1 });
        const slots = (0, run_1.getAkkudoktorPrice15MinSlots)(T0);
        strict_1.default.equal(slots.length, 20, "5 Stunden × 4 Viertelstunden");
        strict_1.default.ok(slots.every((s) => s.origin === "forecast"));
        const at4 = slots.find((s) => s.slotStartMs === T0 + 4 * H);
        strict_1.default.ok(Math.abs(at4.priceCtPerKwh - 18.31) < 0.05, String(at4.priceCtPerKwh));
    });
    (0, node_test_1.it)("ohne gelernten Aufschlag keine Akkudoktor-Preise", () => {
        (0, run_1.setAkkudoktorStateForTests)({ forecast: (0, parse_1.parseAkkForecast)(forecastJson), offsetCt: null, forecastAtMs: 1 });
        strict_1.default.deepEqual((0, run_1.getAkkudoktorPrice15MinSlots)(T0), []);
    });
    (0, node_test_1.it)("Genauigkeit aus dem Archiv (brutto, Vorlauf 1 Tag = lead 2)", () => {
        const day = (date, off) => ({
            date,
            actual: Array.from({ length: 24 }, (_, h) => 10 + h),
            runs: [{ lead: 2, p: Array.from({ length: 24 }, (_, h) => 10 + h + off) }, { lead: 3, p: Array(24).fill(0) }],
        });
        const acc = (0, parse_1.akkAccuracyFromReview)({ days: [day("2026-12-20", 2), day("2026-12-21", -2)] }, 1.19);
        strict_1.default.equal(acc.days, 2);
        strict_1.default.equal(acc.maeCt, 2.38);
        strict_1.default.equal(acc.biasCt, 0);
    });
    (0, node_test_1.it)("Quelle: fest eingestellt oder automatisch die genauere", () => {
        strict_1.default.equal((0, run_1.priceForecastSourceFromConfig)({}), "auto");
        strict_1.default.equal((0, run_1.priceForecastSourceFromConfig)({ price_forecast_source: "akkudoktor" }), "akkudoktor");
        (0, run_1.setAkkudoktorStateForTests)({ accuracy: { days: 14, maeCt: 3.1, biasCt: 1.5, forecastSpreadCt: 19, actualSpreadCt: 17 } });
        const base = { efAvailable: true, akkAvailable: true };
        strict_1.default.equal((0, run_1.chooseForecastSource)({ ...base, source: "auto", efMaeCt: 4.06 }), "akkudoktor");
        strict_1.default.equal((0, run_1.chooseForecastSource)({ ...base, source: "auto", efMaeCt: 2.5 }), "energyforecast");
        strict_1.default.equal((0, run_1.chooseForecastSource)({ ...base, source: "energyforecast", efMaeCt: 9 }), "energyforecast");
        strict_1.default.equal((0, run_1.chooseForecastSource)({ ...base, source: "akkudoktor", efMaeCt: 1 }), "akkudoktor");
        strict_1.default.equal((0, run_1.chooseForecastSource)({ ...base, source: "auto", efMaeCt: 1, efAvailable: false }), "akkudoktor", "ohne Energyforecast");
        strict_1.default.equal((0, run_1.chooseForecastSource)({ ...base, source: "akkudoktor", efMaeCt: 1, akkAvailable: false }), "energyforecast", "Akkudoktor leer");
        (0, run_1.setAkkudoktorStateForTests)({ accuracy: { days: 3, maeCt: 1, biasCt: 0, forecastSpreadCt: 1, actualSpreadCt: 1 } });
        strict_1.default.equal((0, run_1.chooseForecastSource)({ ...base, source: "auto", efMaeCt: 4 }), "energyforecast", "zu wenige Archivtage");
    });
    (0, node_test_1.it)("Planung bekommt Akkudoktor-Prognose, wenn Energyforecast nichts liefert", () => {
        (0, run_1.setAkkudoktorStateForTests)({ forecast: (0, parse_1.parseAkkForecast)(forecastJson), offsetCt: 15.288, forecastAtMs: 1 });
        const slots = (0, run_2.getEnergyforecastPrice15MinSlots)(T0);
        strict_1.default.equal(slots.length, 20);
        strict_1.default.ok(slots[0].priceCtPerKwh < 20);
    });
    (0, node_test_1.it)("Abruf: holt forecast.json und review.json, lernt Aufschlag, schreibt Status", async () => {
        const states = new Map();
        const dir = `/tmp/akk-test-${process.pid}`;
        const host = {
            config: {},
            getAbsolutePath: () => dir,
            log: { warn: () => { }, debug: () => { } },
            setStateAsync: async (id, s) => {
                states.set(id, s.val);
            },
            getStateAsync: async () => null,
        };
        const known = Array.from({ length: 8 }, (_, i) => [T0 - (8 - i) * H, 5 + i]);
        const fj = { ...forecastJson, known };
        const fetchFn = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith("forecast.json") ? fj : { days: [] }) });
        await (0, run_1.runAkkudoktor)(host, tibberMap(known), T0, fetchFn);
        const st = String(states.get("learning.energyforecast.akkudoktor_status_de"));
        strict_1.default.match(st, /Tibber-Aufschlag gelernt: 15\.29/);
        strict_1.default.equal((0, run_1.getAkkudoktorPrice15MinSlots)(T0).length, 20);
    });
    (0, node_test_1.it)("Grafik: Band je Viertelstunde und Rückblick bleibt nach Veröffentlichung stehen", async () => {
        const dir = `/tmp/akk-test-frozen-${process.pid}`;
        const host = {
            config: {},
            getAbsolutePath: () => dir,
            log: { warn: () => { }, debug: () => { } },
            setStateAsync: async () => { },
            getStateAsync: async () => null,
        };
        const known = Array.from({ length: 8 }, (_, i) => [T0 - (8 - i) * H, 5 + i]);
        const fetchFn = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith("forecast.json") ? { ...forecastJson, known } : { days: [] }) });
        await (0, run_1.runAkkudoktor)(host, tibberMap(known), T0, fetchFn);
        const band = (0, run_1.getAkkudoktorForecastBand)(T0);
        const b0 = band.get(T0 + 15 * 60_000);
        strict_1.default.ok(b0.lo < b0.ct && b0.ct < b0.hi, "Band umschließt Prognose");
        strict_1.default.ok(Math.abs(b0.ct - (3.46 * 1.19 + 15.29)) < 0.05, `Endpreis ${b0.ct}`);
        const frozenBefore = (0, run_1.getAkkudoktorFrozenForecast)().get(T0 + H);
        strict_1.default.ok(frozenBefore > 15);
        // Eine Stunde später: erste Stunden sind veröffentlicht und fallen aus der Prognose heraus.
        const later = {
            ...forecastJson,
            issued: forecastJson.issued + 2 * H,
            known: [...known, [T0, 1], [T0 + H, 1]],
            forecast: forecastJson.forecast.slice(2),
        };
        const fetch2 = async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith("forecast.json") ? later : { days: [] }) });
        await (0, run_1.runAkkudoktor)(host, tibberMap(known), T0 + 2 * H, fetch2);
        strict_1.default.equal((0, run_1.getAkkudoktorFrozenForecast)().get(T0 + H), frozenBefore, "frühere Prognose bleibt für den Rückblick");
        strict_1.default.equal((0, run_1.getAkkudoktorFrozenForecast)().get(T0 + H + 45 * 60_000), frozenBefore, "gilt für alle 4 Viertelstunden");
    });
    (0, node_test_1.it)("Status zeigt sofort die gewählte Quelle", () => {
        (0, run_1.setAkkudoktorStateForTests)({ forecast: (0, parse_1.parseAkkForecast)(forecastJson), offsetCt: 15.288, forecastAtMs: 1 });
        strict_1.default.equal((0, run_2.resolvePriceForecastSource)(T0), "akkudoktor");
        strict_1.default.equal((0, run_1.getActivePriceForecastSource)(), "akkudoktor");
        strict_1.default.match((0, run_1.akkudoktorStatusDe)(T0), /Planung nutzt: Akkudoktor/);
    });
});
