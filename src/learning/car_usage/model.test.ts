import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { describeCarUsageDe, emptyCarUsage, noteCarState, summarizeCarUsage, type CarUsageMemory } from "./model";

const TZ = "Europe/Berlin";
describe("Auto-Nutzung", () => {
	it("nur echte Wechsel werden Ereignisse", () => {
		let m: CarUsageMemory = emptyCarUsage();
		const a = noteCarState(m, true, 50, Date.UTC(2026, 11, 7, 17, 0), TZ);
		assert.equal(a.event, null);
		m = a.mem;
		const b = noteCarState(m, false, 80, Date.UTC(2026, 11, 8, 4, 40), TZ);
		assert.equal(b.event?.type, "unplug");
		assert.equal(b.event?.wd, 2);
		assert.equal(b.event?.min, 5 * 60 + 40);
	});
	it("Abfahrt (Median Mo–Fr) und Verbrauch pro Tag", () => {
		let m: CarUsageMemory = { ...emptyCarUsage(), prevConnected: true };
		// Di, Mi, Do: 05:40, 05:45, 05:50 abgesteckt; abends wieder angesteckt
		const days = [8, 9, 10];
		const deps = [[4, 40], [4, 45], [4, 50]];
		let soc = 90;
		days.forEach((d, i) => {
			m = noteCarState(m, false, soc, Date.UTC(2026, 11, d, deps[i]![0]!, deps[i]![1]!), TZ).mem;
			soc -= 7;
			m = noteCarState(m, true, soc, Date.UTC(2026, 11, d, 16, 0), TZ).mem;
		});
		const s = summarizeCarUsage(m.events);
		assert.equal(s.workdayDepartureMin, 5 * 60 + 45);
		assert.equal(s.workdayDepartureSamples, 3);
		assert.ok(s.socPerDay != null && s.socPerDay > 10);
		assert.match(describeCarUsageDe(s), /meist 05:45 Uhr/);
	});
});
