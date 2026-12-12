import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStatisticsReport, weekStartKey } from "./report";
import { emptyDayRecord } from "./persist";
import type { StatisticsDayRecord } from "./types";

function day(key: string, ev: { kwh: number; pv?: number; cost?: number | null }, home?: Partial<StatisticsDayRecord["home"]>): StatisticsDayRecord {
	const d = emptyDayRecord(key);
	d.mobility.homeGridKwh = ev.kwh - (ev.pv ?? 0);
	d.mobility.homePvKwh = ev.pv ?? 0;
	d.mobility.homeGridCostEur = ev.cost === undefined ? null : ev.cost;
	d.mobility.provisionalCostEur = ev.cost === undefined ? undefined : ev.cost;
	Object.assign(d.home, home ?? {});
	return d;
}

describe("Tagesbericht-Statistik", () => {
	it("Wochenbeginn ist Montag", () => {
		assert.equal(weekStartKey("2026-12-13"), "2026-12-07"); // Sonntag
		assert.equal(weekStartKey("2026-12-07"), "2026-12-07"); // Montag
	});
	it("gestern, Woche, Monat, Jahr enden gestern; Ø-Preis aus Kosten/kWh", () => {
		const days: Record<string, StatisticsDayRecord> = {
			"2026-11-30": day("2026-11-30", { kwh: 10, cost: 3 }),
			"2026-12-08": day("2026-12-08", { kwh: 20, pv: 5, cost: 5 }),
			"2026-12-12": day("2026-12-12", { kwh: 10, cost: 2.8 }, { gridImportKwh: 6.1, dynamicCostEur: 2.21, gridExportKwh: 0.3, feedInCreditEur: 0.02 }),
			"2026-12-13": day("2026-12-13", { kwh: 99, cost: 99 }), // heute: zählt nicht
		};
		const r = buildStatisticsReport(days, "2026-12-13");
		assert.equal(r.yesterdayKey, "2026-12-12");
		assert.equal(r.ev.yesterday.kwh, 10);
		assert.equal(r.ev.yesterday.avgCt, 28);
		assert.equal(r.ev.week.fromKey, "2026-12-07");
		assert.equal(r.ev.week.kwh, 30);
		assert.equal(r.ev.week.pvKwh, 5);
		assert.equal(r.ev.week.costEur, 7.8);
		assert.equal(r.ev.month.kwh, 30);
		assert.equal(r.ev.year.kwh, 40);
		assert.equal(r.home.gridImportKwh, 6.1);
		assert.equal(r.home.gridImportEur, 2.21);
	});
	it("fehlender Preis an einem Ladetag → Kosten unbekannt statt zu niedrig", () => {
		const days = {
			"2026-12-10": day("2026-12-10", { kwh: 10, cost: 3 }),
			"2026-12-11": day("2026-12-11", { kwh: 5 }),
		};
		const r = buildStatisticsReport(days, "2026-12-12");
		assert.equal(r.ev.week.kwh, 15);
		assert.equal(r.ev.week.costEur, null);
		assert.equal(r.ev.week.avgCt, null);
	});
});
