import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateSnow, snowFactorForDayIndex, SNOW_NONE } from "./pv_snow";

describe("pv_snow", () => {
	it("erkennt Abdeckung bei sehr geringem Ertrag", () => {
		const s = evaluateSnow(SNOW_NONE, 1.2, 0.05);
		assert.equal(s.suspected, true);
		assert.equal(s.factor, 0.05);
		assert.match(s.reasonDe, /Schnee/);
	});
	it("tut nichts bei zu wenig Evidenz", () => {
		assert.deepEqual(evaluateSnow(SNOW_NONE, 0.5, 0), SNOW_NONE);
		assert.deepEqual(evaluateSnow(SNOW_NONE, null, 0), SNOW_NONE);
	});
	it("normaler Ertrag löst keine Abdeckung aus", () => {
		assert.equal(evaluateSnow(SNOW_NONE, 1.5, 0.9).suspected, false);
		assert.equal(evaluateSnow(SNOW_NONE, 1.5, 0.3).suspected, false);
	});
	it("bleibt bestehen bei wenig Evidenz und endet erst bei klar normalem Ertrag", () => {
		const on = evaluateSnow(SNOW_NONE, 1.5, 0);
		assert.equal(evaluateSnow(on, 0.4, 0.4).suspected, true);
		assert.equal(evaluateSnow(on, 1.5, 0.45).suspected, true);
		const off = evaluateSnow(on, 1.5, 1.0);
		assert.equal(off.suspected, false);
		assert.equal(off.factor, 1);
	});
	it("Faktor je Tag: morgen voll, übermorgen halb, danach keiner", () => {
		assert.equal(snowFactorForDayIndex(0.1, 1), 0.1);
		assert.equal(snowFactorForDayIndex(0.1, 2), 0.55);
		assert.equal(snowFactorForDayIndex(0.1, 3), 1);
		assert.equal(snowFactorForDayIndex(null, 1), 1);
		assert.equal(snowFactorForDayIndex(1, 1), 1);
	});
});
