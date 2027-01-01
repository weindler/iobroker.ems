"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const blend_1 = require("./blend");
const bias_model_1 = require("./bias_model");
(0, node_test_1.describe)("Preisprognose mischen", () => {
    (0, node_test_1.it)("Gewicht nach Fehler², Mindestanteil 20 %", () => {
        const w = (0, blend_1.blendWeights)({ efMaeCt: 3, efDays: 20, akkMaeCt: 2, akkDays: 14 });
        strict_1.default.ok(w.akk > 0.65 && w.akk < 0.75, JSON.stringify(w));
        strict_1.default.equal(Math.round((w.ef + w.akk) * 1000), 1000);
        const x = (0, blend_1.blendWeights)({ efMaeCt: 10, efDays: 20, akkMaeCt: 1, akkDays: 14 });
        strict_1.default.equal(x.ef, 0.2);
    });
    (0, node_test_1.it)("zu wenig Tage oder kein Fehler → keine Mischung", () => {
        strict_1.default.equal((0, blend_1.blendWeights)({ efMaeCt: 3, efDays: 5, akkMaeCt: 2, akkDays: 14 }), null);
        strict_1.default.equal((0, blend_1.blendWeights)({ efMaeCt: null, efDays: 20, akkMaeCt: 2, akkDays: 14 }), null);
    });
    (0, node_test_1.it)("veröffentlichte Preise bleiben, Prognose wird gemischt", () => {
        const ef = [
            { slotStartMs: 0, priceCtPerKwh: 30 },
            { slotStartMs: 900_000, priceCtPerKwh: 20, origin: "forecast" },
            { slotStartMs: 1_800_000, priceCtPerKwh: 22, origin: "forecast" },
        ];
        const akk = [
            { slotStartMs: 0, priceCtPerKwh: 99, origin: "forecast" },
            { slotStartMs: 900_000, priceCtPerKwh: 30, origin: "forecast" },
            { slotStartMs: 2_700_000, priceCtPerKwh: 40, origin: "forecast" },
        ];
        const out = (0, blend_1.blendPriceSlots)(ef, akk, { ef: 0.5, akk: 0.5 });
        strict_1.default.deepEqual(out.map((s) => s.priceCtPerKwh), [30, 25, 22, 40]);
        strict_1.default.equal(out[0].origin, undefined);
    });
    (0, node_test_1.it)("Feiertage zählen wie Sonntag", () => {
        strict_1.default.ok((0, blend_1.isGermanNationalHoliday)("2027-01-01"));
        strict_1.default.ok((0, blend_1.isGermanNationalHoliday)("2027-03-26")); // Karfreitag 2027
        strict_1.default.ok((0, blend_1.isGermanNationalHoliday)("2027-03-29")); // Ostermontag
        strict_1.default.ok((0, blend_1.isGermanNationalHoliday)("2027-05-06")); // Himmelfahrt
        strict_1.default.ok((0, blend_1.isGermanNationalHoliday)("2027-05-17")); // Pfingstmontag
        strict_1.default.ok(!(0, blend_1.isGermanNationalHoliday)("2027-01-04"));
        strict_1.default.equal((0, bias_model_1.dayTypeOf)("2027-01-01"), "sonntag");
        strict_1.default.equal((0, bias_model_1.dayTypeOf)("2027-01-04"), "werktag");
        strict_1.default.equal((0, bias_model_1.dayTypeOf)("2027-01-02"), "samstag");
    });
});
