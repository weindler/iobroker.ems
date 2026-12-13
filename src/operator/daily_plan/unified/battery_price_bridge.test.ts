import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planBatteryPriceBridge, type PriceBridgeInput } from "./battery_price_bridge";
import { allocateUnifiedDayPlan } from "./allocate";
import { golden002Input } from "./fixtures";

const START = Date.parse("2026-11-09T05:00:00Z");
function fixture(): PriceBridgeInput {
	return {
		nowMs: START, socPct: 20, capacityKwh: 10, maxChargePowerW: 4500, minSocPct: 10, maxSocPct: 100,
		nightKwh: 3.2, pvConfidencePct: 80, chargeEfficiency: 0.95,
		dischargeEfficiency: 0.95, wearCtPerKwh: 5, priceSource: "dynamic_tariff", mode: "balanced",
		slots: Array.from({ length: 192 }, (_, i) => {
			const hour = (5 + i / 4) % 24;
			const day = Math.floor((5 + i / 4) / 24);
			const pv = day === 0 && hour >= 8 && hour < 16 ? 7 / 32 :
				day === 1 && hour >= 8 && hour < 16 ? 15 / 32 : 0;
			return {
				startIso: new Date(START + i * 900_000).toISOString(),
				endIso: new Date(START + (i + 1) * 900_000).toISOString(),
				pvKwh: pv, houseKwh: day === 0 && hour >= 8 && hour < 16 ? 0.18 : 0.09,
				committedKwh: 0,
				importCt: day === 0 && hour >= 18 && hour < 20 ? 80 : day === 0 && hour >= 12 && hour < 13 ? 25 : 50,
				gridAllowed: true,
			};
		}),
	};
}

describe("Batterie-Preisbrücke am Nebeltag", () => {
	it("übernimmt Netzfenster und dynamisches Ziel in die ausführbare Tages-Allocation", () => {
		const f = fixture();
		const base = golden002Input();
		const slots = f.slots.map(s => ({ startIso: s.startIso, endIso: s.endIso }));
		const input = {
			...base,
			time: { ...base.time, nowIso: new Date(f.nowMs).toISOString(), horizonStartIso: slots[0]!.startIso,
				horizonEndIso: slots.at(-1)!.endIso, slots },
			pv: { ...base.pv, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
				energyKwh: s.pvKwh, forecastPowerW: s.pvKwh! * 4000, observedPowerW: null })) },
			houseLoad: { ...base.houseLoad, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
				energyKwh: s.houseKwh, forecastPowerW: s.houseKwh! * 4000, observedPowerW: null })) },
			prices: { ...base.prices, source: "dynamic_tariff" as const,
				slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
					importCtPerKwh: s.importCt, exportCtPerKwh: 9, gridImportAllowed: true })) },
			battery: { ...base.battery, socPct: 20, nightReserveKwh: 3.2, wearCtPerKwh: 5,
				chargeEfficiency: 0.95, dischargeEfficiency: 0.95,
				requiredChargeEnergyKwh: null }, wallbox: null,
		};
		const plan = allocateUnifiedDayPlan(input);
		assert.ok(plan.batteryPriceBridge?.usable);
		assert.ok(plan.batteryPriceBridge!.targetSocPct! < 100);
		const grid = plan.allocations.filter(a => a.kind === "battery_charge" && a.energySource === "grid");
		assert.ok(grid.length > 0);
		assert.ok(grid.every(a => a.slot.startIso >= plan.batteryPriceBridge!.chargeStartIso! &&
			a.slot.endIso <= plan.batteryPriceBridge!.chargeEndIso!));
		assert.ok(grid.reduce((n, a) => n + a.allocatedEnergyKwh, 0) <= plan.batteryPriceBridge!.gridEnergyKwh + 0.001);
	});
	it("plant nur eine Teil-Netzladung aus sicherem PV-Rest und dynamischem Ziel", () => {
		const result = planBatteryPriceBridge(fixture());
		assert.equal(result.usable, true);
		assert.ok(result.gridEnergyKwh > 0 && result.gridEnergyKwh < 8);
		assert.ok(result.targetSocPct! < 100);
		assert.equal(result.chargeStartIso, "2026-11-09T12:00:00.000Z");
	});
	it("verwechselt PV-Erzeugung ohne Nettoüberschuss nicht mit Batterieladung", () => {
		const input = fixture();
		input.slots = input.slots.map(s => ({ ...s, houseKwh: Math.max(s.houseKwh!, s.pvKwh!) }));
		const result = planBatteryPriceBridge(input);
		assert.equal(result.usable, true);
		assert.ok(result.gridEnergyKwh > 0);
	});
	it("lädt weder bei geschätztem Preis noch bei fehlendem Wirkungsgrad oder mangelndem Vorteil", () => {
		assert.equal(planBatteryPriceBridge({ ...fixture(), priceSource: "price_learning_fallback" }).gridEnergyKwh, 0);
		assert.equal(planBatteryPriceBridge({ ...fixture(), chargeEfficiency: null }).gridEnergyKwh, 0);
		const input = fixture();
		input.slots = input.slots.map(s => ({ ...s, importCt: 50 }));
		assert.equal(planBatteryPriceBridge(input).gridEnergyKwh, 0);
	});
	it("reduziert den Netzanteil durch sicheren PV-Überschuss und erhöht den Puffer bei Nebel", () => {
		const base = fixture();
		const cloudy = planBatteryPriceBridge(base);
		const sunny = planBatteryPriceBridge({ ...base, pvConfidencePct: 95 });
		assert.ok(cloudy.gridEnergyKwh >= sunny.gridEnergyKwh);
		const extraPv = { ...base, slots: base.slots.map((s, i) => i >= 12 && i < 24
			? { ...s, pvKwh: s.pvKwh! + 0.25 } : s) };
		assert.ok(planBatteryPriceBridge(extraPv).gridEnergyKwh < cloudy.gridEnergyKwh);
	});
	it("bewertet verpasste Preisfenster neu und braucht ein technisch ausführbares Ladefenster", () => {
		const input = fixture();
		const afterCheap = { ...input, nowMs: Date.parse("2026-11-09T13:00:00Z") };
		const revised = planBatteryPriceBridge(afterCheap);
		assert.notEqual(revised.chargeStartIso, "2026-11-09T12:00:00.000Z");
		assert.equal(planBatteryPriceBridge({ ...input, maxChargePowerW: 100 }).gridEnergyKwh, 0, "zu schwaches Laden: keine Ladesequenz");
	});
	it("bleibt für 92, 96 und 100 Viertelstunden an lokalen Zeitwechseln eindeutig", () => {
		for (const [startIso, count] of [
			["2026-03-28T23:00:00Z", 92], // Berlin: Beginn der Sommerzeit
			["2026-11-07T23:00:00Z", 96],
			["2026-10-24T22:00:00Z", 100], // Berlin: Ende der Sommerzeit
		] as const) {
			const input = fixture();
			const start = Date.parse(startIso);
			input.nowMs = start;
			input.slots = input.slots.slice(0, count).map((s, i) => ({ ...s,
				startIso: new Date(start + i * 900_000).toISOString(),
				endIso: new Date(start + (i + 1) * 900_000).toISOString() }));
			assert.equal(input.slots.length, count);
			const result = planBatteryPriceBridge(input);
			assert.ok(result.chargeStartIso == null || Date.parse(result.chargeStartIso) >= input.nowMs);
			assert.ok(result.chargeEndIso == null || Date.parse(result.chargeEndIso) <= Date.parse(input.slots.at(-1)!.endIso));
		}
	});
	it("schaut über 24 Stunden hinaus: günstige Nacht heute, teure Spitze erst übermorgen", () => {
		const input = fixture();
		// Preise: Nacht (Tag 1, 03-05 Uhr UTC) sehr günstig, Spitze erst am Tag 2 Abend; sonst mittel.
		input.slots = input.slots.map((s, i) => {
			const h = (5 + i / 4);
			const hourOfDay = h % 24, day = Math.floor(h / 24);
			const cheap = day === 1 && hourOfDay >= 3 && hourOfDay < 5;
			const peak = day === 2 && hourOfDay >= 17 && hourOfDay < 19;
			return { ...s, pvKwh: 0.02, houseKwh: 0.09, importCt: cheap ? 20 : peak ? 90 : 45 };
		});
		const result = planBatteryPriceBridge(input);
		assert.equal(result.usable, true);
		assert.ok(result.gridEnergyKwh > 1, "lädt in der günstigen Nacht für die teure Spitze danach");
		assert.ok(Date.parse(result.chargeStartIso!) > input.nowMs);
	});
	it("hält die Batterie nicht dauerhaft: Halten endet vor der nächsten Nutzung und beginnt nach dem Laden", () => {
		const result = planBatteryPriceBridge(fixture());
		assert.equal(result.usable, true);
		if (result.holdStartIso && result.chargeEndIso) {
			assert.ok(Date.parse(result.holdStartIso) >= Date.parse(result.chargeEndIso) - 1);
			assert.ok(Date.parse(result.holdEndIso!) > Date.parse(result.holdStartIso));
		}
	});
	it("Prognosepreise bewerten die spätere Entladung, erlauben aber keine Netzladung", () => {
		const base = fixture();
		const build = (forecast: boolean) => {
			const input = { ...base };
			input.slots = base.slots.map((s, i) => {
				const h = 5 + i / 4, hourOfDay = h % 24, day = Math.floor(h / 24);
				const cheap = day === 1 && hourOfDay >= 3 && hourOfDay < 5;
				const lateExpensive = day === 2 && hourOfDay >= 6 && hourOfDay < 10;
				const published = day < 2;
				return { ...s, pvKwh: 0.02, houseKwh: 0.09,
					importCt: cheap ? 20 : lateExpensive ? 70 : 40,
					forecast: forecast && !published ? true : undefined,
					...(published || forecast ? {} : { importCt: null }) };
			});
			return planBatteryPriceBridge(input);
		};
		const withForecast = build(true);
		const withoutForecast = build(false);
		assert.equal(withForecast.usable, true);
		assert.ok(withForecast.gridEnergyKwh > withoutForecast.gridEnergyKwh,
			"die prognostizierte teure Phase erhöht die geplante Netzladung");
		assert.ok(Date.parse(withForecast.chargeEndIso!) < Date.parse("2026-11-11T00:00:00Z"),
			"geladen wird nur in veröffentlichten Slots");
	});
});

describe("Preisbrücke: Ladekurve und Mindestvorteil", () => {
	it("mit Ladekurve wird je Viertelstunde höchstens die Kurvenleistung geladen", () => {
		const f = { ...fixture(), socPct: 92, maxSocPct: 100, wearCtPerKwh: 0, chargeEfficiency: 0.98, dischargeEfficiency: 0.98 };
		// nur eine günstige Viertelstunde, danach sehr teuer
		f.slots = f.slots.map((s, i) => ({ ...s, pvKwh: 0, houseKwh: i <= 4 ? 0 : s.houseKwh, importCt: i === 4 ? 5 : 90 }));
		const fast = planBatteryPriceBridge({ ...f, gentleCharge: false });
		const gentle = planBatteryPriceBridge({ ...f, gentleCharge: true });
		assert.ok(fast.usable && gentle.usable, `${fast.reasonDe} | ${gentle.reasonDe}`);
		assert.ok(gentle.gridEnergyKwh < fast.gridEnergyKwh, `${gentle.gridEnergyKwh} < ${fast.gridEnergyKwh}`);
	});
	it("kleiner Vorteil je kWh: keine Netzladung", () => {
		const f = fixture();
		// kaum Preisunterschied
		f.slots = f.slots.map((s) => ({ ...s, importCt: (s.importCt ?? 50) > 60 ? 33 : 30 }));
		const d = planBatteryPriceBridge({ ...f, wearCtPerKwh: 0, chargeEfficiency: 0.99, dischargeEfficiency: 0.99 });
		assert.equal(d.gridEnergyKwh, 0);
	});
});

describe("Auto und Batterie gleichzeitig am Netz", () => {
	function build(limitW: number | null) {
		const f = fixture();
		const base = golden002Input();
		const slots = f.slots.map(s => ({ startIso: s.startIso, endIso: s.endIso }));
		const input = {
			...base,
			time: { ...base.time, nowIso: new Date(f.nowMs).toISOString(), horizonStartIso: slots[0]!.startIso,
				horizonEndIso: slots.at(-1)!.endIso, slots },
			pv: { ...base.pv, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
				energyKwh: s.pvKwh, forecastPowerW: s.pvKwh! * 4000, observedPowerW: null })) },
			houseLoad: { ...base.houseLoad, slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
				energyKwh: s.houseKwh, forecastPowerW: s.houseKwh! * 4000, observedPowerW: null })) },
			prices: { ...base.prices, source: "dynamic_tariff" as const, gridImportLimitW: limitW,
				slots: f.slots.map(s => ({ slot: { startIso: s.startIso, endIso: s.endIso },
					importCtPerKwh: s.importCt, exportCtPerKwh: 9, gridImportAllowed: true })) },
			battery: { ...base.battery, socPct: 20, nightReserveKwh: 3.2, wearCtPerKwh: 5,
				chargeEfficiency: 0.95, dischargeEfficiency: 0.95, requiredChargeEnergyKwh: null },
			wallbox: {
				connectedNow: true,
				presenceWindows: [{ available: true, status: "available", source: "explicit", hard: true,
					startIso: slots[0]!.startIso, endIso: slots.at(-1)!.endIso }],
				presenceHardConstraint: true, vehicleProfileId: "ford_explorer", vehicleSocPct: 35, socSource: "direct",
				fallbackEnergyNeedKwh: null, vehicleCapacityKwh: 79, targetSocPct: 80, requiredEnergyKwh: 20,
				deadlineIso: "2026-11-09T16:00:00.000Z", energyGoalHard: true, minChargePowerW: 1380,
				maxChargePowerW: 11000, chargeLossFactor: 1.05, evccExecutionMaster: true, evccChargeMode: "now",
				batteryHoldRequested: true, uncertainty: base.pv.uncertainty, freshness: base.pv.freshness,
			},
		};
		return allocateUnifiedDayPlan(input as unknown as Parameters<typeof allocateUnifiedDayPlan>[0]);
	}
	function sameSlot(plan: ReturnType<typeof build>): { n: number; maxKwh: number } {
		const per = new Map<string, { wb: number; bat: number }>();
		for (const a of plan.allocations) {
			if (a.energySource !== "grid" && a.energySource !== "mixed") continue;
			if (a.kind !== "wallbox" && a.kind !== "battery_charge") continue;
			const e = per.get(a.slot.startIso) ?? { wb: 0, bat: 0 };
			if (a.kind === "wallbox") e.wb += a.allocatedEnergyKwh; else e.bat += a.allocatedEnergyKwh;
			per.set(a.slot.startIso, e);
		}
		const both = [...per.values()].filter(e => e.wb > 0.01 && e.bat > 0.01);
		return { n: both.length, maxKwh: Math.max(0, ...both.map(e => e.wb + e.bat)) };
	}
	it("ohne eingestellte Grenze nie im selben Zeitfenster", () => {
		assert.equal(sameSlot(build(null)).n, 0);
	});
	it("mit Grenze laden Auto und Batterie gemeinsam, ohne die Grenze zu überschreiten", () => {
		const plan = build(22000);
		const r = sameSlot(plan);
		assert.ok(plan.batteryPriceBridge?.usable, "Preisbrücke trotz Fahrzeug-Hold aktiv");
		assert.ok(r.n > 0, "gleichzeitiges Laden geplant");
		assert.ok(r.maxKwh <= 22000 * 0.25 / 1000 + 0.01, `Grenze eingehalten: ${r.maxKwh}`);
	});
});

import { gridLimitFromForecastSlots } from "./from_forecast_context";
describe("Netzbezugsgrenze aus den Planungs-Slots", () => {
	it("nimmt die kleinste geführte Grenze, ignoriert leere Werte", () => {
		const slots = [{ gridMaxImportPowerW: null }, { gridMaxImportPowerW: 30000 }, { gridMaxImportPowerW: 22000 }] as unknown as Parameters<typeof gridLimitFromForecastSlots>[0];
		assert.equal(gridLimitFromForecastSlots(slots), 22000);
		assert.equal(gridLimitFromForecastSlots([{ gridMaxImportPowerW: null }] as unknown as Parameters<typeof gridLimitFromForecastSlots>[0]), null);
	});
});
