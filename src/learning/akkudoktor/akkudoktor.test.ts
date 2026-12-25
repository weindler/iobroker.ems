import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { akkAccuracyFromReview, learnAkkOffsetCt, parseAkkForecast } from "./parse";
import {
	AKK_VAT_FACTOR,
	chooseForecastSource,
	getActivePriceForecastSource,
	getAkkudoktorForecastBand,
	getAkkudoktorFrozenForecast,
	getAkkudoktorPrice15MinSlots,
	akkudoktorStatusDe,
	priceForecastSourceFromConfig,
	resetAkkudoktorRunState,
	runAkkudoktor,
	setAkkudoktorStateForTests,
} from "./run";
import { getEnergyforecastPrice15MinSlots, resetEnergyforecastRunState, resolvePriceForecastSource } from "../energyforecast/run";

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
const tibber = (spot: number) => (spot + 12.847) * 1.19;
function tibberMap(known: Array<[number, number]>): Map<number, number> {
	const m = new Map<number, number>();
	for (const [t, spot] of known) for (let i = 0; i < 4; i++) m.set(t + i * 900_000, tibber(spot));
	return m;
}

describe("Akkudoktor-Preisprognose", () => {
	beforeEach(() => {
		resetAkkudoktorRunState();
		resetEnergyforecastRunState();
	});

	it("liest forecast.json (Mittelwert und 80-%-Band)", () => {
		const f = parseAkkForecast(forecastJson)!;
		assert.equal(f.hours.length, 5);
		assert.equal(f.hours[0]!.p, 3.46);
		assert.equal(f.hours[0]!.lo, 0.92);
		assert.equal(f.hours[0]!.hi, 8.28);
		assert.equal(f.known.length, 3);
		assert.equal(parseAkkForecast({ foo: 1 }), null);
	});

	it("lernt den Tibber-Aufschlag aus echten Preisen (dein Tarif: 12,847 × 1,19 = 15,29 ct)", () => {
		const known: Array<[number, number]> = Array.from({ length: 8 }, (_, i) => [T0 - (8 - i) * H, 5 + i * 2]);
		const r = learnAkkOffsetCt(known, tibberMap(known), AKK_VAT_FACTOR);
		assert.ok(Math.abs(r.offsetCt! - 15.288) < 0.01, String(r.offsetCt));
		assert.equal(r.pairs, 8);
		assert.equal(learnAkkOffsetCt(known.slice(0, 3), tibberMap(known), AKK_VAT_FACTOR).offsetCt, null, "zu wenige Stunden");
	});

	it("Neujahr: Aufschlag springt von 15,285 auf 17,372 ct — gilt sofort, nicht gemischt", () => {
		// 31.12. (alter Aufschlag) und 1.1. (neuer, Tibber-Mail vom 24.12.) je 24 Stunden
		const m = new Map<number, number>();
		const known: Array<[number, number]> = [];
		const newYear = Date.parse("2026-12-31T23:00:00Z");
		for (let h = -24; h < 24; h++) {
			const t = newYear + h * H, spot = 8 + (h % 5);
			known.push([t, spot]);
			const offset = h < 0 ? 15.285 : 17.372;
			for (let i = 0; i < 4; i++) m.set(t + i * 900_000, spot * AKK_VAT_FACTOR + offset);
		}
		const r = learnAkkOffsetCt(known, m, AKK_VAT_FACTOR);
		assert.ok(Math.abs(r.offsetCt! - 17.372) < 0.01, `gelernt ${r.offsetCt}`);
		// Am 31.12. mittags (1.1. noch nicht veröffentlicht) gilt noch der alte Aufschlag
		const before = new Map([...m].filter(([t]) => t < newYear));
		assert.ok(Math.abs(learnAkkOffsetCt(known, before, AKK_VAT_FACTOR).offsetCt! - 15.285) < 0.01);
	});

	it("Fall 24.12.: Nacht 2,5–3,5 ct Börse ergibt etwa 18 ct Endpreis wie bei Tibber", () => {
		setAkkudoktorStateForTests({ forecast: parseAkkForecast(forecastJson)!, offsetCt: 15.288, forecastAtMs: 1 });
		const slots = getAkkudoktorPrice15MinSlots(T0);
		assert.equal(slots.length, 20, "5 Stunden × 4 Viertelstunden");
		assert.ok(slots.every((s) => s.origin === "forecast"));
		const at4 = slots.find((s) => s.slotStartMs === T0 + 4 * H)!;
		assert.ok(Math.abs(at4.priceCtPerKwh - 18.31) < 0.05, String(at4.priceCtPerKwh));
	});

	it("ohne gelernten Aufschlag keine Akkudoktor-Preise", () => {
		setAkkudoktorStateForTests({ forecast: parseAkkForecast(forecastJson)!, offsetCt: null, forecastAtMs: 1 });
		assert.deepEqual(getAkkudoktorPrice15MinSlots(T0), []);
	});

	it("Genauigkeit aus dem Archiv (brutto, Vorlauf 1 Tag = lead 2)", () => {
		const day = (date: string, off: number) => ({
			date,
			actual: Array.from({ length: 24 }, (_, h) => 10 + h),
			runs: [{ lead: 2, p: Array.from({ length: 24 }, (_, h) => 10 + h + off) }, { lead: 3, p: Array(24).fill(0) }],
		});
		const acc = akkAccuracyFromReview({ days: [day("2026-12-20", 2), day("2026-12-21", -2)] }, 1.19);
		assert.equal(acc.days, 2);
		assert.equal(acc.maeCt, 2.38);
		assert.equal(acc.biasCt, 0);
	});

	it("Quelle: fest eingestellt oder automatisch die genauere", () => {
		assert.equal(priceForecastSourceFromConfig({}), "auto");
		assert.equal(priceForecastSourceFromConfig({ price_forecast_source: "akkudoktor" }), "akkudoktor");
		setAkkudoktorStateForTests({ accuracy: { days: 14, maeCt: 3.1, biasCt: 1.5, forecastSpreadCt: 19, actualSpreadCt: 17 } });
		const base = { efAvailable: true, akkAvailable: true };
		assert.equal(chooseForecastSource({ ...base, source: "auto", efMaeCt: 4.06 }), "akkudoktor");
		assert.equal(chooseForecastSource({ ...base, source: "auto", efMaeCt: 2.5 }), "energyforecast");
		assert.equal(chooseForecastSource({ ...base, source: "energyforecast", efMaeCt: 9 }), "energyforecast");
		assert.equal(chooseForecastSource({ ...base, source: "akkudoktor", efMaeCt: 1 }), "akkudoktor");
		assert.equal(chooseForecastSource({ ...base, source: "auto", efMaeCt: 1, efAvailable: false }), "akkudoktor", "ohne Energyforecast");
		assert.equal(chooseForecastSource({ ...base, source: "akkudoktor", efMaeCt: 1, akkAvailable: false }), "energyforecast", "Akkudoktor leer");
		setAkkudoktorStateForTests({ accuracy: { days: 3, maeCt: 1, biasCt: 0, forecastSpreadCt: 1, actualSpreadCt: 1 } });
		assert.equal(chooseForecastSource({ ...base, source: "auto", efMaeCt: 4 }), "energyforecast", "zu wenige Archivtage");
	});

	it("Planung bekommt Akkudoktor-Prognose, wenn Energyforecast nichts liefert", () => {
		setAkkudoktorStateForTests({ forecast: parseAkkForecast(forecastJson)!, offsetCt: 15.288, forecastAtMs: 1 });
		const slots = getEnergyforecastPrice15MinSlots(T0);
		assert.equal(slots.length, 20);
		assert.ok(slots[0]!.priceCtPerKwh < 20);
	});

	it("Abruf: holt forecast.json und review.json, lernt Aufschlag, schreibt Status", async () => {
		const states = new Map<string, unknown>();
		const dir = `/tmp/akk-test-${process.pid}`;
		const host = {
			config: {},
			getAbsolutePath: () => dir,
			log: { warn: () => {}, debug: () => {} },
			setStateAsync: async (id: string, s: { val: unknown }) => {
				states.set(id, s.val);
			},
			getStateAsync: async () => null,
		};
		const known: Array<[number, number]> = Array.from({ length: 8 }, (_, i) => [T0 - (8 - i) * H, 5 + i]);
		const fj = { ...forecastJson, known };
		const fetchFn = async (url: string) =>
			({ ok: true, status: 200, json: async () => (url.endsWith("forecast.json") ? fj : { days: [] }) }) as Response;
		await runAkkudoktor(host as never, tibberMap(known), T0, fetchFn);
		const st = String(states.get("learning.energyforecast.akkudoktor_status_de"));
		assert.match(st, /Tibber-Aufschlag gelernt: 15\.29/);
		assert.equal(getAkkudoktorPrice15MinSlots(T0).length, 20);
	});

	it("Grafik: Band je Viertelstunde und Rückblick bleibt nach Veröffentlichung stehen", async () => {
		const dir = `/tmp/akk-test-frozen-${process.pid}`;
		const host = {
			config: {},
			getAbsolutePath: () => dir,
			log: { warn: () => {}, debug: () => {} },
			setStateAsync: async () => {},
			getStateAsync: async () => null,
		};
		const known: Array<[number, number]> = Array.from({ length: 8 }, (_, i) => [T0 - (8 - i) * H, 5 + i]);
		const fetchFn = async (url: string) =>
			({ ok: true, status: 200, json: async () => (url.endsWith("forecast.json") ? { ...forecastJson, known } : { days: [] }) }) as Response;
		await runAkkudoktor(host as never, tibberMap(known), T0, fetchFn);
		const band = getAkkudoktorForecastBand(T0);
		const b0 = band.get(T0 + 15 * 60_000)!;
		assert.ok(b0.lo! < b0.ct && b0.ct < b0.hi!, "Band umschließt Prognose");
		assert.ok(Math.abs(b0.ct - (3.46 * 1.19 + 15.29)) < 0.05, `Endpreis ${b0.ct}`);
		const frozenBefore = getAkkudoktorFrozenForecast().get(T0 + H)!;
		assert.ok(frozenBefore > 15);
		// Eine Stunde später: erste Stunden sind veröffentlicht und fallen aus der Prognose heraus.
		const later = {
			...forecastJson,
			issued: forecastJson.issued + 2 * H,
			known: [...known, [T0, 1], [T0 + H, 1]],
			forecast: forecastJson.forecast.slice(2),
		};
		const fetch2 = async (url: string) =>
			({ ok: true, status: 200, json: async () => (url.endsWith("forecast.json") ? later : { days: [] }) }) as Response;
		await runAkkudoktor(host as never, tibberMap(known), T0 + 2 * H, fetch2);
		assert.equal(getAkkudoktorFrozenForecast().get(T0 + H), frozenBefore, "frühere Prognose bleibt für den Rückblick");
		assert.equal(getAkkudoktorFrozenForecast().get(T0 + H + 45 * 60_000), frozenBefore, "gilt für alle 4 Viertelstunden");
	});

	it("Status zeigt sofort die gewählte Quelle", () => {
		setAkkudoktorStateForTests({ forecast: parseAkkForecast(forecastJson)!, offsetCt: 15.288, forecastAtMs: 1 });
		assert.equal(resolvePriceForecastSource(T0), "akkudoktor");
		assert.equal(getActivePriceForecastSource(), "akkudoktor");
		assert.match(akkudoktorStatusDe(T0), /Planung nutzt: Akkudoktor/);
	});
});
