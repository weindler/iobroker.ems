import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideManualCharge } from "./manual_charge";

describe("decideManualCharge", () => {
	it("aus: nichts tun", () => {
		const d = decideManualCharge({ enabled: false, targetSocPct: 80, socPct: 30 });
		assert.deepEqual([d.charge, d.reset], [false, false]);
	});
	it("an und unter Ziel: laden", () => {
		const d = decideManualCharge({ enabled: true, targetSocPct: 80, socPct: 30 });
		assert.deepEqual([d.charge, d.reset], [true, false]);
	});
	it("Ziel erreicht: stoppen und Schalter zurücksetzen", () => {
		const d = decideManualCharge({ enabled: true, targetSocPct: 80, socPct: 80 });
		assert.deepEqual([d.charge, d.reset], [false, true]);
	});
	it("ungültiges Ziel: nicht laden, zurücksetzen", () => {
		const d = decideManualCharge({ enabled: true, targetSocPct: 5, socPct: 30 });
		assert.deepEqual([d.charge, d.reset], [false, true]);
	});
	it("Ladestand unbekannt: nicht laden, Schalter bleibt", () => {
		const d = decideManualCharge({ enabled: true, targetSocPct: 80, socPct: null });
		assert.deepEqual([d.charge, d.reset], [false, false]);
	});
});
