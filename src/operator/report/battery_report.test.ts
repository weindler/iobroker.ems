import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { appendEntry, nightWindow, summarize, zonedMs, type ReportEntry } from "./battery_report";

const TZ = "Europe/Berlin";
const e = (t: string, o: Partial<ReportEntry> = {}): ReportEntry => ({
	t, soc: 20, evcc: "normal", ems: "dryrun", why: "daily_plan_zero", price: 40, plan: [], snow: 1, pv: 0, topoff: 8, ...o,
});

describe("battery_report", () => {
	it("zonedMs rechnet Winterzeit (UTC+1) richtig um", () => {
		assert.equal(new Date(zonedMs(2026, 12, 8, 20, 0, TZ)).toISOString(), "2026-12-08T19:00:00.000Z");
	});
	it("Nachtfenster: abends laufend, tagsüber die letzte Nacht", () => {
		const evening = nightWindow(Date.parse("2026-12-08T20:30:00Z"), TZ);
		assert.equal(new Date(evening.startMs).toISOString(), "2026-12-08T19:00:00.000Z");
		assert.equal(new Date(evening.endMs).toISOString(), "2026-12-09T08:00:00.000Z");
		const afternoon = nightWindow(Date.parse("2026-12-09T14:00:00Z"), TZ);
		assert.equal(new Date(afternoon.startMs).toISOString(), "2026-12-08T19:00:00.000Z");
		assert.equal(new Date(afternoon.endMs).toISOString(), "2026-12-09T08:00:00.000Z");
	});
	it("appendEntry hält Mindestabstand und Höchstalter ein", () => {
		const now = Date.parse("2026-12-09T10:00:00Z");
		let log = appendEntry([], e("2026-12-09T09:50:00Z"), now);
		log = appendEntry(log, e("2026-12-09T09:55:00Z"), now);
		assert.equal(log.length, 1);
		log = appendEntry(log, e("2026-12-09T10:10:00Z"), now + 600_000);
		assert.equal(log.length, 2);
		const old = appendEntry([e("2026-12-06T10:00:00Z")], e("2026-12-09T10:00:00Z"), now);
		assert.equal(old.length, 1);
	});
	it("Zusammenfassung vergleicht Plan und Ergebnis der Nacht", () => {
		const log: ReportEntry[] = [
			e("2026-12-08T18:00:00Z", { soc: 16, plan: [["2026-12-09T02:00:00.000Z", 1], ["2026-12-09T02:15:00.000Z", 1]] }),
			e("2026-12-09T02:00:00Z", { soc: 16, evcc: "charge" }),
			e("2026-12-09T02:15:00Z", { soc: 30, evcc: "charge" }),
			e("2026-12-09T02:30:00Z", { soc: 42, evcc: "normal" }),
			e("2026-12-09T14:00:00Z", { soc: 40, pv: 1.2 }),
		];
		const text = summarize(log, Date.parse("2026-12-09T14:00:00Z"), TZ);
		assert.match(text, /EMS plante .* Netzladung: 03:00–03:30 \(2,0 kWh\)/);
		assert.match(text, /16 % → 42 %/);
		assert.match(text, /evcc lud im Modus „charge“: 03:00–03:30/);
	});
	it("ohne Daten kommt ein Hinweis", () => {
		assert.match(summarize([], 0, TZ), /Noch keine Daten/);
	});
});
