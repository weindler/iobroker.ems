import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { basePlan } from "./fixtures";
import type { UnifiedAllocationCell } from "./types";
import { freezeCurrentQuarterAllocations, quarterReplanDue } from "./quarter_freeze";

const T = (hhmmss: string) => Date.parse(`2026-12-13T${hhmmss}Z`);

function cell(kind: UnifiedAllocationCell["kind"], startIso: string, powerW: number): UnifiedAllocationCell {
	const s = Date.parse(startIso);
	return {
		slot: { startIso, endIso: new Date(s + 15 * 60_000).toISOString() } as UnifiedAllocationCell["slot"],
		consumerId: kind,
		kind,
		allocatedPowerW: powerW,
		allocatedEnergyKwh: powerW / 4000,
		energySource: "grid",
		constraintIds: [],
		reasonCodes: [],
	};
}

describe("Viertelstunden-Takt Batterie/Wallbox", () => {
	it("Replan kurz vor dem nächsten Viertel fällig, sonst nicht", () => {
		// letzter Plan 05:00:40 (für Viertel 05:00)
		assert.equal(quarterReplanDue(T("05:00:40"), T("05:06:47")), false);
		assert.equal(quarterReplanDue(T("05:00:40"), T("05:13:10")), false);
		assert.equal(quarterReplanDue(T("05:00:40"), T("05:13:40")), true);
		// danach (Plan 05:13:40) nicht nochmal im selben Fenster und nicht im neuen Viertel
		assert.equal(quarterReplanDue(T("05:13:40"), T("05:14:40")), false);
		assert.equal(quarterReplanDue(T("05:13:40"), T("05:20:00")), false);
		// Tick verpasst: Viertel ohne eigenen Plan → sofort
		assert.equal(quarterReplanDue(T("05:00:40"), T("05:16:00")), true);
	});

	it("Zwischen-Replan mitten im Viertel löscht die Batterie-Ladung nicht (Fall 13.12. 06:06)", () => {
		const prev = basePlan({
			allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200), cell("wallbox", "2026-12-13T05:00:00.000Z", 9200)],
		});
		const next = basePlan({
			allocations: [cell("battery_charge", "2026-12-13T05:15:00.000Z", 4200), cell("immersion_heater", "2026-12-13T05:00:00.000Z", 2000)],
		});
		const r = freezeCurrentQuarterAllocations({
			previous: prev,
			previousCreatedAtMs: T("05:00:02"),
			next,
			nowMs: T("05:06:47"),
			vehicleConnected: true,
			unfreeze: false,
		});
		assert.equal(r.frozen, true);
		const now = r.plan.allocations.filter((c) => c.slot.startIso.startsWith("2026-12-13T05:00"));
		assert.ok(now.some((c) => c.kind === "battery_charge" && c.allocatedPowerW === 4200));
		assert.ok(now.some((c) => c.kind === "wallbox"));
		assert.ok(now.some((c) => c.kind === "immersion_heater"), "Heizstab darf neu geplant werden");
		// spätere Viertel kommen aus dem neuen Plan
		assert.ok(r.plan.allocations.some((c) => c.kind === "battery_charge" && c.slot.startIso.startsWith("2026-12-13T05:15")));
	});

	it("Zwischen-Replan kann auch keine neue Ladung mitten im Viertel einschieben", () => {
		const prev = basePlan({ allocations: [] });
		const next = basePlan({ allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200)] });
		const r = freezeCurrentQuarterAllocations({
			previous: prev, previousCreatedAtMs: T("04:59:40"), next, nowMs: T("05:07:00"), vehicleConnected: true, unfreeze: false,
		});
		assert.equal(r.plan.allocations.filter((c) => c.kind === "battery_charge").length, 0);
	});

	it("Viertelplan (Vorplan aus dem alten Viertel) legt neu fest", () => {
		const prev = basePlan({ allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200)] });
		const next = basePlan({ allocations: [] });
		const r = freezeCurrentQuarterAllocations({
			previous: prev, previousCreatedAtMs: T("04:40:00"), next, nowMs: T("05:00:40"), vehicleConnected: true, unfreeze: false,
		});
		assert.equal(r.frozen, false);
		assert.equal(r.plan.allocations.length, 0);
	});

	it("Auto abgesteckt: Wallbox-Zuteilung fällt sofort weg, Batterie bleibt", () => {
		const prev = basePlan({
			allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200), cell("wallbox", "2026-12-13T05:00:00.000Z", 9200)],
		});
		const r = freezeCurrentQuarterAllocations({
			previous: prev, previousCreatedAtMs: T("05:00:10"), next: basePlan({ allocations: [] }),
			nowMs: T("05:05:00"), vehicleConnected: false, unfreeze: false,
		});
		assert.ok(r.plan.allocations.some((c) => c.kind === "battery_charge"));
		assert.ok(!r.plan.allocations.some((c) => c.kind === "wallbox"));
	});

	it("Manueller Eingriff: neuer Plan gilt sofort", () => {
		const prev = basePlan({ allocations: [cell("battery_charge", "2026-12-13T05:00:00.000Z", 4200)] });
		const r = freezeCurrentQuarterAllocations({
			previous: prev, previousCreatedAtMs: T("05:00:10"), next: basePlan({ allocations: [] }),
			nowMs: T("05:05:00"), vehicleConnected: true, unfreeze: true,
		});
		assert.equal(r.plan.allocations.length, 0);
	});
	it("Halte-Entscheidung des laufenden Viertels bleibt wie zu Viertelbeginn", () => {
		const act = (action: "hold" | "normal") => ({
			usable: true, targetSocPct: null, gridEnergyKwh: 0, chargeStartIso: null, chargeEndIso: null,
			peakStartIso: null, holdStartIso: null, holdEndIso: null, reasonDe: "",
			slotActions: [
				{ startIso: "2026-12-13T05:00:00.000Z", endIso: "2026-12-13T05:15:00.000Z", action },
				{ startIso: "2026-12-13T05:15:00.000Z", endIso: "2026-12-13T05:30:00.000Z", action },
			],
		});
		const prev = basePlan({ allocations: [], batteryPriceBridge: act("hold") });
		const next = basePlan({ allocations: [], batteryPriceBridge: act("normal") });
		const r = freezeCurrentQuarterAllocations({
			previous: prev, previousCreatedAtMs: T("04:59:40"), next, nowMs: T("05:07:00"), vehicleConnected: true, unfreeze: false,
		});
		const acts = r.plan.batteryPriceBridge!.slotActions!;
		assert.equal(acts[0]!.action, "hold", "laufendes Viertel bleibt halten");
		assert.equal(acts[1]!.action, "normal", "nächstes Viertel aus dem neuen Plan");
	});
});
