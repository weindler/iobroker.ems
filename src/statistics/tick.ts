import { buildSavingsOverview } from "./savings_overview";
import { asBool, asNum } from "../ems_light/state_util";
import { buildStatisticsReport } from "./report";
import { statisticsConfigFromAdapter, type StatisticsAdminConfig } from "./config";
import {
	fetchCompareTariff,
	isAutoValueFresh,
	parseCompareTariffAuto,
	shouldRefetch,
} from "./compare_tariff_auto";
import {
	parseCompareTariffHistory,
	recordCompareTariff,
	tariffForRange,
	type CompareTariffEntry,
} from "./compare_tariff_history";
import { openStatisticsArchive, commitStatisticsArchive } from "./archive";
import { observeDay, meterComparison } from "./observations";
import { STATISTICS_ENERGY_FIELDS, statisticsEnergyState } from "./ensure_states";
import {
	daysInMonth,
	gridFeeMonthlyForDate,
	energyCounterDeltaKwh,
	isCounterGap,
	estimateKwhFromSocRise,
	estimateKmFromEvKwh,
	dailyBaseShareEur,
	fixedTariffCostEur,
	finalizeMobilityDayTotals,
	buildHomeMonthTotals,
	resolveHomeMonthFromTibber,
	reconcileCurrentMonthWithToday,
	siblingTibberConsumptionState,
	tibberDayCostEur,
	iceCostForKm,
	integrateImportCostEur,
	localDateKey,
	normalizeWallboxSessionEnergyKwh,
	resolveEvKwhPer100,
	resolveFuelPriceEurPerL,
	resolveSeedFuelPriceEurPerL,
	savingsVsFixedEur,
	sumHomeDays,
	sumMobilityDays,
	applyHomeGridRewards,
	applyMobilityGridRewards,
	sumTibberJsonDailyForRange,
	sumTibberPairedRange,
	earliestTibberJsonDailyDateKey,
	emptyHomeDay,
	emptyMobilityDay,
} from "./compute";
import {
	resolveMonthGridRewards,
	resolveTodayGridRewards,
	resolvePeriodGridRewards,
} from "./grid_rewards";
import {
	clipPeriodRangeToStart,
	dayKeysInRange,
	fixedTariffCostForRange,
	listPeriodOptions,
	normalizePeriodId,
	resolvePeriodRange,
	resolveStatisticsStartKey,
} from "./period";
import { STATISTICS_STATES } from "./ensure_states";
import {
	emptyDayRecord,
	emptyPersist,
	emptyRuntime,
	STATISTICS_PERSIST_CATEGORY,
} from "./persist";
import {
	applyPublicInvoice,
	invoicedPublicTotals,
	openPublicChargeSession,
	parsePublicInvoiceSubmit,
	pendingPublicKwh,
} from "./public_charge";
import { applyStatisticsAdjust, parseStatisticsAdjustSubmit } from "./adjust";
import { STATISTICS_FLAT, publishHomeFlat, publishMobilityFlat } from "./flat_states";
import {
	DAY_TELEMETRY_CATEGORY,
	listDayTelemetryDateKeys,
	readDayTelemetryDay,
} from "../learning/day_telemetry/persist";
import { buildEnergeticDayTotals, reconcileEnergeticGridTruth, sumEnergeticDays } from "./energy";
import { reconcileHomeEnergy, reconcileMobilityEnergy } from "./reconcile";
import { measuredMobilityCost } from "./mobility_cost";
import type {
	HouseCompareSummary,
	MobilityCompareSummary,
	StatisticsDayRecord,
	StatisticsPersist,
} from "./types";

export type StatisticsHost = {
	config: unknown;
	namespace?: string;
	getAbsolutePath?: (category?: string) => string;
	log?: { info?: (m: string) => void; warn?: (m: string) => void; debug?: (m: string) => void };
	getStateAsync: (id: string) => Promise<ioBroker.State | null | undefined>;
	setStateAsync: (id: string, state: ioBroker.SettableState) => Promise<unknown>;
	getForeignStateAsync?: (id: string) => Promise<ioBroker.State | null | undefined>;
};

async function setIfChanged(
	host: StatisticsHost,
	id: string,
	val: ioBroker.StateValue,
): Promise<void> {
	const cur = await host.getStateAsync(id);
	if (cur?.val === val) return;
	await host.setStateAsync(id, { val, ack: true });
}

let persistCache: StatisticsPersist | null = null;
let persistDirty = false;

function baseDir(host: StatisticsHost): string | null {
	return typeof host.getAbsolutePath === "function"
		? host.getAbsolutePath(STATISTICS_PERSIST_CATEGORY)
		: null;
}

async function loadPersist(host: StatisticsHost): Promise<StatisticsPersist> {
	if (persistCache) return persistCache;
	const dir = baseDir(host);
	if (!dir) {
		persistCache = emptyPersist();
		return persistCache;
	}
	persistCache = await openStatisticsArchive(dir);
	return persistCache;
}

async function flushPersist(host: StatisticsHost): Promise<void> {
	if (!persistDirty || !persistCache) return;
	const dir = baseDir(host);
	if (!dir) return;
	await commitStatisticsArchive(persistCache);
	persistDirty = false;
}

async function readForeignNum(host: StatisticsHost, id: string): Promise<number | null> {
	if (!id) return null;
	try {
		const reader = host.getForeignStateAsync ?? host.getStateAsync;
		return asNum((await reader(id))?.val);
	} catch {
		return null;
	}
}

async function readForeignBool(host: StatisticsHost, id: string): Promise<boolean | null> {
	if (!id) return null;
	try {
		const reader = host.getForeignStateAsync ?? host.getStateAsync;
		return asBool((await reader(id))?.val);
	} catch {
		return null;
	}
}

async function readForeignRaw(host: StatisticsHost, id: string): Promise<unknown> {
	if (!id) return null;
	try {
		const reader = host.getForeignStateAsync ?? host.getStateAsync;
		return (await reader(id))?.val ?? null;
	} catch {
		return null;
	}
}

function monthKeys(dateKey: string, days: Record<string, StatisticsDayRecord>): string[] {
	const prefix = dateKey.slice(0, 7);
	return Object.keys(days)
		.filter((k) => k.startsWith(prefix))
		.sort();
}

/** Alte EMS-Statistiktage erhalten, für die noch keine Viertelstundenmessung existiert. */
export function legacyDailyChargesForKeys(days: StatisticsPersist["days"], keys: string[]):
	Array<{ dateKey: string; chargedKwh: number }> {
	return keys.flatMap((key) => {
		const day = days[key];
		if (!day || (day.energy?.evChargedKwh != null && day.energy.evChargedKwh > 0)) return [];
		const pv = day.mobility.homePvKwh ?? 0;
		const grid = day.mobility.homeGridKwh ?? 0;
		const charged = pv + grid;
		return Number.isFinite(charged) && charged > 0
			? [{ dateKey: key, chargedKwh: Math.round(charged * 1000) / 1000 }]
			: [];
	});
}

function measuredChargeForKeys(days: StatisticsPersist["days"], keys: string[]):
	{ chargedKwh: number | null; costEur: number | null; invoicedKwh: number; invoicedEur: number; pending: number } {
	let charged = 0;
	let cost = 0;
	let hasCharge = false;
	let missing = false;
	let invoicedKwh = 0;
	let invoicedEur = 0;
	let pending = 0;
	for (const key of keys) {
		const day = days[key];
		if (!day) continue;
		const energy = day.energy?.evChargedKwh ?? 0;
		if (energy > 0) {
			hasCharge = true;
			if (day.mobility.provisionalCostEur === null || day.mobility.provisionalCostEur === undefined ||
				day.mobility.provisionalChargedKwh == null ||
				Math.abs(energy - day.mobility.provisionalChargedKwh) > 0.05) missing = true;
			else {
				charged += day.mobility.provisionalChargedKwh;
				cost += day.mobility.provisionalCostEur;
			}
		}
		const invoice = invoicedPublicTotals(day.publicSessions);
		invoicedKwh += invoice.kwh;
		invoicedEur += invoice.eur;
		pending += day.publicSessions.filter((session) => session.status === "pending_invoice").length;
	}
	return { chargedKwh: hasCharge && !missing ? Math.round(charged * 1000) / 1000 : hasCharge ? null : 0,
		costEur: hasCharge && !missing ? Math.round(cost * 100) / 100 : hasCharge ? null : 0,
		invoicedKwh: Math.round(invoicedKwh * 1000) / 1000,
		invoicedEur: Math.round(invoicedEur * 100) / 100, pending };
}

function rewardsForRangeFinal(persist: StatisticsPersist, fromKey: string, toKey: string,
	todayKey: string, enabled: boolean): boolean {
	if (toKey >= todayKey) return false;
	if (!enabled) return true;
	let month = fromKey.slice(0, 7);
	while (month <= toKey.slice(0, 7)) {
		if (persist.monthRewardsBilling?.[month]?.creditEur == null) return false;
		const [year, part] = month.split("-").map(Number);
		const lastDay = new Date(year, part, 0).getDate();
		if (fromKey > `${month}-01` || toKey < `${month}-${String(lastDay).padStart(2, "0")}`) return false;
		month = `${year + (part === 12 ? 1 : 0)}-${String(part === 12 ? 1 : part + 1).padStart(2, "0")}`;
	}
	return true;
}

function buildHomeSummary(
	period: string,
	home: StatisticsDayRecord["home"],
	reasonParts: string[],
	meta?: { periodLabelDe?: string; fromKey?: string; toKey?: string },
): HouseCompareSummary {
	return {
		period,
		periodLabelDe: meta?.periodLabelDe,
		fromKey: meta?.fromKey,
		toKey: meta?.toKey,
		gridImportKwh: home.gridImportKwh,
		gridExportKwh: home.gridExportKwh,
		feedInCreditEur: home.feedInCreditEur,
		dynamicCostEur: home.dynamicCostEur,
		fixedTariffCostEur: home.fixedTariffCostEur,
		savingsVsFixedEur: home.savingsVsFixedEur,
		gridRewardsCreditEur: home.gridRewardsSource === "off" ? null : home.gridRewardsCreditEur,
		gridRewardsSource: home.gridRewardsSource,
		reasonDe: reasonParts.join(" ") || "—",
	};
}

function buildMobilitySummary(
	period: string,
	mob: StatisticsDayRecord["mobility"],
	openSessions: number,
	reasonParts: string[],
	meta?: { periodLabelDe?: string; fromKey?: string; toKey?: string },
): MobilityCompareSummary {
	return {
		period,
		periodLabelDe: meta?.periodLabelDe,
		fromKey: meta?.fromKey,
		toKey: meta?.toKey,
		homePvKwh: mob.homePvKwh,
		homeGridKwh: mob.homeGridKwh,
		homeGridCostEur: mob.homeGridCostEur,
		homeGridCostNetEur: mob.homeGridCostNetEur,
		gridRewardsSource: mob.gridRewardsSource,
		publicInvoicedKwh: mob.publicInvoicedKwh,
		publicInvoicedEur: mob.publicInvoicedEur,
		publicPendingKwh: mob.publicPendingKwh,
		evTotalCostEur: mob.evTotalCostEur,
		estimatedKm: mob.estimatedKm,
		iceCostEur: mob.iceCostEur,
		savingsVsIceEur: mob.savingsVsIceEur,
		fuelPriceEurPerL: mob.iceFuelPriceEurPerL,
		evKwhPer100Km: mob.evKwhPer100Km,
		evKwhPer100KmSource: mob.evKwhPer100KmSource,
		openPublicSessions: openSessions,
		reasonDe: reasonParts.join(" ") || "—",
	};
}

function ensureDay(persist: StatisticsPersist, dateKey: string): StatisticsDayRecord {
	if (!persist.days[dateKey]) {
		persist.days[dateKey] = emptyDayRecord(dateKey);
		persistDirty = true;
	}
	return persist.days[dateKey]!;
}

/**
 * Übernimmt die kompakte energetische Tagesbilanz in das langfristige Statistik-Ledger.
 * Abgeschlossene Tage werden nur einmal gelesen; der laufende Tag wird aktualisiert.
 */
async function syncEnergeticTelemetry(
	host: StatisticsHost,
	persist: StatisticsPersist,
	todayKey: string,
	feedInCtPerKwh: number | null,
): Promise<void> {
	const dir = baseDir(host);
	if (!dir) return;
	const telemetryDir = host.getAbsolutePath?.(DAY_TELEMETRY_CATEGORY);
	if (!telemetryDir) return;
	const keys = await listDayTelemetryDateKeys(telemetryDir);
	for (const key of keys) {
		if (key > todayKey) continue;
		const existing = persist.days[key]?.energy;
		const hasFastChargeSchema =
			existing != null &&
			Object.prototype.hasOwnProperty.call(existing, "evFastChargedKwh") &&
			Object.prototype.hasOwnProperty.call(existing, "evFastBatteryKwh") &&
			Object.prototype.hasOwnProperty.call(existing, "evFastGridKwh") &&
			Object.prototype.hasOwnProperty.call(existing, "evFastLocalKwh");
		const previousMobility = persist.days[key]?.mobility;
		if (key !== todayKey && existing?.complete && hasFastChargeSchema &&
			previousMobility?.provisionalCostEur !== undefined && persist.days[key]?.chargeRuns !== undefined &&
			(persist.days[key]!.chargeRuns!.length > 0 || !(existing.evChargedKwh !== null && existing.evChargedKwh > 0))) continue;
		const telemetry = await readDayTelemetryDay(telemetryDir, key);
		if (!telemetry) continue;
		const next = buildEnergeticDayTotals(telemetry);
		const target = ensureDay(persist, key);
		const priced = measuredMobilityCost(telemetry, feedInCtPerKwh);
		if (JSON.stringify(target.chargeRuns ?? null) !== JSON.stringify(priced?.runs ?? [])) {
			target.chargeRuns = priced?.runs ?? [];
			persistDirty = true;
		}
		if (JSON.stringify(target.energy ?? null) !== JSON.stringify(next)) {
			target.energy = next;
			persistDirty = true;
		}
		if (target.mobility.provisionalCostEur !== (priced?.costEur ?? null) ||
			target.mobility.provisionalChargedKwh !== (priced?.chargedKwh ?? null)) {
			target.mobility.provisionalChargedKwh = priced?.chargedKwh ?? null;
			target.mobility.provisionalPvKwh = priced?.pvKwh ?? null;
			target.mobility.provisionalOtherKwh = priced?.otherKwh ?? null;
			target.mobility.provisionalCostEur = priced?.costEur ?? null;
			persistDirty = true;
		}
	}
}

function rolloverRuntimeIfNeeded(persist: StatisticsPersist, dateKey: string): void {
	if (persist.runtime.dateKey === dateKey) return;
	const previous = persist.runtime;
	persist.runtime = emptyRuntime(dateKey);
	persist.runtime.gridImportEnergyBaselineKwh = previous.gridImportEnergyBaselineKwh;
	persist.runtime.gridExportEnergyBaselineKwh = previous.gridExportEnergyBaselineKwh;
	persist.runtime.meterCaptureSinceIso = previous.meterCaptureSinceIso;
	// Letzte Ablesung über den Tageswechsel erhalten, damit eine Adapter-Pause erkennbar bleibt.
	persist.runtime.meterLastSeenMs = previous.meterLastSeenMs ?? previous.lastTickMs;
	ensureDay(persist, dateKey).boundaryEstimated = true;
	persistDirty = true;
}

async function handlePublicSubmit(host: StatisticsHost, persist: StatisticsPersist, now: Date): Promise<void> {
	const st = await host.getStateAsync(STATISTICS_STATES.publicSubmitRequest);
	if (!st || st.ack === true) return;
	const submit = parsePublicInvoiceSubmit(st.val);
	await host.setStateAsync(STATISTICS_STATES.publicSubmitRequest, { val: "", ack: true });
	if (!submit) {
		await setIfChanged(host, STATISTICS_STATES.publicSubmitAckDe, "Ungültiges JSON.");
		return;
	}
	const dateKey = submit.date ?? localDateKey(now);
	const day = ensureDay(persist, dateKey);
	const result = applyPublicInvoice(day.publicSessions, submit, now.toISOString());
	day.publicSessions = result.sessions;
	persistDirty = true;
	await setIfChanged(host, STATISTICS_STATES.publicSubmitAckDe, result.ackDe);
	host.log?.info?.(`statistics public charge: ${result.ackDe}`);
}

async function recalculateMonthMobilityDays(
	host: StatisticsHost,
	persist: StatisticsPersist,
	now: Date,
	cfg: StatisticsAdminConfig,
	refDateKey?: string,
): Promise<void> {
	const refKey = refDateKey ?? localDateKey(now);
	const evConsMapped = await readForeignNum(host, cfg.evConsumptionKwhPer100StateId);
	const evCons = resolveEvKwhPer100({
		mapped: evConsMapped,
		fallback: cfg.evConsumptionFallbackKwhPer100,
	});
	for (const key of monthKeys(refKey, persist.days)) {
		const day = persist.days[key];
		if (!day) continue;
		const mob = day.mobility;
		const chargeKwh =
			(mob.homePvKwh ?? 0) + (mob.homeGridKwh ?? 0) + (mob.publicInvoicedKwh ?? 0);
		if (chargeKwh <= 0 && !(mob.publicInvoicedEur ?? 0)) continue;
		const fuelPrice = resolveSeedFuelPriceEurPerL({
			explicit: mob.iceFuelPriceEurPerL,
			fallback: cfg.fuelPriceFallbackEurPerL,
		});
		finalizeMobilityDayTotals(mob, {
			evKwhPer100: evCons.value,
			fuelPriceEurPerL: fuelPrice,
			iceLPer100Km: cfg.iceLPer100Km,
			evKwhPer100KmSource: evCons.source === "missing" ? null : evCons.source,
		});
	}
}

async function handleAdjustSubmit(
	host: StatisticsHost,
	persist: StatisticsPersist,
	now: Date,
	cfg: StatisticsAdminConfig,
): Promise<void> {
	const st = await host.getStateAsync(STATISTICS_STATES.adjustRequest);
	if (!st || st.ack === true) return;
	const submit = parseStatisticsAdjustSubmit(st.val);
	await host.setStateAsync(STATISTICS_STATES.adjustRequest, { val: "", ack: true });
	if (!submit) {
		await setIfChanged(host, STATISTICS_STATES.adjustAckDe, "Ungültiges JSON.");
		return;
	}
	const result = applyStatisticsAdjust(persist, submit, now);
	const dateKey = submit.date ?? localDateKey(now);
	if (submit.refresh) {
		await recalculateMonthMobilityDays(host, persist, now, cfg, dateKey);
	} else if (submit.mobility) {
		const day = persist.days[dateKey];
		if (day) {
			const evConsMapped = await readForeignNum(host, cfg.evConsumptionKwhPer100StateId);
			const evCons = resolveEvKwhPer100({
				mapped: evConsMapped,
				fallback: cfg.evConsumptionFallbackKwhPer100,
			});
			const fuelPrice = resolveSeedFuelPriceEurPerL({
				explicit: day.mobility.iceFuelPriceEurPerL,
				fallback: cfg.fuelPriceFallbackEurPerL,
			});
			finalizeMobilityDayTotals(day.mobility, {
				evKwhPer100: evCons.value,
				fuelPriceEurPerL: fuelPrice,
				iceLPer100Km: cfg.iceLPer100Km,
				evKwhPer100KmSource: evCons.source === "missing" ? null : evCons.source,
			});
		}
	}
	persistDirty = true;
	await flushPersist(host);
	await setIfChanged(host, STATISTICS_STATES.adjustAckDe, result.ackDe);
	host.log?.info?.(`statistics adjust: ${result.ackDe}`);
}

/**
 * Ein Statistik-Tick — nur Reporting. Keine Gerätewrites, kein Planner-Eingriff.
 */
let statisticsQueue: Promise<void> = Promise.resolve();
export function tickStatistics(host: StatisticsHost, now: Date = new Date()): Promise<void> {
	const next = statisticsQueue.then(() => tickStatisticsSerialized(host, now));
	statisticsQueue = next.catch(() => undefined);
	return next;
}
/** Optional: Vergleichstarif wöchentlich aktualisieren; bei Fehler/veraltet gilt der manuelle Wert. */
async function applyCompareTariffAuto(host: StatisticsHost, cfg: StatisticsAdminConfig, now: Date): Promise<void> {
	if (!cfg.compareTariffAuto) return;
	const id = STATISTICS_STATES.compareTariffAutoJson;
	try {
		let auto = parseCompareTariffAuto((await host.getStateAsync(id))?.val);
		if (shouldRefetch(auto, now.getTime())) {
			auto = await fetchCompareTariff(auto, cfg.compareTariffMonthlyBaseEur ?? 0, now.getTime());
			await setIfChanged(host, id, JSON.stringify(auto));
			if (auto.errorDe) host.log?.warn?.(`Vergleichstarif automatisch: ${auto.errorDe}`);
		}
		if (isAutoValueFresh(auto, now.getTime()) && auto.workCtPerKwh !== null) {
			cfg.compareTariffCtPerKwh = auto.workCtPerKwh;
		}
	} catch (e) {
		host.log?.debug?.(`Vergleichstarif automatisch: ${e instanceof Error ? e.message : String(e)}`);
	}
}

async function updateCompareTariffHistory(
	host: StatisticsHost,
	cfg: StatisticsAdminConfig,
	todayKey: string,
): Promise<CompareTariffEntry[]> {
	const id = STATISTICS_STATES.compareTariffHistoryJson;
	const history = parseCompareTariffHistory((await host.getStateAsync(id))?.val);
	if (cfg.compareTariffCtPerKwh === null && !history.length) return history;
	const r = recordCompareTariff(history, todayKey, cfg.compareTariffCtPerKwh, cfg.compareTariffMonthlyBaseEur ?? 0);
	if (r.changed) await setIfChanged(host, id, JSON.stringify(r.history));
	return r.history;
}

async function tickStatisticsSerialized(host: StatisticsHost, now: Date): Promise<void> {
	const cfg = statisticsConfigFromAdapter(host.config);
	await applyCompareTariffAuto(host, cfg, now);
	const tariffHistory = await updateCompareTariffHistory(host, cfg, localDateKey(now));
	const tariffFor = (fromKey: string, toKey: string) =>
		tariffForRange(tariffHistory, fromKey, toKey, {
			ctPerKwh: cfg.compareTariffCtPerKwh,
			monthlyBaseEur: cfg.compareTariffMonthlyBaseEur ?? 0,
		});
	const dateKey = localDateKey(now);
	const persist = await loadPersist(host);
	rolloverRuntimeIfNeeded(persist, dateKey);

	await handlePublicSubmit(host, persist, now);
	await handleAdjustSubmit(host, persist, now, cfg);

	if (!cfg.enabled) {
		await setIfChanged(host, STATISTICS_STATES.enabled, false);
		await setIfChanged(host, STATISTICS_STATES.reasonDe, "Statistik deaktiviert (Admin).");
		await flushPersist(host);
		return;
	}

	const reasonsHome: string[] = [];
	if (persist.archiveRecovery) reasonsHome.push("Statistik aus der letzten vollständig geprüften Archivgeneration wiederhergestellt; letzter unvollständiger Schreibstand wurde verworfen.");
	if (persist.days[dateKey]?.boundaryEstimated) reasonsHome.push("Tagesgrenze zwischen zwei Zählerablesungen: Zuordnung am Tageswechsel vorläufig.");
	const reasonsMob: string[] = [];
	await syncEnergeticTelemetry(host, persist, dateKey, cfg.feedInCtPerKwh);
	const day = ensureDay(persist, dateKey);
	const rt = persist.runtime;
	const nowMs = now.getTime();
	const dtSec =
		rt.lastTickMs !== null && nowMs > rt.lastTickMs
			? Math.min(600, (nowMs - rt.lastTickMs) / 1000)
			: 0;
	if (rt.meterCaptureSinceIso === undefined) rt.meterCaptureSinceIso = null;
	// Adapter war länger aus: Zählerdifferenz der Pause nicht dem heutigen Tag zurechnen.
	const counterGap = isCounterGap(rt.meterLastSeenMs ?? rt.lastTickMs, nowMs);
	if (counterGap) {
		reasonsHome.push("Adapter war zwischenzeitlich nicht aktiv: Zählerdifferenz der Pause wird dem heutigen Tag nicht zugerechnet.");
		host.log?.warn?.("statistics: Pause seit letzter Zählerablesung erkannt — Differenz wird nicht dem laufenden Tag zugerechnet");
	}

	const [
		gridImportEnergy,
		gridExportEnergy,
		gridImportPowerW,
		dynamicCostMapped,
		rewardsCreditDay,
		rewardsCreditMonth,
		fuelMapped,
		evConsMapped,
		sessionEnergy,
		sessionPricePerKwh,
		wbConnected,
		vehicleSoc,
		priceNowCt,
		capacityKwh,
		rewardsActive,
	] = await Promise.all([
		readForeignNum(host, cfg.gridImportEnergyKwhStateId),
		readForeignNum(host, cfg.gridExportEnergyKwhStateId),
		readForeignNum(host, cfg.gridImportPowerWStateId),
		readForeignNum(host, cfg.dynamicCostTodayEurStateId),
		readForeignNum(host, cfg.gridRewardsCreditDayStateId),
		readForeignNum(host, cfg.gridRewardsCreditMonthStateId),
		readForeignNum(host, cfg.fuelPriceEurPerLStateId),
		readForeignNum(host, cfg.evConsumptionKwhPer100StateId),
		readForeignNum(host, cfg.wallboxSessionEnergyKwhStateId).then((raw) =>
			normalizeWallboxSessionEnergyKwh(cfg.wallboxSessionEnergyKwhStateId, raw),
		),
		readForeignNum(host, cfg.wallboxSessionPricePerKwhStateId),
		readForeignBool(host, cfg.wallboxConnectedStateId),
		readForeignNum(host, cfg.vehicleSocPctStateId),
		readForeignNum(host, "live.price.now_ct_per_kwh"),
		readForeignNum(host, "live.battery.capacity_kwh"),
		readForeignBool(host, cfg.tibberGridRewardsActiveStateId),
	]);
	void rewardsActive;
	const socState = await host.getStateAsync("live.battery.soc_pct");
	const socFresh = socState?.ts != null && nowMs - socState.ts >= -30_000 && nowMs - socState.ts <= 120_000;
	observeDay(day, now, socFresh ? asNum(socState?.val) : null, gridImportEnergy, gridExportEnergy);
	void (await readForeignRaw(host, cfg.externalVehicleChargeStateId));
	await setIfChanged(host, STATISTICS_STATES.meterLivePowerW, gridImportPowerW ?? (null as unknown as number));
	await setIfChanged(host, STATISTICS_STATES.meterImport180Kwh, gridImportEnergy ?? (null as unknown as number));
	await setIfChanged(host, STATISTICS_STATES.meterExport280Kwh, gridExportEnergy ?? (null as unknown as number));
	await setIfChanged(host, STATISTICS_STATES.meterSourceDe,
		cfg.gridImportEnergyKwhStateId || cfg.gridExportEnergyKwhStateId
			? "Reale kumulative Zählerstände; Tages- und Zeitraumwerte aus Differenzen"
			: "nicht konfiguriert");

	// --- Haus: Import-Energie ---
	let importKwhToday = day.home.gridImportKwh ?? 0;
	let haveImport = day.home.gridImportKwh !== null;
	if (cfg.gridImportEnergyKwhStateId) {
		if (gridImportEnergy !== null && rt.meterCaptureSinceIso === null) rt.meterCaptureSinceIso = now.toISOString();
		const d = counterGap && gridImportEnergy !== null
			? { deltaKwh: 0, newBaseline: gridImportEnergy }
			: energyCounterDeltaKwh(rt.gridImportEnergyBaselineKwh, gridImportEnergy);
		rt.gridImportEnergyBaselineKwh = d.newBaseline;
		if (d.deltaKwh !== null && d.deltaKwh > 0) {
			importKwhToday = Math.round((importKwhToday + d.deltaKwh) * 1000) / 1000;
			haveImport = true;
		} else if (d.newBaseline !== null && day.home.gridImportKwh === null) {
			haveImport = true;
			importKwhToday = 0;
		}
	} else {
		reasonsHome.push("Netzbezug-Zähler nicht gemappt.");
	}

	if (cfg.gridExportEnergyKwhStateId) {
		if (gridExportEnergy !== null && rt.meterCaptureSinceIso === null) rt.meterCaptureSinceIso = now.toISOString();
		const d = counterGap && gridExportEnergy !== null
			? { deltaKwh: 0, newBaseline: gridExportEnergy }
			: energyCounterDeltaKwh(rt.gridExportEnergyBaselineKwh, gridExportEnergy);
		rt.gridExportEnergyBaselineKwh = d.newBaseline;
		if (d.newBaseline !== null && day.home.gridExportKwh === null) day.home.gridExportKwh = 0;
		if (d.deltaKwh !== null && d.deltaKwh > 0) {
			day.home.gridExportKwh =
				Math.round(((day.home.gridExportKwh ?? 0) + d.deltaKwh) * 1000) / 1000;
		}
	}

	// Tibber: Mapping accumulatedCost + anteilige Monatsgebühren aus Tarif-Tab
	// (Grundpreis + Netzentgelt). Verivox-Festtarif unverändert (alles im Statistik-Tab).
	const monthFrac = 1 / daysInMonth(dateKey);
	const tibberMonthlyFees =
		dailyBaseShareEur(cfg.tibberMonthlyBaseEur, monthFrac) +
		dailyBaseShareEur(gridFeeMonthlyForDate(cfg, dateKey), monthFrac);
	let dynamicFromTibber = false;
	if (dynamicCostMapped !== null) {
		day.home.dynamicCostEur = tibberDayCostEur({
			accumulatedCostEur: dynamicCostMapped,
			monthlyBaseEur: cfg.tibberMonthlyBaseEur,
			monthlyGridFeeEur: gridFeeMonthlyForDate(cfg, dateKey),
			monthFraction: monthFrac,
		});
		dynamicFromTibber = true;
	} else if (dtSec > 0) {
		const integ = integrateImportCostEur({
			importPowerW: gridImportPowerW,
			priceCtPerKwh: priceNowCt,
			dtSec,
		});
		if (integ.kwh > 0 || rt.integratedGridImportKwhFromPower > 0) {
			if (integ.kwh > 0) {
				rt.integratedDynamicCostEur += integ.costEur;
				rt.integratedGridImportKwhFromPower += integ.kwh;
			}
			day.home.dynamicCostEur =
				Math.round((rt.integratedDynamicCostEur + tibberMonthlyFees) * 100) / 100;
			if (!cfg.gridImportEnergyKwhStateId && rt.integratedGridImportKwhFromPower > 0) {
				importKwhToday = Math.round(rt.integratedGridImportKwhFromPower * 1000) / 1000;
				haveImport = true;
			}
		} else if (!cfg.gridImportPowerWStateId && !cfg.dynamicCostTodayEurStateId) {
			reasonsHome.push("Keine Tibber-Tageskosten (Mapping accumulatedCost) und kein Netzleistung×Preis.");
		}
	}
	if (!dynamicFromTibber && day.home.dynamicCostEur === null && cfg.dynamicCostTodayEurStateId) {
		reasonsHome.push("Tibber-Tageskosten-Mapping gesetzt, aber noch kein Wert.");
	}

	if (haveImport) {
		day.home.gridImportKwh = importKwhToday;
	}
	await setIfChanged(host, STATISTICS_STATES.meterCaptureSince, rt.meterCaptureSinceIso ?? "");
	if (day.energy && (cfg.gridImportEnergyKwhStateId || cfg.gridExportEnergyKwhStateId)) {
		day.energy = reconcileEnergeticGridTruth(day.energy, {
			gridImportKwh: day.home.gridImportKwh,
			gridExportKwh: day.home.gridExportKwh,
			captureSinceIso: rt.meterCaptureSinceIso,
		});
	}

	day.home.fixedTariffCostEur = fixedTariffCostEur({
		gridImportKwh: day.home.gridImportKwh,
		compareTariffCtPerKwh: cfg.compareTariffCtPerKwh,
		monthlyBaseEur: cfg.compareTariffMonthlyBaseEur,
		monthFraction: monthFrac,
	});
	if (cfg.compareTariffCtPerKwh === null) {
		reasonsHome.push("Vergleichstarif (ct/kWh) im Admin fehlt.");
	}

	const todayRewards = resolveTodayGridRewards({
		enabled: cfg.gridRewardsEnabled,
		mappedDayEur: rewardsCreditDay,
	});
	day.home = applyHomeGridRewards(day.home, todayRewards);

	if (
		day.home.gridExportKwh !== null &&
		cfg.feedInCtPerKwh !== null &&
		cfg.feedInCtPerKwh >= 0
	) {
		day.home.feedInCreditEur =
			Math.round(((day.home.gridExportKwh * cfg.feedInCtPerKwh) / 100) * 100) / 100;
	}

	persistDirty = true;

	// --- Mobilität: Heimladung ---
	if (wbConnected === true && sessionEnergy !== null) {
		const d = energyCounterDeltaKwh(rt.wallboxSessionEnergyBaselineKwh, sessionEnergy);
		rt.wallboxSessionEnergyBaselineKwh = d.newBaseline;
		if (d.deltaKwh !== null && d.deltaKwh > 0) {
			const price =
				sessionPricePerKwh !== null && sessionPricePerKwh >= 0
					? sessionPricePerKwh
					: priceNowCt !== null
						? priceNowCt / 100
						: null;
			// Heuristik: session_price_per_kwh ~0 → PV; sonst Netz (Tibber/€)
			const looksPv = price !== null && price <= 0.02;
			if (looksPv) {
				rt.homePvKwh += d.deltaKwh;
				rt.homePvCostEur += price !== null ? d.deltaKwh * price : 0;
			} else {
				rt.homeGridKwh += d.deltaKwh;
				rt.homeGridCostEur +=
					price !== null ? d.deltaKwh * price : (d.deltaKwh * (priceNowCt ?? 0)) / 100;
			}
		}
	} else if (wbConnected === false) {
		rt.wallboxSessionEnergyBaselineKwh = sessionEnergy;
	}

	// Schnellader: SOC steigt, Wallbox nicht connected
	if (
		wbConnected === false &&
		rt.lastWallboxConnected === false &&
		vehicleSoc !== null &&
		rt.lastVehicleSocPct !== null
	) {
		const est = estimateKwhFromSocRise({
			socBeforePct: rt.lastVehicleSocPct,
			socAfterPct: vehicleSoc,
			capacityKwh,
			minRisePct: 2,
		});
		if (est !== null && est >= 0.5) {
			const fuel = resolveFuelPriceEurPerL({
				mapped: fuelMapped,
				fallback: cfg.fuelPriceFallbackEurPerL,
			});
			day.publicSessions.push(
				openPublicChargeSession({
					nowIso: now.toISOString(),
					estimatedKwh: est,
					fuelPriceEurPerLSnapshot: fuel,
				}),
			);
			host.log?.info?.(
				`statistics: Schnellader-Session geöffnet (~${est} kWh, SOC ${rt.lastVehicleSocPct}→${vehicleSoc})`,
			);
		}
	}
	rt.lastVehicleSocPct = vehicleSoc;
	rt.lastWallboxConnected = wbConnected;
	rt.lastTickMs = nowMs;
	rt.meterLastSeenMs = nowMs;

	const evCons = resolveEvKwhPer100({
		mapped: evConsMapped,
		fallback: cfg.evConsumptionFallbackKwhPer100,
	});
	const fuelPrice = resolveFuelPriceEurPerL({
		mapped: fuelMapped,
		fallback: cfg.fuelPriceFallbackEurPerL,
	});
	if (evCons.source === "missing") {
		reasonsMob.push("E-Auto-Verbrauch nicht gemappt (Ford/HA) und kein Admin-Fallback.");
	}
	if (fuelPrice === null) {
		reasonsMob.push("Spritpreis fehlt (Tankerkönig-Mapping oder Fallback).");
	}
	if (cfg.iceLPer100Km === null) {
		reasonsMob.push("Verbrenner l/100 km im Admin fehlt.");
	}

	const invoiced = invoicedPublicTotals(day.publicSessions);
	const pendingKwh = pendingPublicKwh(day.publicSessions);
	const homeChargeKwh = rt.homePvKwh + rt.homeGridKwh;
	const km = estimateKmFromEvKwh(
		homeChargeKwh + invoiced.kwh > 0 ? homeChargeKwh + invoiced.kwh : null,
		evCons.value,
	);
	const ice = iceCostForKm({
		km,
		lPer100Km: cfg.iceLPer100Km,
		fuelPriceEurPerL: fuelPrice,
	});
	const rewardsMob = todayRewards;
	const evCostRaw =
		rt.homePvCostEur +
		rt.homeGridCostEur +
		invoiced.eur;
	const evCost =
		homeChargeKwh > 0 || invoiced.kwh > 0 || rewardsMob.creditEur !== null
			? Math.round(evCostRaw * 100) / 100
			: null;

	// Die Viertelstunden-Bewertung der Ladung (syncEnergeticTelemetry) nicht verwerfen — sonst fehlte
	// für den laufenden Tag immer der E-Auto-Betrag (Fall 1.1.2027: Ladelauf 0,42 €, Karte „—“).
	const prevMob = day.mobility;
	day.mobility = applyMobilityGridRewards(
		{
			provisionalChargedKwh: prevMob?.provisionalChargedKwh ?? null,
			provisionalPvKwh: prevMob?.provisionalPvKwh ?? null,
			provisionalOtherKwh: prevMob?.provisionalOtherKwh ?? null,
			provisionalCostEur: prevMob?.provisionalCostEur ?? null,
			dateKey,
			homePvKwh: rt.homePvKwh > 0 ? Math.round(rt.homePvKwh * 1000) / 1000 : null,
			homeGridKwh: rt.homeGridKwh > 0 ? Math.round(rt.homeGridKwh * 1000) / 1000 : null,
			homePvCostEur: rt.homePvKwh > 0 ? Math.round(rt.homePvCostEur * 100) / 100 : null,
			homeGridCostEur: rt.homeGridKwh > 0 ? Math.round(rt.homeGridCostEur * 100) / 100 : null,
			homeGridCostNetEur: null,
			gridRewardsCreditEur: null,
			gridRewardsSource: "off",
			publicInvoicedKwh: invoiced.kwh > 0 ? invoiced.kwh : null,
			publicInvoicedEur: invoiced.eur > 0 ? invoiced.eur : null,
			publicPendingKwh: pendingKwh > 0 ? Math.round(pendingKwh * 1000) / 1000 : null,
			evTotalCostEur: evCost,
			evKwhPer100Km: evCons.value,
			evKwhPer100KmSource: evCons.source === "missing" ? null : evCons.source,
			estimatedKm: km,
			iceLiters: ice.liters,
			iceFuelPriceEurPerL: fuelPrice,
			iceCostEur: ice.costEur,
			savingsVsIceEur:
				evCost !== null && ice.costEur !== null
					? Math.round((ice.costEur - evCost) * 100) / 100
					: null,
		},
		rewardsMob,
	);

	persistDirty = true;

	const monthPrefixKey = dateKey.slice(0, 7);
	const monthBilling = persist.monthRewardsBilling?.[monthPrefixKey]?.creditEur ?? null;
	const monthRewards = resolveMonthGridRewards({
		enabled: cfg.gridRewardsEnabled,
		monthPrefix: monthPrefixKey,
		billingCreditEur: monthBilling,
		mappedMonthEur: rewardsCreditMonth,
	});

	const monthDayKeys = monthKeys(dateKey, persist.days);
	const monthHomes = monthDayKeys.map((k) => persist.days[k]!.home);
	const monthMobs = monthDayKeys.map((k) => persist.days[k]!.mobility);
	const energyMonth = sumEnergeticDays(
		monthDayKeys.map((k) => persist.days[k]!.energy),
		{
			period: "month",
			periodLabelDe: "Dieser Monat",
			fromKey: `${dateKey.slice(0, 7)}-01`,
			toKey: dateKey,
		},
	);
	const homeMonthPersist = sumHomeDays(monthHomes);
	const jsonDailyId = cfg.tibberJsonDailyStateId;
	const jsonMonthlyId = siblingTibberConsumptionState(jsonDailyId, "jsonMonthly");
	const currentMonthKwhId =
		cfg.gridImportMonthKwhStateId ||
		siblingTibberConsumptionState(jsonDailyId, "currentMonthConsumption");
	const jsonDailyRaw = jsonDailyId ? await readForeignRaw(host, jsonDailyId) : null;
	const jsonMonthlyRaw = jsonMonthlyId ? await readForeignRaw(host, jsonMonthlyId) : null;
	const tibberMonth = resolveHomeMonthFromTibber({
		dateKey,
		jsonDailyRaw,
		jsonMonthlyRaw,
		currentMonthKwh: currentMonthKwhId ? await readForeignNum(host, currentMonthKwhId) : null,
		mappedMonthKwh: null,
		mappedMonthDynamicEur: cfg.dynamicCostMonthEurStateId
			? await readForeignNum(host, cfg.dynamicCostMonthEurStateId)
			: null,
	});
	const reconciledTibberMonth = reconcileCurrentMonthWithToday({
		dateKey,
		jsonDailyRaw,
		monthGridImportKwh: tibberMonth.gridImportKwh,
		monthDynamicCostEur: tibberMonth.dynamicCostEur,
		monthSource: tibberMonth.source,
		todayGridImportKwh: day.home.gridImportKwh,
		todayDynamicCostEur: day.home.dynamicCostEur,
	});
	const hasPairedTibberMonth = tibberMonth.source !== null &&
		tibberMonth.gridImportKwh !== null && tibberMonth.dynamicCostEur !== null &&
		reconciledTibberMonth.gridImportKwh !== null && reconciledTibberMonth.dynamicCostEur !== null;
	let homeMonth = homeMonthPersist;
	if (reconciledTibberMonth.gridImportKwh !== null || reconciledTibberMonth.dynamicCostEur !== null) {
		homeMonth = buildHomeMonthTotals({
			dateKey,
			gridImportKwh: reconciledTibberMonth.gridImportKwh ?? homeMonthPersist.gridImportKwh,
			dynamicCostEur: reconciledTibberMonth.dynamicCostEur ?? homeMonthPersist.dynamicCostEur,
			gridRewardsCreditEur:
				monthRewards.source === "off" ? null : monthRewards.creditEur,
			gridRewardsSource: monthRewards.source,
			gridExportKwh: homeMonthPersist.gridExportKwh,
			feedInCtPerKwh: cfg.feedInCtPerKwh,
			compareTariffCtPerKwh: tariffFor(`${dateKey.slice(0, 7)}-01`, dateKey).ctPerKwh,
			compareTariffMonthlyBaseEur: tariffFor(`${dateKey.slice(0, 7)}-01`, dateKey).monthlyBaseEur,
			tibberMonthlyBaseEur: cfg.tibberMonthlyBaseEur,
			tibberMonthlyGridFeeEur: gridFeeMonthlyForDate(cfg, dateKey),
			addTibberFeesToDynamic: tibberMonth.addTibberFeesToDynamic,
		});
	} else {
		homeMonth = applyHomeGridRewards(homeMonthPersist, monthRewards);
		if (jsonDailyId) {
			reasonsHome.push(
				"Haus Monat: Tibber jsonDaily leer — Tibberlink: Historische Verbrauchsdaten + Tage≥31 aktivieren.",
			);
		}
	}
	const mobMonth = sumMobilityDays(
		monthMobs,
		{
			evKwhPer100: evCons.value,
			fuelPriceEurPerL: fuelPrice,
			iceLPer100Km: cfg.iceLPer100Km,
			evKwhPer100KmSource: evCons.source === "missing" ? null : evCons.source,
		},
		monthRewards,
	);
	const openSessions = day.publicSessions.filter((s) => s.status === "pending_invoice").length;

	const periodIdRaw = await host.getStateAsync(STATISTICS_STATES.periodId);
	const periodId = normalizePeriodId(periodIdRaw?.val, "this_month");
	if (periodIdRaw?.val !== periodId) {
		await host.setStateAsync(STATISTICS_STATES.periodId, { val: periodId, ack: true });
	}
	const jsonDailyRawForStart = jsonDailyRaw;
	const statisticsStartKey = resolveStatisticsStartKey({
		adminStartKey: cfg.statisticsStartDate,
		persistDayKeys: Object.keys(persist.days),
		tibberEarliestKey: earliestTibberJsonDailyDateKey(jsonDailyRawForStart),
	});
	const rawPeriodRange = resolvePeriodRange(periodId, dateKey);
	const periodRange = rawPeriodRange
		? clipPeriodRangeToStart(rawPeriodRange, statisticsStartKey)
		: null;
	const periodOptions = listPeriodOptions(dateKey, Object.keys(persist.days));
	const reasonsPeriod: string[] = [];
	if (statisticsStartKey) {
		reasonsPeriod.push(`Statistik ab ${statisticsStartKey}.`);
	}

	let homePeriod = homeMonth;
	let mobPeriod = mobMonth;
	let pairedPeriodComparison = false;
	let periodMeta = {
		periodLabelDe: "Dieser Monat",
		fromKey: dateKey.slice(0, 7) + "-01",
		toKey: dateKey,
	};

	if (periodRange === null && rawPeriodRange) {
		periodMeta = {
			periodLabelDe: rawPeriodRange.labelDe,
			fromKey: rawPeriodRange.fromKey,
			toKey: rawPeriodRange.toKey,
		};
		reasonsPeriod.push(
			`Zeitraum ${rawPeriodRange.labelDe} liegt vor Statistik-Start (${statisticsStartKey ?? "—"}) — keine Daten.`,
		);
		homePeriod = emptyHomeDay(dateKey);
		mobPeriod = emptyMobilityDay(dateKey);
	} else if (periodRange) {
		periodMeta = {
			periodLabelDe: periodRange.labelDe,
			fromKey: periodRange.fromKey,
			toKey: periodRange.toKey,
		};
		const keys = dayKeysInRange(persist.days, periodRange.fromKey, periodRange.toKey);
		const periodHomes = keys.map((k) => persist.days[k]!.home);
		const periodMobs = keys.map((k) => persist.days[k]!.mobility);
		const periodRewards = resolvePeriodGridRewards({
			enabled: cfg.gridRewardsEnabled,
			fromKey: periodRange.fromKey,
			toKey: periodRange.toKey,
			todayKey: dateKey,
			mappedMonthEur: rewardsCreditMonth,
			monthRewardsBilling: persist.monthRewardsBilling ?? {},
			dayCredits: keys.map((k) => ({
				dateKey: k,
				creditEur: persist.days[k]!.home.gridRewardsCreditEur,
			})),
		});

		const tibberRange = sumTibberPairedRange({
			fromKey: periodRange.fromKey,
			toKey: periodRange.toKey,
			todayKey: dateKey,
			jsonDailyRaw: jsonDailyRawForStart,
			jsonMonthlyRaw,
			currentMonth: hasPairedTibberMonth ? reconciledTibberMonth : { gridImportKwh: null, dynamicCostEur: null },
		});
		if (tibberRange.coveredMonths && tibberRange.coveredMonths < tibberRange.totalMonths) {
			reasonsPeriod.push(`Tibber-Preisvergleich umfasst ${tibberRange.coveredMonths} von ${tibberRange.totalMonths} Monaten im ausgewählten Zeitraum; übrige Monate sind noch nicht belegbar.`);
		}

		// Bei gepaarten Tibber-Monatswerten muss der Festtarif dieselbe Monatsmenge
		// und denselben Grundpreisanteil nutzen. Nur Persistenz-Tage werden ab
		// Statistik-Start beschnitten.
		if (periodId === "this_month" && periodRange.fromKey === `${dateKey.slice(0, 7)}-01`) {
			const fixedClipped = fixedTariffCostForRange({
				gridImportKwh: homeMonth.gridImportKwh,
				compareTariffCtPerKwh: tariffFor(periodRange.fromKey, periodRange.toKey).ctPerKwh,
				monthlyBaseEur: tariffFor(periodRange.fromKey, periodRange.toKey).monthlyBaseEur,
				fromKey: periodRange.fromKey,
				toKey: periodRange.toKey,
			});
			const fixedForPeriod = hasPairedTibberMonth ? homeMonth.fixedTariffCostEur : fixedClipped ?? homeMonth.fixedTariffCostEur;
			homePeriod = applyHomeGridRewards(
				{
					...homeMonth,
					fixedTariffCostEur: fixedForPeriod,
					savingsVsFixedEur: savingsVsFixedEur(
						fixedForPeriod,
						homeMonth.dynamicCostEur,
					),
				},
				monthRewards,
			);
			mobPeriod = mobMonth;
		} else if (
			tibberRange.gridImportKwh === null &&
			tibberRange.dynamicCostEur === null &&
			!keys.length
		) {
			reasonsPeriod.push(
				`Zeitraum ${periodRange.labelDe}: keine Persistenz-Tage und kein Tibber jsonDaily in ${periodRange.fromKey}…${periodRange.toKey}.`,
			);
			homePeriod = emptyHomeDay(dateKey);
			mobPeriod = emptyMobilityDay(dateKey);
		} else {
			let homeAgg = sumHomeDays(periodHomes);
			if (tibberRange.gridImportKwh !== null || tibberRange.dynamicCostEur !== null) {
				const importKwh = tibberRange.gridImportKwh ?? homeAgg.gridImportKwh;
				const dynamic = tibberRange.dynamicCostEur ?? homeAgg.dynamicCostEur;
				const pairedPeriod = tibberRange.gridImportKwh !== null && tibberRange.dynamicCostEur !== null;
				pairedPeriodComparison = pairedPeriod;
				const fixed = pairedPeriod ? tibberRange.segments.reduce<number | null>((sum, segment) => {
					const value = fixedTariffCostForRange({
						gridImportKwh: segment.gridImportKwh,
						compareTariffCtPerKwh: tariffFor(segment.fromKey, segment.toKey).ctPerKwh,
						monthlyBaseEur: tariffFor(segment.fromKey, segment.toKey).monthlyBaseEur,
						fromKey: segment.fromKey,
						toKey: segment.toKey,
					});
					return sum === null || value === null ? null : Math.round((sum + value) * 100) / 100;
				}, 0) : fixedTariffCostForRange({
					gridImportKwh: importKwh,
					compareTariffCtPerKwh: tariffFor(periodRange.fromKey, periodRange.toKey).ctPerKwh,
					monthlyBaseEur: tariffFor(periodRange.fromKey, periodRange.toKey).monthlyBaseEur,
					fromKey: periodRange.fromKey,
					toKey: periodRange.toKey,
				});
				homeAgg = applyHomeGridRewards(
					{
						...homeAgg,
						gridImportKwh: importKwh,
						dynamicCostEur: dynamic,
						fixedTariffCostEur: fixed,
						savingsVsFixedEur: savingsVsFixedEur(
							fixed,
							dynamic,
						),
					},
					periodRewards,
				);
			} else {
				const fixed =
					fixedTariffCostForRange({
						gridImportKwh: homeAgg.gridImportKwh,
						compareTariffCtPerKwh: tariffFor(periodRange.fromKey, periodRange.toKey).ctPerKwh,
						monthlyBaseEur: tariffFor(periodRange.fromKey, periodRange.toKey).monthlyBaseEur,
						fromKey: periodRange.fromKey,
						toKey: periodRange.toKey,
					}) ?? homeAgg.fixedTariffCostEur;
				homeAgg = applyHomeGridRewards(
					{
						...homeAgg,
						fixedTariffCostEur: fixed,
						savingsVsFixedEur: savingsVsFixedEur(
							fixed,
							homeAgg.dynamicCostEur,
						),
					},
					periodRewards,
				);
			}
			homePeriod = homeAgg;
			mobPeriod = sumMobilityDays(
				periodMobs,
				{
					evKwhPer100: evCons.value,
					fuelPriceEurPerL: fuelPrice,
					iceLPer100Km: cfg.iceLPer100Km,
					evKwhPer100KmSource: evCons.source === "missing" ? null : evCons.source,
				},
				periodRewards,
			);
		}
	}
	const energyPeriodKeys = periodRange
		? dayKeysInRange(persist.days, periodRange.fromKey, periodRange.toKey)
		: [];
	const energyPeriod = sumEnergeticDays(
		energyPeriodKeys.map((key) => persist.days[key]?.energy),
		{
			period: periodId,
			periodLabelDe: periodMeta.periodLabelDe,
			fromKey: periodMeta.fromKey,
			toKey: periodMeta.toKey,
		},
	);
	const legacyPeriodCharges = legacyDailyChargesForKeys(persist.days, energyPeriodKeys);
	const legacyPeriodKwh = legacyPeriodCharges.reduce((sum, row) => sum + row.chargedKwh, 0);
	const comparedPeriodEnergy = legacyPeriodKwh > 0 ? { ...energyPeriod,
		evChargedKwh: Math.round(((energyPeriod.evChargedKwh ?? 0) + legacyPeriodKwh) * 1000) / 1000,
		evPvKwh: null, evPvSharePct: null } : energyPeriod;

	const homeTodaySum = reconcileHomeEnergy(buildHomeSummary("today", day.home, reasonsHome, { periodLabelDe: "Heute", fromKey: dateKey, toKey: dateKey }), day.energy,
		{ feedInCtPerKwh: cfg.feedInCtPerKwh });
	const homeMonthSum = reconcileHomeEnergy(buildHomeSummary("month", homeMonth, reasonsHome, {
		periodLabelDe: "Dieser Monat",
		fromKey: dateKey.slice(0, 7) + "-01",
		toKey: dateKey,
	}), energyMonth, { preserveTibberMonthlyComparison: hasPairedTibberMonth, feedInCtPerKwh: cfg.feedInCtPerKwh });
	const homePeriodSum = reconcileHomeEnergy(buildHomeSummary(periodId, homePeriod, [...reasonsHome, ...reasonsPeriod], periodMeta), energyPeriod,
		{ preserveTibberMonthlyComparison: periodId === "this_month" && periodRange?.fromKey === `${dateKey.slice(0, 7)}-01`
			? hasPairedTibberMonth : pairedPeriodComparison,
			feedInCtPerKwh: cfg.feedInCtPerKwh });
	const mobilityOptions = (keys: string[], fromKey: string, toKey: string,
		rewards: { creditEur: number | null; source: string }) => {
		const measured = measuredChargeForKeys(persist.days, keys);
		return { iceLPer100Km: cfg.iceLPer100Km,
			provisionalHomeCostEur: measured.costEur,
			provisionalChargedKwh: measured.chargedKwh,
			invoicedKwh: measured.invoicedKwh,
			invoicedEur: measured.invoicedEur,
			pendingInvoices: measured.pending,
			billedRewardsEur: rewards.source === "billing" ? rewards.creditEur : null,
			finalized: measured.pending === 0 && rewardsForRangeFinal(persist,
				fromKey, toKey, dateKey, cfg.gridRewardsEnabled),
		};
	};
	const mobTodaySum = reconcileMobilityEnergy(buildMobilitySummary("today", day.mobility, openSessions, reasonsMob), day.energy,
		mobilityOptions([dateKey], dateKey, dateKey, todayRewards));
	const mobMonthSum = reconcileMobilityEnergy(buildMobilitySummary("month", mobMonth, openSessions, reasonsMob, {
		periodLabelDe: "Dieser Monat",
		fromKey: dateKey.slice(0, 7) + "-01",
		toKey: dateKey,
	}), energyMonth, mobilityOptions(monthDayKeys, dateKey.slice(0, 7) + "-01", dateKey, monthRewards));
	const mobPeriodSum = reconcileMobilityEnergy(buildMobilitySummary(
		periodId,
		mobPeriod,
		openSessions,
		[...reasonsMob, ...reasonsPeriod],
		periodMeta,
	), comparedPeriodEnergy, mobilityOptions(energyPeriodKeys, periodMeta.fromKey, periodMeta.toKey,
		periodId === "this_month" && periodMeta.fromKey === `${dateKey.slice(0, 7)}-01`
			? monthRewards : resolvePeriodGridRewards({ enabled: cfg.gridRewardsEnabled,
			fromKey: periodMeta.fromKey, toKey: periodMeta.toKey, todayKey: dateKey,
			mappedMonthEur: rewardsCreditMonth, monthRewardsBilling: persist.monthRewardsBilling ?? {},
			dayCredits: energyPeriodKeys.map((key) => ({ dateKey: key,
				creditEur: persist.days[key]!.home.gridRewardsCreditEur })) })));
	const measuredChargeRows = energyPeriodKeys.flatMap((key) => (persist.days[key]?.chargeRuns ?? [])
		.map((run) => ({ run, dayFuelPrice: persist.days[key]?.mobility?.iceFuelPriceEurPerL ?? fuelPrice })))
		.map(({ run, dayFuelPrice }) => {
			const km = evCons.value && evCons.value > 0 ? run.chargedKwh * 100 / evCons.value : null;
			// Spritpreis des Ladetags, nicht der heutige: vergangene Ladungen behalten ihren damaligen Vergleich.
			const iceEur = iceCostForKm({ km, lPer100Km: cfg.iceLPer100Km,
				fuelPriceEurPerL: dayFuelPrice }).costEur;
			return { ...run, kmEquivalent: km === null ? null : Math.round(km),
				iceCostEur: iceEur,
				advantageEur: iceEur === null || run.costEur === null ? null : Math.round((iceEur - run.costEur) * 100) / 100 };
		})
		.sort((a, b) => b.startedAtIso.localeCompare(a.startedAtIso));
	const groupedPeriod = periodId === "this_year" || periodId === "last_year" ||
		periodId === "this_quarter" || periodId === "last_quarter" || /^year_\d{4}$/.test(periodId);
	if (!groupedPeriod) mobPeriodSum.chargeRuns = measuredChargeRows;
	if (!groupedPeriod) mobPeriodSum.legacyDailyCharges = legacyPeriodCharges;
	if (periodRange && groupedPeriod) {
		const rows: NonNullable<MobilityCompareSummary["monthlyBreakdown"]> = [];
		let month = periodRange.fromKey.slice(0, 7);
		while (month <= periodRange.toKey.slice(0, 7) && rows.length < 120) {
			const [y, m] = month.split("-").map(Number);
			const first = `${month}-01`;
			const last = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
			const fromKey = first < periodRange.fromKey ? periodRange.fromKey : first;
			const toKey = last > periodRange.toKey ? periodRange.toKey : last;
			const monthKeys = dayKeysInRange(persist.days, fromKey, toKey);
			const monthPrices = sumTibberPairedRange({ fromKey, toKey, todayKey: dateKey,
				jsonDailyRaw, jsonMonthlyRaw,
				currentMonth: hasPairedTibberMonth ? reconciledTibberMonth : { gridImportKwh: null, dynamicCostEur: null } });
			const priceSegment = monthPrices.segments[0];
			const fixedCost = priceSegment ? fixedTariffCostForRange({ gridImportKwh: priceSegment.gridImportKwh,
				compareTariffCtPerKwh: tariffFor(fromKey, toKey).ctPerKwh,
				monthlyBaseEur: tariffFor(fromKey, toKey).monthlyBaseEur, fromKey, toKey }) : null;
			const monthEnergy = sumEnergeticDays(monthKeys.map((key) => persist.days[key]?.energy),
				{ period: `month_${month}`, periodLabelDe: month, fromKey, toKey });
			const legacyMonthKwh = legacyDailyChargesForKeys(persist.days, monthKeys)
				.reduce((sum, row) => sum + row.chargedKwh, 0);
			const comparedMonthEnergy = legacyMonthKwh > 0 ? { ...monthEnergy,
				evChargedKwh: Math.round(((monthEnergy.evChargedKwh ?? 0) + legacyMonthKwh) * 1000) / 1000,
				evPvKwh: null, evPvSharePct: null } : monthEnergy;
			const billed = persist.monthRewardsBilling?.[month]?.creditEur ?? null;
			const wholeMonth = fromKey === first && toKey === last;
			const monthMob = sumMobilityDays(monthKeys.map((key) => persist.days[key]!.mobility),
				{ evKwhPer100: evCons.value, fuelPriceEurPerL: fuelPrice,
					iceLPer100Km: cfg.iceLPer100Km,
					evKwhPer100KmSource: evCons.source === "missing" ? null : evCons.source },
				{ creditEur: wholeMonth ? billed : null, source: wholeMonth && billed !== null ? "billing" : "off" });
			const monthlyOptions = mobilityOptions(monthKeys, fromKey, toKey,
				{ creditEur: wholeMonth ? billed : null, source: wholeMonth && billed !== null ? "billing" : "off" });
			monthlyOptions.finalized = monthlyOptions.finalized && monthEnergy.daysWithTelemetry === monthEnergy.daysTotal;
			const monthly = reconcileMobilityEnergy(buildMobilitySummary(`month_${month}`, monthMob, 0, []),
				comparedMonthEnergy, monthlyOptions);
			rows.push({ month, fromKey, toKey,
				homeSavingsEur: savingsVsFixedEur(fixedCost, priceSegment?.dynamicCostEur ?? null),
				gridImportKwh: priceSegment?.gridImportKwh ?? null,
				chargedKwh: monthly.homeChargedKwh ?? null,
				evCostEur: monthly.evTotalCostEur ?? monthly.estimatedEvCostEur ?? null,
				iceCostEur: monthly.iceCostEur,
				mobilitySavingsEur: monthly.savingsVsIceEur ?? monthly.estimatedSavingsVsIceEur ?? null,
				status: monthly.comparisonStatus ?? "unvollständig" });
			month = `${y + (m === 12 ? 1 : 0)}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}`;
		}
		mobPeriodSum.monthlyBreakdown = rows;
	}

	const overviewFor = (
		home: HouseCompareSummary,
		mob: MobilityCompareSummary,
		energy: { houseConsumptionKwh?: number | null; coveragePct?: number | null; daysTotal?: number; daysWithTelemetry?: number } | null | undefined,
		daysTotal: number,
		daysMeasured: number,
		running: boolean,
	) => buildSavingsOverview({
		daysTotal,
		daysMeasured,
		coveragePct: energy?.coveragePct ?? null,
		houseConsumptionKwh: energy?.houseConsumptionKwh ?? null,
		evHomeChargedKwh: mob.homeChargedKwh ?? null,
		compareTariffCtPerKwh: cfg.compareTariffCtPerKwh,
		fixedTariffCostEur: home.fixedTariffCostEur,
		fixedTariffImportKwh: home.comparisonGridImportKwh ?? home.gridImportKwh,
		dynamicCostEur: home.dynamicCostEur,
		feedInCreditEur: home.feedInCreditEur ?? null,
		gridRewardsCreditEur: home.gridRewardsCreditEur,
		publicInvoicedEur: mob.publicInvoicedEur ?? null,
		iceCostEur: mob.iceCostEur,
		running,
	});
	const overviewToday = overviewFor(homeTodaySum, mobTodaySum, day.energy, 1, day.energy ? 1 : 0, true);
	const overviewPeriod = overviewFor(homePeriodSum, mobPeriodSum, energyPeriod, energyPeriod.daysTotal ?? 0,
		energyPeriod.daysWithTelemetry ?? 0, (periodMeta.toKey ?? "") >= dateKey);

	const safeCfg: Partial<StatisticsAdminConfig> = {
		enabled: cfg.enabled,
		compareTariffCtPerKwh: cfg.compareTariffCtPerKwh,
		compareTariffMonthlyBaseEur: cfg.compareTariffMonthlyBaseEur,
		tibberMonthlyBaseEur: cfg.tibberMonthlyBaseEur,
		tibberMonthlyGridFeeEur: cfg.tibberMonthlyGridFeeEur,
		tibberDailyGridFeeEur: cfg.tibberDailyGridFeeEur,
		iceFuelType: cfg.iceFuelType,
		iceLPer100Km: cfg.iceLPer100Km,
		gridRewardsEnabled: cfg.gridRewardsEnabled,
		feedInCtPerKwh: cfg.feedInCtPerKwh,
		batteryWearCostCtPerKwh: cfg.batteryWearCostCtPerKwh,
		statisticsStartDate: cfg.statisticsStartDate,
	};

	await setIfChanged(host, STATISTICS_STATES.enabled, true);
	await setIfChanged(host, STATISTICS_STATES.lastRunAt, now.toISOString());
	await setIfChanged(host, STATISTICS_STATES.configJson, JSON.stringify(safeCfg));
	await setIfChanged(host, STATISTICS_STATES.periodOptionsJson, JSON.stringify(periodOptions));
	await setIfChanged(host, STATISTICS_STATES.homeTodayJson, JSON.stringify({ ...homeTodaySum, savingsOverview: overviewToday, meterComparison: meterComparison(persist, dateKey, dateKey, "today") }));
	await setIfChanged(host, STATISTICS_STATES.homeMonthJson, JSON.stringify(homeMonthSum));
	await setIfChanged(host, STATISTICS_STATES.homePeriodJson, JSON.stringify({ ...homePeriodSum, savingsOverview: overviewPeriod, meterComparison: meterComparison(persist, periodMeta.fromKey, periodMeta.toKey, periodId) }));
	await setIfChanged(host, STATISTICS_STATES.mobilityTodayJson, JSON.stringify(mobTodaySum));
	await setIfChanged(host, STATISTICS_STATES.mobilityMonthJson, JSON.stringify(mobMonthSum));
	await setIfChanged(host, STATISTICS_STATES.mobilityPeriodJson, JSON.stringify(mobPeriodSum));
	await setIfChanged(host, STATISTICS_STATES.energyTodayJson, JSON.stringify({ ...day.energy, batteryMinimum: day.batteryMinimum ?? null, boundaryEstimated: day.boundaryEstimated === true }));
	await setIfChanged(host, STATISTICS_STATES.energyMonthJson, JSON.stringify(energyMonth));
	await setIfChanged(host, STATISTICS_STATES.energyPeriodJson, JSON.stringify(energyPeriod));
	for (const scope of ["today", "period"] as const) {
		const energy = (scope === "today" ? day.energy : energyPeriod) as unknown as Record<string, unknown> | null;
		for (const field of STATISTICS_ENERGY_FIELDS) await setIfChanged(host, statisticsEnergyState(scope, field), asNum(energy?.[field]));
	}
	await setIfChanged(host, "statistics.energy.today.battery_min_soc_pct", day.batteryMinimum?.socPct ?? null);
	await setIfChanged(host, "statistics.energy.today.battery_min_at", day.batteryMinimum?.atIso ?? "");
	await setIfChanged(host, STATISTICS_STATES.homeTodaySavingsEur, homeTodaySum.savingsVsFixedEur);
	await setIfChanged(host, STATISTICS_STATES.homeMonthSavingsEur, homeMonthSum.savingsVsFixedEur);
	await setIfChanged(host, STATISTICS_STATES.homePeriodSavingsEur, homePeriodSum.savingsVsFixedEur);
	await setIfChanged(host, STATISTICS_STATES.mobilityTodaySavingsEur, mobTodaySum.savingsVsIceEur);
	await setIfChanged(host, STATISTICS_STATES.mobilityMonthSavingsEur, mobMonthSum.savingsVsIceEur);
	await setIfChanged(host, STATISTICS_STATES.mobilityPeriodSavingsEur, mobPeriodSum.savingsVsIceEur);

	const flatSet = (id: string, val: ioBroker.StateValue) => setIfChanged(host, id, val);
	await setIfChanged(host, STATISTICS_FLAT.statisticsStartDate, statisticsStartKey ?? "");
	await publishHomeFlat(flatSet, STATISTICS_FLAT.homeToday, homeTodaySum, "Heute");
	await publishHomeFlat(flatSet, STATISTICS_FLAT.homePeriod, homePeriodSum, periodMeta.periodLabelDe);
	await publishMobilityFlat(flatSet, STATISTICS_FLAT.mobilityToday, mobTodaySum, "Heute");
	await publishMobilityFlat(flatSet, STATISTICS_FLAT.mobilityPeriod, mobPeriodSum, periodMeta.periodLabelDe);

	await setIfChanged(
		host,
		STATISTICS_STATES.publicPendingJson,
		JSON.stringify(day.publicSessions.filter((s) => s.status === "pending_invoice")),
	);

	const reason =
		[
			homeTodaySum.savingsVsFixedEur !== null
				? `Haus heute Tibber vs. Festtarif: ${homeTodaySum.savingsVsFixedEur.toFixed(2)} €.`
				: reasonsHome[0] ?? "Haus: Daten unvollständig.",
			homePeriodSum.savingsVsFixedEur !== null
				? `Haus ${periodMeta.periodLabelDe}: ${homePeriodSum.savingsVsFixedEur.toFixed(2)} €.`
				: reasonsPeriod[0] ?? "",
			mobTodaySum.savingsVsIceEur !== null
				? `Mobilität heute vs. Verbrenner: ${mobTodaySum.savingsVsIceEur.toFixed(2)} €.`
				: reasonsMob[0] ?? "Mobilität: Daten unvollständig.",
			mobPeriodSum.savingsVsIceEur !== null
				? `Mobilität ${periodMeta.periodLabelDe}: ${mobPeriodSum.savingsVsIceEur.toFixed(2)} €.`
				: "",
			openSessions > 0 ? `${openSessions} Schnellader-Session(s) ohne Rechnung.` : "",
		]
			.filter(Boolean)
			.join(" ");
	await setIfChanged(host, STATISTICS_STATES.reasonDe, reason);
	await setIfChanged(host, STATISTICS_STATES.reportJson, JSON.stringify(buildStatisticsReport(persist.days, dateKey)));

	await flushPersist(host);
}

export function __resetStatisticsForTest(): void {
	persistCache = null;
	persistDirty = false;
}

export function isStatisticsRelatedState(relativeId: string): boolean {
	return (
		relativeId === STATISTICS_STATES.publicSubmitRequest ||
		relativeId === STATISTICS_STATES.adjustRequest ||
		relativeId.startsWith("statistics.")
	);
}

export async function handleStatisticsStateChange(
	host: StatisticsHost,
	relativeId: string,
	val: unknown,
	ack: boolean,
): Promise<boolean> {
	// period_id: VIS kann mit ack:true schreiben — trotzdem neu rechnen.
	if (relativeId === STATISTICS_STATES.periodId) {
		const normalized = normalizePeriodId(val, "this_month");
		const cur = await host.getStateAsync(STATISTICS_STATES.periodId);
		if (cur?.val !== normalized || cur?.ack !== true) {
			await host.setStateAsync(STATISTICS_STATES.periodId, { val: normalized, ack: true });
		}
		await tickStatistics(host);
		try {
			if (typeof host.getAbsolutePath === "function") {
				const { tickEconomics } = await import("../economics/tick.js");
				await tickEconomics(host as unknown as Parameters<typeof tickEconomics>[0]);
			}
		} catch {
			/* Economics folgt demselben Zeitraum; Fehler hier dürfen die Statistik nicht blockieren. */
		}
		return true;
	}
	if (
		(relativeId !== STATISTICS_STATES.publicSubmitRequest &&
			relativeId !== STATISTICS_STATES.adjustRequest) ||
		ack
	) {
		return relativeId.startsWith("statistics.");
	}
	void val;
	await tickStatistics(host);
	return true;
}
