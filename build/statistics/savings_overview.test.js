"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const savings_overview_1 = require("./savings_overview");
const base = {
    daysTotal: 31, daysMeasured: 31, coveragePct: 98, houseConsumptionKwh: 400, evHomeChargedKwh: 100,
    compareTariffCtPerKwh: 30, fixedTariffCostEur: 30 * 2 + 15, fixedTariffImportKwh: 200,
    dynamicCostEur: 50, feedInCreditEur: 5, gridRewardsCreditEur: 3, publicInvoicedEur: 0, iceCostEur: 90, running: false,
};
(0, node_test_1.describe)("Gesamtersparnis", () => {
    (0, node_test_1.it)("Vergleichswelt minus tatsächlich bezahlt", () => {
        const r = (0, savings_overview_1.buildSavingsOverview)(base);
        // Haus ohne Auto 300 kWh × 30 ct = 90 € + Grundpreis 15 € = 105 €; Sprit 90 € → 195 €.
        strict_1.default.equal(r.electricityWithoutEur, 105);
        strict_1.default.equal(r.withoutEur, 195);
        strict_1.default.equal(r.paidEur, 42);
        strict_1.default.equal(r.savingEur, 153);
        strict_1.default.equal(r.yearProjectionEur, Math.round((153 / 31) * 365));
    });
    (0, node_test_1.it)("Lücken in der Messung: keine Summe", () => {
        const r = (0, savings_overview_1.buildSavingsOverview)({ ...base, daysMeasured: 20 });
        strict_1.default.equal(r.savingEur, null);
        strict_1.default.match(r.noteDe, /20 von 31 Tagen/);
    });
    (0, node_test_1.it)("kurzer Zeitraum: keine Hochrechnung", () => {
        const r = (0, savings_overview_1.buildSavingsOverview)({ ...base, daysTotal: 7, daysMeasured: 7 });
        strict_1.default.ok(r.savingEur !== null);
        strict_1.default.equal(r.yearProjectionEur, null);
    });
});
