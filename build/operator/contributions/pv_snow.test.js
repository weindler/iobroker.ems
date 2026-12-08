"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const pv_snow_1 = require("./pv_snow");
(0, node_test_1.describe)("pv_snow", () => {
    (0, node_test_1.it)("erkennt Abdeckung bei sehr geringem Ertrag", () => {
        const s = (0, pv_snow_1.evaluateSnow)(pv_snow_1.SNOW_NONE, 1.2, 0.05);
        strict_1.default.equal(s.suspected, true);
        strict_1.default.equal(s.factor, 0.05);
        strict_1.default.match(s.reasonDe, /Schnee/);
    });
    (0, node_test_1.it)("tut nichts bei zu wenig Evidenz", () => {
        strict_1.default.deepEqual((0, pv_snow_1.evaluateSnow)(pv_snow_1.SNOW_NONE, 0.5, 0), pv_snow_1.SNOW_NONE);
        strict_1.default.deepEqual((0, pv_snow_1.evaluateSnow)(pv_snow_1.SNOW_NONE, null, 0), pv_snow_1.SNOW_NONE);
    });
    (0, node_test_1.it)("normaler Ertrag löst keine Abdeckung aus", () => {
        strict_1.default.equal((0, pv_snow_1.evaluateSnow)(pv_snow_1.SNOW_NONE, 1.5, 0.9).suspected, false);
        strict_1.default.equal((0, pv_snow_1.evaluateSnow)(pv_snow_1.SNOW_NONE, 1.5, 0.3).suspected, false);
    });
    (0, node_test_1.it)("bleibt bestehen bei wenig Evidenz und endet erst bei klar normalem Ertrag", () => {
        const on = (0, pv_snow_1.evaluateSnow)(pv_snow_1.SNOW_NONE, 1.5, 0);
        strict_1.default.equal((0, pv_snow_1.evaluateSnow)(on, 0.4, 0.4).suspected, true);
        strict_1.default.equal((0, pv_snow_1.evaluateSnow)(on, 1.5, 0.45).suspected, true);
        const off = (0, pv_snow_1.evaluateSnow)(on, 1.5, 1.0);
        strict_1.default.equal(off.suspected, false);
        strict_1.default.equal(off.factor, 1);
    });
    (0, node_test_1.it)("Faktor je Tag: morgen voll, übermorgen halb, danach keiner", () => {
        strict_1.default.equal((0, pv_snow_1.snowFactorForDayIndex)(0.1, 1), 0.1);
        strict_1.default.equal((0, pv_snow_1.snowFactorForDayIndex)(0.1, 2), 0.55);
        strict_1.default.equal((0, pv_snow_1.snowFactorForDayIndex)(0.1, 3), 1);
        strict_1.default.equal((0, pv_snow_1.snowFactorForDayIndex)(null, 1), 1);
        strict_1.default.equal((0, pv_snow_1.snowFactorForDayIndex)(1, 1), 1);
    });
});
