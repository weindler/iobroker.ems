import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { STATISTICS_STATES } from "./ensure_states.js";
import { __resetStatisticsForTest, tickStatistics, type StatisticsHost } from "./tick.js";
import { emptyDayRecord, emptyPersist, writeStatisticsPersist } from "./persist.js";
import { readCurrentStatistics } from "./archive.js";

it("carries real meter baselines across Berlin midnight and adapter restart", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ems-midnight-"));
	const states = new Map<string, ioBroker.State>();
	let meter = 100;
	const host: StatisticsHost = {
		config: { statistics_enabled: true, statistics_grid_import_energy_kwh_state: "meter.import" },
		getAbsolutePath: (category = "") => join(dir, category),
		getStateAsync: async id => states.get(id) ?? null,
		getForeignStateAsync: async id => id === "meter.import" ? ({ val: meter } as ioBroker.State) : null,
		setStateAsync: async (id, state) => { states.set(id, state as ioBroker.State); },
	};
	try {
		__resetStatisticsForTest();
		await tickStatistics(host, new Date("2026-09-26T21:59:30Z"));
		meter = 100.1;
		await tickStatistics(host, new Date("2026-09-26T22:00:30Z"));
		let archive = await readCurrentStatistics(join(dir, "statistics"));
		assert.equal(archive.days["2026-09-27"].home.gridImportKwh, 0.1);
		assert.equal(archive.days["2026-09-27"].boundaryEstimated, true);
		__resetStatisticsForTest();
		meter = 100.2;
		await tickStatistics(host, new Date("2026-09-26T22:01:30Z"));
		archive = await readCurrentStatistics(join(dir, "statistics"));
		assert.equal(archive.days["2026-09-27"].home.gridImportKwh, 0.2);
		assert.equal(archive.days["2026-09-26"].home.gridImportKwh, 0);
	} finally { __resetStatisticsForTest(); await rm(dir, { recursive: true, force: true }); }
});

it("berechnet Hausvergleich für alle auswählbaren Zeiträume aus gepaarten Tibber-Messwerten", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ems-stat-periods-"));
	const states = new Map<string, ioBroker.State>();
	const daily = [
		{ from: "2026-08-31T00:00:00Z", consumption: 10, totalCost: 2 },
		{ from: "2026-09-20T00:00:00Z", consumption: 20, totalCost: 4 },
		{ from: "2026-09-25T00:00:00Z", consumption: 30, totalCost: 6 },
		{ from: "2026-09-26T00:00:00Z", consumption: 40, totalCost: 8 },
	];
	const foreign = new Map<string, unknown>([
		["tibber.0.Consumption.jsonDaily", JSON.stringify(daily)],
		["tibber.0.Consumption.jsonMonthly", JSON.stringify([
			{ from: "2026-08-01T00:00:00Z", consumption: 100, totalCost: 20 },
		])],
	]);
	const host: StatisticsHost = {
		config: {
			statistics_enabled: true,
			statistics_start_date: "2026-08-01",
			statistics_tibber_json_daily_state: "tibber.0.Consumption.jsonDaily",
			statistics_compare_tariff_ct_per_kwh: 30,
			statistics_compare_tariff_monthly_base_eur: 0,
			statistics_grid_rewards_enabled: false,
		},
		getAbsolutePath: (category = "") => join(dir, category),
		getStateAsync: async (id) => states.get(id) ?? null,
		getForeignStateAsync: async (id) => foreign.has(id) ? ({ val: foreign.get(id) } as ioBroker.State) : null,
		setStateAsync: async (id, state) => { states.set(id, state as ioBroker.State); },
	};
	const expected: Record<string, number | null> = {
		today: 4,
		yesterday: 3,
		last_7_days: 9,
		this_month: 9,
		"month_2026-09": 9,
		"month_2026-08": 10,
		last_month: 10,
		this_quarter: 19,
		last_quarter: null,
		this_year: 19,
		last_year: null,
		year_2026: 19,
	};
	try {
		__resetStatisticsForTest();
		const ledger = emptyPersist(new Date("2026-09-26T12:00:00Z"));
		const olderChargingDay = emptyDayRecord("2026-08-22");
		olderChargingDay.mobility.homeGridKwh = 12.34;
		ledger.days["2026-08-22"] = olderChargingDay;
		await writeStatisticsPersist(join(dir, "statistics"), ledger);
		for (const [period, savings] of Object.entries(expected)) {
			states.set(STATISTICS_STATES.periodId, { val: period } as ioBroker.State);
			await tickStatistics(host, new Date("2026-09-26T12:00:00Z"));
			const comparison = JSON.parse(String(states.get(STATISTICS_STATES.homePeriodJson)?.val));
			assert.equal(comparison.savingsVsFixedEur, savings, period);
			if (period === "this_year") {
				const mobility = JSON.parse(String(states.get(STATISTICS_STATES.mobilityPeriodJson)?.val));
				assert.equal(mobility.monthlyBreakdown.length, 2);
				assert.equal(mobility.chargeRuns, undefined);
				assert.deepEqual(mobility.monthlyBreakdown.map((row: { month: string; homeSavingsEur: number | null }) =>
					[row.month, row.homeSavingsEur]), [["2026-08", 10], ["2026-09", 9]]);
				assert.equal(mobility.monthlyBreakdown[0].chargedKwh, 12.34);
				assert.equal(mobility.monthlyBreakdown[0].evCostEur, null);
			}
			if (period === "month_2026-08") {
				const mobility = JSON.parse(String(states.get(STATISTICS_STATES.mobilityPeriodJson)?.val));
				assert.deepEqual(mobility.legacyDailyCharges, [{ dateKey: "2026-08-22", chargedKwh: 12.34 }]);
				assert.equal(mobility.homeChargedKwh, 12.34);
				assert.equal(mobility.evTotalCostEur, null);
			}
		}
	} finally {
		__resetStatisticsForTest();
		await rm(dir, { recursive: true, force: true });
	}
});

it("Fall 1.1.2027: laufender Tag behält die Viertelstunden-Bewertung der Autoladung", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ems-stat-prov-"));
	const states = new Map<string, ioBroker.State>();
	const host: StatisticsHost = {
		config: { statistics_enabled: true },
		getAbsolutePath: (category = "") => join(dir, category),
		getStateAsync: async (id) => states.get(id) ?? null,
		getForeignStateAsync: async () => null,
		setStateAsync: async (id, state) => { states.set(id, state as ioBroker.State); },
	};
	try {
		__resetStatisticsForTest();
		const ledger = emptyPersist(new Date("2027-01-01T12:00:00Z"));
		const today = emptyDayRecord("2027-01-01");
		today.mobility.provisionalChargedKwh = 2.756;
		today.mobility.provisionalCostEur = 0.42;
		ledger.days["2027-01-01"] = today;
		await writeStatisticsPersist(join(dir, "statistics"), ledger);
		await tickStatistics(host, new Date("2027-01-01T12:00:00Z"));
		const archive = await readCurrentStatistics(join(dir, "statistics"));
		assert.equal(archive.days["2027-01-01"].mobility.provisionalCostEur, 0.42);
		assert.equal(archive.days["2027-01-01"].mobility.provisionalChargedKwh, 2.756);
	} finally {
		__resetStatisticsForTest();
		await rm(dir, { recursive: true, force: true });
	}
});
