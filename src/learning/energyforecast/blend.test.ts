import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { blendPriceSlots, blendWeights, isGermanNationalHoliday } from "./blend";
import { dayTypeOf } from "./bias_model";

describe("Preisprognose mischen", () => {
	it("Gewicht nach Fehler², Mindestanteil 20 %", () => {
		const w = blendWeights({ efMaeCt: 3, efDays: 20, akkMaeCt: 2, akkDays: 14 })!;
		assert.ok(w.akk > 0.65 && w.akk < 0.75, JSON.stringify(w));
		assert.equal(Math.round((w.ef + w.akk) * 1000), 1000);
		const x = blendWeights({ efMaeCt: 10, efDays: 20, akkMaeCt: 1, akkDays: 14 })!;
		assert.equal(x.ef, 0.2);
	});
	it("zu wenig Tage oder kein Fehler → keine Mischung", () => {
		assert.equal(blendWeights({ efMaeCt: 3, efDays: 5, akkMaeCt: 2, akkDays: 14 }), null);
		assert.equal(blendWeights({ efMaeCt: null, efDays: 20, akkMaeCt: 2, akkDays: 14 }), null);
	});
	it("veröffentlichte Preise bleiben, Prognose wird gemischt", () => {
		const ef = [
			{ slotStartMs: 0, priceCtPerKwh: 30 },
			{ slotStartMs: 900_000, priceCtPerKwh: 20, origin: "forecast" as const },
			{ slotStartMs: 1_800_000, priceCtPerKwh: 22, origin: "forecast" as const },
		];
		const akk = [
			{ slotStartMs: 0, priceCtPerKwh: 99, origin: "forecast" as const },
			{ slotStartMs: 900_000, priceCtPerKwh: 30, origin: "forecast" as const },
			{ slotStartMs: 2_700_000, priceCtPerKwh: 40, origin: "forecast" as const },
		];
		const out = blendPriceSlots(ef as never, akk as never, { ef: 0.5, akk: 0.5 });
		assert.deepEqual(out.map((s) => s.priceCtPerKwh), [30, 25, 22, 40]);
		assert.equal(out[0]!.origin, undefined);
	});
	it("Feiertage zählen wie Sonntag", () => {
		assert.ok(isGermanNationalHoliday("2027-01-01"));
		assert.ok(isGermanNationalHoliday("2027-03-26")); // Karfreitag 2027
		assert.ok(isGermanNationalHoliday("2027-03-29")); // Ostermontag
		assert.ok(isGermanNationalHoliday("2027-05-06")); // Himmelfahrt
		assert.ok(isGermanNationalHoliday("2027-05-17")); // Pfingstmontag
		assert.ok(!isGermanNationalHoliday("2027-01-04"));
		assert.equal(dayTypeOf("2027-01-01"), "sonntag");
		assert.equal(dayTypeOf("2027-01-04"), "werktag");
		assert.equal(dayTypeOf("2027-01-02"), "samstag");
	});
});
