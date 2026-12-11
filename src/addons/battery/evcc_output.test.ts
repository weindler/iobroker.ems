import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	decideEvccBatteryMode,
	EVCC_MODE_KEEPALIVE_MS,
	EVCC_OUTPUT_INITIAL,
	evccSelectValueForMode,
	resolveEvccSelectValue,
	evccSelectOptionsFromObject,
	writeEvccBatteryMode,
	releaseEvccBatteryModeIfOwned,
	isEvccLiveOwned,
	__resetEvccLiveOwnedForTest,
	planEvccOutputStep,
} from "./evcc_output";

describe("evcc-Batteriemodus", () => {
	it("Netzladen → charge, Hold/Reserve → hold, sonst nichts", () => {
		assert.equal(decideEvccBatteryMode({ intent: { action: "grid_charge", energySource: "grid" }, externalAuthority: false }).mode, "charge");
		assert.equal(decideEvccBatteryMode({ intent: { action: "charge", energySource: "grid" }, externalAuthority: false }).mode, "charge");
		assert.equal(decideEvccBatteryMode({ intent: { action: "charge", energySource: "pv" }, externalAuthority: false }).mode, null);
		assert.equal(decideEvccBatteryMode({ intent: { action: "hold", energySource: "unknown" }, externalAuthority: false }).mode, "hold");
		assert.equal(decideEvccBatteryMode({ intent: { action: "protect_reserve", energySource: "unknown" }, externalAuthority: false }).mode, "hold");
		assert.equal(decideEvccBatteryMode({ intent: { action: "self_consumption", energySource: "unknown" }, externalAuthority: false }).mode, null);
	});

	it("Netzladen stoppt beim Ladeziel und startet erst 2 Punkte darunter neu", () => {
		const base = { intent: { action: "grid_charge" as const, energySource: "grid" as const, targetSocPct: 34 }, externalAuthority: false };
		assert.equal(decideEvccBatteryMode({ ...base, socPct: 30, currentlyCharging: true }).mode, "charge");
		assert.equal(decideEvccBatteryMode({ ...base, socPct: 34, currentlyCharging: true }).mode, null);
		assert.equal(decideEvccBatteryMode({ ...base, socPct: 95, currentlyCharging: true }).mode, null);
		assert.equal(decideEvccBatteryMode({ ...base, socPct: 33, currentlyCharging: false }).mode, null);
		assert.equal(decideEvccBatteryMode({ ...base, socPct: 32, currentlyCharging: false }).mode, "charge");
		assert.equal(decideEvccBatteryMode({ ...base, socPct: null, currentlyCharging: false }).mode, "charge");
	});

	it("externe Steuerung (Tibber/evcc) → EMS schreibt nichts", () => {
		const d = decideEvccBatteryMode({ intent: { action: "hold", energySource: "unknown" }, externalAuthority: true });
		assert.equal(d.mode, null);
	});

	it("Änderung sofort, gleicher Modus nur als Keepalive, Freigabe einmalig", () => {
		let st = EVCC_OUTPUT_INITIAL;
		let r = planEvccOutputStep("hold", st, 1_000);
		assert.equal(r.write, "hold");
		st = r.next;
		r = planEvccOutputStep("hold", st, 1_000 + EVCC_MODE_KEEPALIVE_MS - 1);
		assert.equal(r.write, null);
		r = planEvccOutputStep("hold", st, 1_000 + EVCC_MODE_KEEPALIVE_MS);
		assert.equal(r.write, "hold");
		st = r.next;
		r = planEvccOutputStep(null, st, 100_000);
		assert.equal(r.write, "normal");
		st = r.next;
		r = planEvccOutputStep(null, st, 110_000);
		assert.equal(r.write, null);
	});

	it("nie geschrieben und nichts gewünscht → nichts", () => {
		assert.equal(planEvccOutputStep(null, EVCC_OUTPUT_INITIAL, 5).write, null);
	});

	it("Select-Namen: neu ohne Optionen, sonst passend zur ha-evcc-Version", () => {
		assert.equal(evccSelectValueForMode("normal"), "evccunknown");
		assert.equal(evccSelectValueForMode("hold"), "holddischarge");
		assert.equal(evccSelectValueForMode("charge"), "charge");
		const alt = ["null", "unknown", "normal", "hold", "charge", "holdcharge"];
		assert.equal(resolveEvccSelectValue("normal", alt), "unknown");
		assert.equal(resolveEvccSelectValue("hold", alt), "hold");
		const neu = ["null", "evccunknown", "normal", "holddischarge", "charge", "holdcharge"];
		assert.equal(resolveEvccSelectValue("normal", neu), "evccunknown");
		assert.equal(resolveEvccSelectValue("hold", neu), "holddischarge");
		assert.deepEqual(evccSelectOptionsFromObject({ common: { states: { evccunknown: "x", charge: "y" } } })?.includes("evccunknown"), true);
		assert.equal(evccSelectOptionsFromObject({ common: {} }), null);
	});

	it("Freigabe nur nach echtem Live-Write und schreibt unknown", async () => {
		__resetEvccLiveOwnedForTest();
		const sets: Array<[string, unknown]> = [];
		const host = {
			getForeignStateAsync: async () => ({ val: "charge", ack: true, ts: 0, lc: 0, from: "x" }),
			setForeignStateAsync: async (id: string, st: unknown) => {
				sets.push([id, st]);
			},
			log: { debug: () => undefined, warn: () => undefined, info: () => undefined, error: () => undefined },
		} as unknown as Parameters<typeof writeEvccBatteryMode>[0];
		// Nichts live geschrieben → keine Freigabe.
		assert.equal(await releaseEvccBatteryModeIfOwned(host, "hass.0.sel", "t"), false);
		assert.equal(sets.length, 0);
		// Dryrun-Write setzt keine Hoheit.
		await writeEvccBatteryMode(host, { stateId: "hass.0.sel", mode: "charge", live: false, reason: "t" });
		assert.equal(isEvccLiveOwned(), false);
		// Live-Write charge → Hoheit, Freigabe schreibt unknown und löst sie wieder.
		await writeEvccBatteryMode(host, { stateId: "hass.0.sel", mode: "charge", live: true, reason: "t" });
		assert.equal(isEvccLiveOwned(), true);
		assert.equal(await releaseEvccBatteryModeIfOwned(host, "hass.0.sel", "t"), true);
		assert.equal(isEvccLiveOwned(), false);
		const last = sets[sets.length - 1]!;
		assert.equal(JSON.stringify(last[1]).includes("evccunknown"), true);
	});
});
