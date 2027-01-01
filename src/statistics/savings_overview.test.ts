import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSavingsOverview } from "./savings_overview";

const base = {
	daysTotal: 31, daysMeasured: 31, coveragePct: 98, houseConsumptionKwh: 400, evHomeChargedKwh: 100,
	compareTariffCtPerKwh: 30, fixedTariffCostEur: 30 * 2 + 15, fixedTariffImportKwh: 200,
	dynamicCostEur: 50, feedInCreditEur: 5, gridRewardsCreditEur: 3, publicInvoicedEur: 0, iceCostEur: 90, running: false,
};

describe("Gesamtersparnis", () => {
	it("Vergleichswelt minus tatsächlich bezahlt", () => {
		const r = buildSavingsOverview(base);
		// Haus ohne Auto 300 kWh × 30 ct = 90 € + Grundpreis 15 € = 105 €; Sprit 90 € → 195 €.
		assert.equal(r.electricityWithoutEur, 105);
		assert.equal(r.withoutEur, 195);
		assert.equal(r.paidEur, 42);
		assert.equal(r.savingEur, 153);
		assert.equal(r.yearProjectionEur, Math.round((153 / 31) * 365));
	});
	it("Lücken in der Messung: keine Summe", () => {
		const r = buildSavingsOverview({ ...base, daysMeasured: 20 });
		assert.equal(r.savingEur, null);
		assert.match(r.noteDe, /20 von 31 Tagen/);
	});
	it("kurzer Zeitraum: keine Hochrechnung", () => {
		const r = buildSavingsOverview({ ...base, daysTotal: 7, daysMeasured: 7 });
		assert.ok(r.savingEur !== null);
		assert.equal(r.yearProjectionEur, null);
	});
});
