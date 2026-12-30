import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCarAdvice, buildPlainTextDe, cheapestWindow, isWorkday, localTimeMs, type PriceSlot } from "./plain_text";

const TZ = "Europe/Berlin";
// Sa 12.12.2026 18:00 lokal = 17:00 UTC
const NOW = Date.UTC(2026, 11, 12, 17, 0);
function slots(fromMs: number, hours: number, price: (h: number) => number): PriceSlot[] {
	return Array.from({ length: hours }, (_, i) => ({ startMs: fromMs + i * 3_600_000, importCt: price(i) }));
}

describe("Kalender und Zeit", () => {
	it("Arbeitstag nur Mo–Fr ohne Urlaub/Feiertag", () => {
		assert.equal(isWorkday({ weekday: 1, vacation: false, holiday: false }), true);
		assert.equal(isWorkday({ weekday: 6, vacation: false, holiday: false }), false);
		assert.equal(isWorkday({ weekday: 3, vacation: true, holiday: false }), false);
		assert.equal(isWorkday({ weekday: 3, vacation: false, holiday: true }), false);
		assert.equal(isWorkday({ weekday: 3, vacation: null, holiday: null }), true);
	});
	it("lokale Uhrzeit morgen 05:15", () => {
		const t = localTimeMs(NOW, 1, 5 * 60 + 15, TZ);
		assert.equal(new Date(t).toISOString(), "2026-12-13T04:15:00.000Z");
	});
});

describe("cheapestWindow", () => {
	it("findet das billigste 3-h-Fenster", () => {
		const s = slots(NOW, 24, (h) => (h >= 8 && h < 11 ? 20 : 35));
		const w = cheapestWindow(s, NOW, NOW + 24 * 3_600_000, 3 * 3_600_000);
		assert.equal(w?.startMs, NOW + 8 * 3_600_000);
		assert.equal(w?.avgCt, 20);
	});
});

describe("buildCarAdvice", () => {
	const base = {
		nowMs: NOW,
		timezone: TZ,
		carConnected: false,
		carCharging: false,
		workdayToday: false,
		workdayTomorrow: false,
		departureMin: 345,
		bufferMin: 30,
		remindBelowPct: 40,
		minSpreadCt: 8,
		windowMin: 180,
	};
	it("unter 40 % immer erinnern", () => {
		const a = buildCarAdvice({ ...base, carSocPct: 35, slots: slots(NOW, 24, () => 30) });
		assert.equal(a.recommend, true);
		assert.match(a.textDe, /bitte laden/);
	});
	it("über 40 % nur bei großem Preisvorteil", () => {
		const flat = buildCarAdvice({ ...base, carSocPct: 60, slots: slots(NOW, 24, () => 30) });
		assert.equal(flat.recommend, false);
		const big = buildCarAdvice({ ...base, carSocPct: 60, slots: slots(NOW, 24, (h) => (h >= 8 && h < 11 ? 15 : 35)) });
		assert.equal(big.recommend, true);
	});
	it("Arbeitstag morgen: Fenster endet vor 05:15", () => {
		// billigste Stunden morgen 06–09 Uhr lokal — liegen nach der Frist
		const s = slots(NOW, 24, (h) => (h >= 12 && h < 15 ? 10 : h >= 7 && h < 10 ? 20 : 35));
		const a = buildCarAdvice({ ...base, workdayTomorrow: true, carSocPct: 30, slots: s });
		assert.ok(a.window && a.window.endMs <= Date.UTC(2026, 11, 13, 4, 15));
		assert.match(a.textDe, /Fertig bis morgen 05:15/);
	});
	it("ohne Ladestand kein Text", () => {
		assert.equal(buildCarAdvice({ ...base, carSocPct: null, slots: [] }).textDe, "");
	});
});

describe("buildPlainTextDe", () => {
	it("zeigt die Ersparnis des Plans (Wunsch 27.12.)", () => {
		const base = {
			nowMs: NOW, timezone: TZ, batterySocPct: 26, batteryEndSocPct: 40, pvTodayKwh: 1,
			controlPath: "direct", executionMode: "live", carText: "",
		};
		const t = buildPlainTextDe({ ...base, gridCharge: { usable: true, energyKwh: 8.1, targetSocPct: 95, startIso: "2026-12-13T01:30:00Z", endIso: "2026-12-13T03:45:00Z", reasonDe: "", benefitCt: 58 } });
		assert.match(t, /Ersparnis durch diesen Plan gegenüber normalem Eigenverbrauch: rund 58 ct\./);
		const t2 = buildPlainTextDe({ ...base, gridCharge: { usable: true, energyKwh: 8.1, targetSocPct: 95, startIso: null, endIso: null, reasonDe: "", benefitCt: 134 } });
		assert.match(t2, /rund 1,34 €\./);
	});
	it("kurzer Klartext mit Netzladen und Trockenlauf-Hinweis", () => {
		const t = buildPlainTextDe({
			nowMs: NOW,
			timezone: TZ,
			batterySocPct: 68,
			batteryEndSocPct: 30,
			pvTodayKwh: 4.2,
			gridCharge: { usable: true, energyKwh: 2.1, targetSocPct: 45, startIso: "2026-12-13T01:00:00Z", endIso: "2026-12-13T02:00:00Z", reasonDe: "" },
			controlPath: "direct",
			executionMode: "dryrun",
			carText: "Auto bei 48 %.",
		});
		assert.match(t, /Heute 4,2 kWh Sonne/);
		assert.match(t, /Netzladen geplant: 2,1 kWh morgen 02:00–03:00 Uhr bis 45 %/);
		assert.match(t, /Trockenlauf/);
	});
	it("Halten mit Ende und PV mit bisher erzeugt", () => {
		const t = buildPlainTextDe({
			nowMs: NOW,
			timezone: TZ,
			batterySocPct: 70,
			batteryEndSocPct: 48,
			pvTodayKwh: 2.7,
			pvActualKwh: 1.5,
			gridCharge: { usable: true, energyKwh: 0, targetSocPct: null, startIso: null, endIso: null, reasonDe: "", holdEndIso: "2026-12-13T14:30:00Z" },
			controlPath: "direct",
			executionMode: "live",
			carText: "",
		});
		assert.match(t, /2,7 kWh Sonne erwartet, davon 1,5 kWh schon erzeugt/);
		assert.match(t, /Kein Netzladen nötig/);
		assert.match(t, /bis morgen 15:30 Uhr gehalten/);
	});
	it("Halten erst später: sagt ab wann, behauptet kein Halten jetzt", () => {
		const base = {
			nowMs: NOW,
			timezone: TZ,
			batterySocPct: 75,
			batteryEndSocPct: 50,
			pvTodayKwh: 2.7,
			pvActualKwh: 2.3,
			controlPath: "direct",
			executionMode: "live",
			carText: "",
		};
		const later = buildPlainTextDe({
			...base,
			holdingNow: false,
			gridCharge: { usable: true, energyKwh: 0, targetSocPct: null, startIso: null, endIso: null, reasonDe: "",
				holdStartIso: new Date(NOW + 30 * 60_000).toISOString(), holdEndIso: new Date(NOW + 90 * 60_000).toISOString() },
		});
		assert.match(later, /Von .* bis .* Uhr wird die Batterie gehalten/);
		assert.match(later, /Bis dahin versorgt sie das Haus normal/);
		assert.doesNotMatch(later, /Sie entlädt nicht/);
		const notHolding = buildPlainTextDe({
			...base,
			holdingNow: false,
			gridCharge: { usable: true, energyKwh: 0, targetSocPct: null, startIso: null, endIso: null, reasonDe: "",
				holdStartIso: new Date(NOW - 30 * 60_000).toISOString(), holdEndIso: new Date(NOW + 90 * 60_000).toISOString() },
		});
		assert.match(notHolding, /Laut Plan soll die Batterie bis/);
		assert.doesNotMatch(notHolding, /Sie entlädt nicht/);
	});
});
