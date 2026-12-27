/**
 * Nachtsimulation Pflege-Volladung (Fall 24.12.2026): Viertelstunde für Viertelstunde neu planen wie das EMS,
 * die Steuerung ausführen (Ladekurve „schonend“, Durchladen bis 100 %) und das BMS nachbilden, das ab 99 %
 * lange ausgleicht, bevor es 100 % meldet.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planBatteryPriceBridge, priceChargeStopSocPct, priceTopOffUntilIso, priceHoldUntilIso, type PriceBridgeInput } from "./battery_price_bridge";
import { directChargePowerW, topOffChargeThrough } from "../../../addons/battery/direct_output";

const Q = 900_000;
const H = 3_600_000;
/** Echte Stundenmittel 24.12. (Ortszeit 00–23 Uhr), Tibber. */
const HOURLY_24 = [17.2, 16.6, 15.8, 15.7, 15.6, 16.1, 15.9, 17.8, 23.8, 26.4, 26.2, 25.9, 26.5, 27.5, 28.7, 30.8, 32.0, 32.5, 32.0, 31.7, 31.8, 31.6, 31.8, 31.1];
/** Kleine Viertelstunden-Unterschiede wie bei Tibber (Lücke um 03:30 entstand aus +0,3 ct). */
const QUARTER_WIGGLE = [0, 0.1, -0.1, 0.2];
const DAY0 = Date.parse("2026-12-23T23:00:00Z"); // 24.12. 00:00 Ortszeit
const CAP = 9.4;
const ETA = 0.91;
const HOUSE_KWH = 0.065; // ~260 W nachts

type Scenario = { laterNightCt: number; bmsHangMin: number };

function priceAt(ms: number, sc: Scenario): { ct: number; forecast: boolean } {
	const local = Math.floor((ms - DAY0) / H);
	if (local >= 0 && local < 24) {
		const q = Math.floor(((ms - DAY0) % H) / Q);
		const bump = local === 3 && q === 2 ? 0.3 : QUARTER_WIGGLE[q]!;
		return { ct: HOURLY_24[local]! + bump, forecast: false };
	}
	const h = (((local % 24) + 24) % 24);
	return { ct: h < 7 ? sc.laterNightCt : 28, forecast: local >= 24 };
}

function input(nowMs: number, socPct: number, sc: Scenario): PriceBridgeInput {
	const start = Math.floor(nowMs / Q) * Q;
	const end = Date.parse("2026-12-27T23:00:00Z");
	const slots = [];
	for (let t = start; t < end; t += Q) {
		const p = priceAt(t, sc);
		slots.push({
			startIso: new Date(t).toISOString(), endIso: new Date(t + Q).toISOString(),
			pvKwh: 0, houseKwh: HOUSE_KWH, committedKwh: 0, importCt: p.ct, forecast: p.forecast, gridAllowed: true,
		});
	}
	return {
		nowMs, socPct, capacityKwh: CAP, maxChargePowerW: 4200, minSocPct: 10, maxSocPct: 100,
		nightKwh: 2.7, pvConfidencePct: 70, chargeEfficiency: ETA, dischargeEfficiency: ETA, wearCtPerKwh: 2,
		priceSource: "dynamic_tariff", mode: "balanced", gentleCharge: true,
		cheapTopOff: { daysRemaining: 7, intervalDays: 20 }, slots,
	};
}

type Step = { local: string; soc: number; mode: "charge" | "hold" | "normal"; plannedGrid: boolean };

function simulateNight(sc: Scenario): { steps: Step[]; fullAtMs: number | null; firstPlan: ReturnType<typeof planBatteryPriceBridge> } {
	let trueKwh = CAP * 0.10; // 01:45 Uhr bei 10 %
	let atTopSinceMs: number | null = null;
	let latched = false;
	let fullAtMs: number | null = null;
	const steps: Step[] = [];
	let firstPlan: ReturnType<typeof planBatteryPriceBridge> | null = null;
	const reported = (ms: number): number => {
		const pct = (trueKwh / CAP) * 100;
		if (pct < 99) return Math.floor(pct);
		if (atTopSinceMs == null) atTopSinceMs = ms;
		return ms - atTopSinceMs >= sc.bmsHangMin * 60_000 ? 100 : 99;
	};
	for (let t = Date.parse("2026-12-24T00:45:00Z"); t < Date.parse("2026-12-24T07:00:00Z"); t += Q) {
		const soc = reported(t);
		const plan = planBatteryPriceBridge(input(t + 1000, soc, sc));
		firstPlan ??= plan;
		const act = plan.slotActions?.[0];
		const planWantsCharge = act?.action === "grid_charge";
		const top = topOffChargeThrough({
			untilIso: priceTopOffUntilIso(plan, t + 1000), planFresh: true, nowMs: t + 1000,
			socPct: soc, planWantsCharge, latched,
		});
		latched = top.latched;
		const mode: Step["mode"] = top.charge || planWantsCharge ? "charge" : priceHoldUntilIso(plan, t + 1000) ? "hold" : "normal";
		steps.push({ local: new Date(t).toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }), soc, mode, plannedGrid: planWantsCharge });
		for (let m = 0; m < 15; m++) {
			const ms = t + m * 60_000;
			const rep = reported(ms);
			if (rep >= 100 && fullAtMs == null) fullAtMs = ms;
			if (mode === "charge" && rep < 100) {
				const w = directChargePowerW({ maxChargeW: 4200, socPct: rep, gentle: true });
				trueKwh = Math.min(CAP, trueKwh + (w / 60_000) * ETA);
			} else if (mode === "normal") {
				trueKwh = Math.max(CAP * 0.1, trueKwh - HOUSE_KWH / 15 / ETA);
			}
		}
	}
	return { steps, fullAtMs, firstPlan: firstPlan! };
}

function chargeRuns(steps: Step[]): number {
	let runs = 0;
	for (let i = 0; i < steps.length; i++) if (steps[i]!.mode === "charge" && (i === 0 || steps[i - 1]!.mode !== "charge")) runs++;
	return runs;
}

describe("Nacht 24.12.: Pflege-Volladung Viertelstunde für Viertelstunde", () => {
	for (const sc of [
		{ laterNightCt: 20, bmsHangMin: 60 },
		{ laterNightCt: 20, bmsHangMin: 110 }, // wie am 24.12. beobachtet (05:25–07:17)
		{ laterNightCt: 14, bmsHangMin: 110 }, // Prognose sieht später noch günstigere Nacht
	]) {
		it(`lädt ohne Unterbrechung bis 100 % (BMS ${sc.bmsHangMin} min, spätere Nacht ${sc.laterNightCt} ct)`, () => {
			const { steps, fullAtMs } = simulateNight(sc);
			const trace = steps.map(s => `${s.local} ${s.soc}% ${s.mode}`).join(" | ");
			if (sc.laterNightCt === 14) {
				// Vorziehen lohnt nicht, aber wenn nicht geladen wird, darf auch nichts halb passieren.
				assert.ok(chargeRuns(steps) <= 1, trace);
				return;
			}
			assert.equal(chargeRuns(steps), 1, `genau ein Ladeblock: ${trace}`);
			assert.ok(fullAtMs != null && fullAtMs <= Date.parse("2026-12-24T06:15:00Z"), `100 % bis 07:15 Uhr: ${trace}`);
			const firstCharge = steps.findIndex(s => s.mode === "charge");
			const afterStart = steps.slice(firstCharge);
			assert.ok(afterStart.every(s => s.mode !== "normal"), `kein Entladen bei 16 ct nach Ladebeginn: ${trace}`);
		});
	}

	it("geplanter Ladeblock hat keine Lücke (03:30 nicht ausgelassen)", () => {
		const { firstPlan } = simulateNight({ laterNightCt: 20, bmsHangMin: 60 });
		assert.ok(firstPlan.topOffFull, firstPlan.reasonDe);
		const acts = firstPlan.slotActions!;
		const idx = acts.map((a, i) => (a.action === "grid_charge" ? i : -1)).filter(i => i >= 0);
		assert.ok(idx.length >= 8);
		assert.equal(idx.at(-1)! - idx[0]! + 1, idx.length, `zusammenhängend: ${idx.map(i => acts[i]!.startIso.slice(11, 16)).join(",")}`);
	});

	it("fängt nicht in einer teuren Viertelstunde an, nur weil das Fenster bald beginnt", () => {
		// 23:00 Uhr am 23.12.: 21 ct, ab 00:00 Uhr 17 ct, ab 02:00 Uhr 15,8 ct
		const t = Date.parse("2026-12-23T22:00:00Z");
		const inp = input(t, 30, { laterNightCt: 20, bmsHangMin: 60 });
		for (const s of inp.slots) if (Date.parse(s.startIso) < DAY0) s.importCt = 21;
		const plan = planBatteryPriceBridge(inp);
		assert.notEqual(plan.slotActions?.[0]?.action, "grid_charge", plan.reasonDe);
	});

	it("nach 100 % wird bei billigem Strom gehalten, nicht entladen", () => {
		const t = Date.parse("2026-12-24T06:15:00Z");
		const plan = planBatteryPriceBridge(input(t, 100, { laterNightCt: 20, bmsHangMin: 0 }));
		assert.ok(plan.usable, plan.reasonDe);
		assert.ok(priceHoldUntilIso(plan, t + 1000) !== "", `halten um 07:15 Uhr: ${plan.slotActions?.slice(0, 4).map(a => a.action).join(",")}`);
	});
});

describe("Durchladen bis 100 % (Steuerung)", () => {
	const now = Date.parse("2026-12-24T04:00:00Z");
	const until = "2026-12-24T06:00:00.000Z";
	it("startet erst mit der ersten geplanten Ladeviertelstunde", () => {
		assert.equal(topOffChargeThrough({ untilIso: until, planFresh: true, nowMs: now, socPct: 50, planWantsCharge: false, latched: false }).charge, false);
		assert.equal(topOffChargeThrough({ untilIso: until, planFresh: true, nowMs: now, socPct: 50, planWantsCharge: true, latched: false }).charge, true);
	});
	it("lädt weiter, auch wenn der Plan die Viertelstunde auslässt", () => {
		const r = topOffChargeThrough({ untilIso: until, planFresh: true, nowMs: now, socPct: 99, planWantsCharge: false, latched: true });
		assert.equal(r.charge, true);
		assert.match(r.reasonDe, /ohne Unterbrechung bis 100 %/);
	});
	it("hört auf bei 100 %, nach der Frist oder ohne frischen Plan", () => {
		assert.equal(topOffChargeThrough({ untilIso: until, planFresh: true, nowMs: now, socPct: 100, planWantsCharge: true, latched: true }).charge, false);
		assert.equal(topOffChargeThrough({ untilIso: until, planFresh: true, nowMs: Date.parse(until), socPct: 99, planWantsCharge: false, latched: true }).charge, false);
		assert.equal(topOffChargeThrough({ untilIso: until, planFresh: false, nowMs: now, socPct: 99, planWantsCharge: false, latched: true }).charge, false);
		assert.equal(topOffChargeThrough({ untilIso: "", planFresh: true, nowMs: now, socPct: 99, planWantsCharge: false, latched: true }).charge, false);
	});
});

import { alignTrajectoryWithPriceBridge } from "./allocate";

describe("Ladestand-Verlauf folgt der Preisrechnung (Fall 23.12.: 27 % → 27 %)", () => {
	it("Rechnung entlädt ins Haus → Anzeige fällt mit, danach verschoben weiter", () => {
		const t0 = Date.parse("2026-12-23T13:30:00Z");
		const iso = (i: number) => new Date(t0 + i * Q).toISOString();
		const traj = Array.from({ length: 6 }, (_, i) => ({ slotStartIso: iso(i), socPct: 27, chargeEnergyKwh: 0, dischargeEnergyKwh: 0 }));
		const bridge = {
			usable: true, gridEnergyKwh: 0, targetSocPct: null, chargeStartIso: null, chargeEndIso: null, peakStartIso: null,
			holdStartIso: null, holdEndIso: null, reasonDe: "",
			slotActions: [0, 1, 2, 3].map(i => ({ startIso: iso(i), endIso: iso(i + 1), action: "normal" as const, socEndPct: 26 - i })),
		};
		const out = alignTrajectoryWithPriceBridge(traj, bridge as never);
		assert.deepEqual(out.map(p => p.socPct), [26, 25, 24, 23, 23, 23]);
	});
	it("ohne Rechnung bleibt der Verlauf unverändert", () => {
		const traj = [{ slotStartIso: "x", socPct: 50, chargeEnergyKwh: 0, dischargeEnergyKwh: 0 }];
		assert.equal(alignTrajectoryWithPriceBridge(traj, null), traj);
	});
});

import { latchPlanMode } from "../../../addons/battery/direct_output";

describe("Viertelbeginn 24.12. 05:00 (Log: Eigenverbrauch, Puffer 10 %, erst 05:15 halten)", () => {
	const acts = [
		{ startIso: "2026-12-24T03:45:00.000Z", endIso: "2026-12-24T04:00:00.000Z", action: "normal" as const },
		{ startIso: "2026-12-24T04:00:00.000Z", endIso: "2026-12-24T04:15:00.000Z", action: "hold" as const },
		{ startIso: "2026-12-24T04:15:00.000Z", endIso: "2026-12-24T04:30:00.000Z", action: "hold" as const },
	];
	const bridge = { usable: true, slotActions: acts } as never;
	it("Halten der nächsten Viertelstunde gilt schon kurz vor Viertelbeginn (Plan um 04:58:30 geschrieben)", () => {
		assert.equal(priceHoldUntilIso(bridge, Date.parse("2026-12-24T03:58:30Z")), "2026-12-24T04:30:00.000Z");
		assert.equal(priceHoldUntilIso(bridge, Date.parse("2026-12-24T03:50:00Z")), "", "nicht schon 10 Minuten vorher");
	});
	it("nach Ende der Ladung darf „halten“ noch in derselben Viertelstunde kommen", () => {
		const t0 = Date.parse("2026-12-24T04:00:03Z");
		let l = latchPlanMode(null, t0 - 60_000, { mode: "charge", reasonDe: "laden" }).latch;
		const a = latchPlanMode(l, t0, { mode: "normal", reasonDe: "normal" });
		assert.equal(a.mode, "normal");
		l = a.latch;
		const b = latchPlanMode(l, t0 + 30_000, { mode: "hold", reasonDe: "halten" });
		assert.equal(b.mode, "hold");
		// danach greift die Sperre gegen Flattern wieder
		const c = latchPlanMode(b.latch, t0 + 60_000, { mode: "normal", reasonDe: "normal" });
		assert.equal(c.mode, "hold");
	});
});

describe("Nacht 26./27.12.: kleine Nachladung bei fast gleichen Preisen", () => {
	// Nacht ~15,5–16,2 ct (Zehntel-Cent-Unterschiede), 27.12. tagsüber 19–25,7 ct, 28.12. Prognose 13–14 ct
	const NIGHT = [16.1, 15.9, 16.0, 15.7, 15.8, 15.5, 15.6, 15.6, 15.7, 15.5, 15.6, 15.8, 15.6, 15.5, 15.7, 15.8];
	function inp(nowMs: number, soc: number): PriceBridgeInput {
		const slots = [];
		const start = Math.floor(nowMs / Q) * Q;
		for (let t = start; t < Date.parse("2026-12-29T23:00:00Z"); t += Q) {
			const h = (new Date(t).getUTCHours() + 1) % 24;
			const day27 = t >= Date.parse("2026-12-27T06:00:00Z") && t < Date.parse("2026-12-27T23:00:00Z");
			const night27 = t < Date.parse("2026-12-27T06:00:00Z");
			const ct = night27 ? NIGHT[Math.floor(t / Q) % NIGHT.length]! : day27 ? (h < 13 ? 19.5 : h < 19 ? 25.5 : 21) : h < 15 ? 13.5 : 22;
			slots.push({ startIso: new Date(t).toISOString(), endIso: new Date(t + Q).toISOString(), pvKwh: 0, houseKwh: HOUSE_KWH,
				committedKwh: 0, importCt: ct, forecast: t >= Date.parse("2026-12-27T23:00:00Z"), gridAllowed: true });
		}
		return { nowMs, socPct: soc, capacityKwh: CAP, maxChargePowerW: 4200, minSocPct: 10, maxSocPct: 100, nightKwh: 2.7,
			pvConfidencePct: 70, chargeEfficiency: 0.93, dischargeEfficiency: 0.93, wearCtPerKwh: 2, priceSource: "dynamic_tariff",
			mode: "balanced", gentleCharge: true, cheapTopOff: null, slots };
	}
	it("Neuplanung 90 s vor Viertelbeginn legt die Ladung in die nächste Viertelstunde, nicht in die endende", () => {
		const now = Date.parse("2026-12-27T01:43:30Z"); // 02:43:30 Uhr
		const d = planBatteryPriceBridge(inp(now, 9));
		assert.ok(d.usable && d.gridEnergyKwh > 0, d.reasonDe);
		const acts = d.slotActions!;
		assert.equal(acts[1]!.action, "grid_charge", `02:45 laden: ${acts.slice(0, 6).map(a => a.startIso.slice(11, 16) + a.action[0]).join(" ")}`);
	});
	it("Ladung wandert nicht von Neuplanung zu Neuplanung weiter (wird wirklich ausgeführt)", () => {
		let soc = 9;
		let charged = 0;
		for (let t = Date.parse("2026-12-26T23:58:30Z"); t < Date.parse("2026-12-27T05:00:00Z"); t += Q) {
			const d = planBatteryPriceBridge(inp(t, soc));
			const next = d.slotActions?.[1];
			if (next?.action === "grid_charge") {
				const kwh = Math.min(1.05, ((100 - soc) / 100) * CAP);
				soc += (kwh * 0.93 / CAP) * 100;
				charged++;
			}
		}
		assert.ok(charged >= 1, "Nachladung findet in der Nacht statt");
	});
});

describe("priceChargeStopSocPct (Fall 27.12. 07:15)", () => {
	const q = (h: number, m: number) => new Date(Date.UTC(2026, 11, 27, h, m)).toISOString();
	const bridge = {
		usable: true,
		slotActions: [
			{ startIso: q(6, 15), endIso: q(6, 30), action: "grid_charge", gridKwh: 0.41, socEndPct: 22 },
			{ startIso: q(6, 30), endIso: q(6, 45), action: "hold", gridKwh: 0, socEndPct: 22 },
			{ startIso: q(6, 45), endIso: q(7, 0), action: "grid_charge", gridKwh: 1, socEndPct: 32 },
		],
	} as never;
	it("aktuelle Ladeviertelstunde liefert ihr Ziel", () => {
		assert.equal(priceChargeStopSocPct(bridge, Date.parse(q(6, 20))), 22);
	});
	it("Halte-Viertelstunde: kein Laden-Ziel", () => {
		assert.equal(priceChargeStopSocPct(bridge, Date.parse(q(6, 35))), null);
	});
	it("kurz vor der nächsten Ladeviertelstunde gilt schon deren Ziel", () => {
		assert.equal(priceChargeStopSocPct(bridge, Date.parse(q(6, 44)) + 30_000), 32);
	});
});

describe("Netzlade-Viertelstunde sperrt das Entladen (Ziel erreicht → halten)", () => {
	const acts = [
		{ startIso: "2026-12-24T03:45:00.000Z", endIso: "2026-12-24T04:00:00.000Z", action: "grid_charge" as const, socEndPct: 25 },
		{ startIso: "2026-12-24T04:00:00.000Z", endIso: "2026-12-24T04:15:00.000Z", action: "hold" as const },
		{ startIso: "2026-12-24T04:15:00.000Z", endIso: "2026-12-24T04:30:00.000Z", action: "normal" as const },
	];
	it("Halten gilt über Lade- und Halteviertelstunden zusammen", () => {
		assert.equal(priceHoldUntilIso({ usable: true, slotActions: acts } as never, Date.parse("2026-12-24T03:50:00Z")), "2026-12-24T04:15:00.000Z");
	});
});
