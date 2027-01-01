import { warnOnce } from "../../ems_light/log_once";
import { asNum } from "../../ems_light/state_util";
import { pvBiasConfigFromAdapter, pvBiasConfigReady } from "./config";
import { FROZEN_TODAY_STATE_ID, readFrozenForecast, runForecastFreeze } from "./freeze";
import { fetchPvBiasDayPairs, readStateNum } from "./history";
import { computePvBias } from "./math";
import {
	backfillDailyPersist,
	loadDailyPersist,
	runActualDailySnapshot,
	type SnapshotHost,
} from "./snapshot";
import type { HistoryQueryHost } from "../history_query";
import type { PvBiasComputeResult } from "./types";
import { altSourceConfigFromAdapter, altTodayForGuard, applyAltSourceGuard, BLEND_MIN_PAIRED_DAYS, blendSources, buildSourceCompare, pvBlendStatusDe, pvSourceLabel } from "./alt_source";
import { localDateKey } from "./dates";
import { readAltLive, runAltSourceCapture, withRollupActuals } from "./alt_source_run";

export type PvBiasRunHost = SnapshotHost &
	HistoryQueryHost & {
		config: unknown;
		getStateAsync: (id: string) => Promise<ioBroker.State | null | undefined>;
		getForeignStateAsync?: (id: string) => Promise<ioBroker.State | null | undefined>;
		setStateAsync: (id: string, state: ioBroker.SettableState) => Promise<unknown>;
		log: { info: (msg: string) => void;
		debug?: (msg: string) => void; warn: (msg: string) => void; error: (msg: string) => void };
	};

async function readForeignNum(host: PvBiasRunHost, stateId: string): Promise<number | null> {
	return readStateNum(host, stateId);
}

async function readLiveRawForecast(
	host: PvBiasRunHost,
	configStateId: string,
	fallbackLocalId: string,
): Promise<number | null> {
	const fromConfig = await readForeignNum(host, configStateId);
	if (fromConfig !== null) {
		return fromConfig;
	}
	const local = await host.getStateAsync(fallbackLocalId);
	return asNum(local?.val);
}

async function setNumIfValid(host: PvBiasRunHost, id: string, value: number | null): Promise<void> {
	if (value !== null && Number.isFinite(value)) {
		await host.setStateAsync(id, { val: Math.round(value * 1000) / 1000, ack: true });
	}
}

async function writePvBiasResult(
	host: PvBiasRunHost,
	result: PvBiasComputeResult,
	actualTodayKwh: number | null,
): Promise<void> {
	await setNumIfValid(host, "learning.pv_bias.bias_today_pct", result.biasTodayPct);
	await setNumIfValid(host, "learning.pv_bias.bias_7d_pct", result.bias7dPct);
	await setNumIfValid(host, "learning.pv_bias.bias_30d_pct", result.bias30dPct);
	await setNumIfValid(host, "learning.pv_bias.bias_14d_pct", result.bias14dPct);
	await setNumIfValid(host, "learning.pv_bias.bias_90d_pct", result.bias90dPct);
	await setNumIfValid(host, "learning.pv_bias.model_bias_pct", result.modelBiasPct);
	await setNumIfValid(host, "learning.pv_bias.applied_bias_pct", result.appliedBiasPct);
	await setNumIfValid(host, "learning.pv_bias.corrected_today_kwh", result.correctedTodayKwh);
	await setNumIfValid(host, "learning.pv_bias.corrected_tomorrow_kwh", result.correctedTomorrowKwh);
	await setNumIfValid(host, "learning.pv_bias.confidence_pct", result.confidencePct);
	await setNumIfValid(host, "learning.pv_bias.raw_today_kwh", result.rawTodayKwh);
	await setNumIfValid(host, "learning.pv_bias.raw_tomorrow_kwh", result.rawTomorrowKwh);
	await setNumIfValid(host, "learning.pv_bias.actual_today_kwh", actualTodayKwh);
	await setNumIfValid(host, "learning.pv_bias.sample_days_30d", result.sampleDays30d);
	await setNumIfValid(host, "learning.pv_bias.sample_days_14d", result.sampleDays14d);
	await setNumIfValid(host, "learning.pv_bias.sample_days_90d", result.sampleDays90d);
	await setNumIfValid(host, "learning.pv_bias.coverage_pct", result.coveragePct);
	await setNumIfValid(host, "learning.pv_bias.stability_pct", result.stabilityPct);
	await host.setStateAsync("learning.pv_bias.last_update_ts", {
		val: new Date().toISOString(),
		ack: true,
	});
	await host.setStateAsync("learning.pv_bias.status", { val: result.status, ack: true });
	await host.setStateAsync("learning.pv_bias.reason", { val: result.reason, ack: true });
}

/**
 * Zweitquelle: Live-Werte, Quellenvergleich und Guard. Der Guard ersetzt nur die korrigierten
 * Planungswerte (corrected_*_kwh) durch den niedrigeren Wert, wenn das Bias-Modell schwach belegt ist.
 */
async function publishAltSourceInfo(
	host: PvBiasRunHost,
	result: PvBiasComputeResult,
	altCfg: ReturnType<typeof altSourceConfigFromAdapter>,
	actualStateId: string,
	mainStateId: string,
): Promise<void> {
	const alt = await readAltLive(host, altCfg);
	await setNumIfValid(host, "learning.pv_bias.alt_today_kwh", alt.today);
	await setNumIfValid(host, "learning.pv_bias.alt_tomorrow_kwh", alt.tomorrow);

	const persist = await loadDailyPersist(host);
	const cmp = buildSourceCompare(
		await withRollupActuals(host, persist, actualStateId, localDateKey(new Date())),
	);
	const unguardedToday = result.correctedTodayKwh;
	const unguardedTomorrow = result.correctedTomorrowKwh;

	let guardStatus = "none";
	let visStatus = "";
	if (!altCfg.guardEnabled) {
		guardStatus = "none: Guard in Admin deaktiviert";
	} else if (cmp.pairedDays >= BLEND_MIN_PAIRED_DAYS) {
		// Genug Vergleichstage: beide Quellen nach ihrem gemessenen Fehler mischen (statt Bremse nach unten).
		const bt = blendSources({ correctedMainKwh: result.correctedTodayKwh, altKwh: altTodayForGuard(persist, localDateKey(new Date())), compare: cmp });
		const bm = blendSources({ correctedMainKwh: result.correctedTomorrowKwh, altKwh: alt.tomorrow, compare: cmp });
		if (bt.active) await setNumIfValid(host, "learning.pv_bias.corrected_today_kwh", bt.valueKwh);
		if (bm.active) await setNumIfValid(host, "learning.pv_bias.corrected_tomorrow_kwh", bm.valueKwh);
		guardStatus = bt.active || bm.active ? `blend: heute ${bt.reasonDe} Morgen: ${bm.reasonDe}` : `none: ${bt.reasonDe}`;
		visStatus = bt.active || bm.active
			? pvBlendStatusDe({
				todayKwh: bt.active ? bt.valueKwh : result.correctedTodayKwh,
				tomorrowKwh: bm.active ? bm.valueKwh : result.correctedTomorrowKwh,
				weightAlt: bt.active ? bt.weightAlt : bm.weightAlt,
				pairedDays: cmp.pairedDays,
				mainLabel: pvSourceLabel(mainStateId, "Hauptquelle"),
				altLabel: pvSourceLabel(altCfg.todayStateId, "Zweitquelle"),
			})
			: "";
	} else {
		const guard = applyAltSourceGuard({
			correctedTodayKwh: result.correctedTodayKwh,
			correctedTomorrowKwh: result.correctedTomorrowKwh,
			// Heute: nur eingefrorener Wert (Live-Tageswert schrumpft im Tagesverlauf).
			altTodayKwh: altTodayForGuard(persist, localDateKey(new Date())),
			altTomorrowKwh: alt.tomorrow,
			confidencePct: result.confidencePct,
			sampleDays14d: result.sampleDays14d,
		});
		if (guard.guardToday) await setNumIfValid(host, "learning.pv_bias.corrected_today_kwh", guard.correctedTodayKwh);
		if (guard.guardTomorrow) await setNumIfValid(host, "learning.pv_bias.corrected_tomorrow_kwh", guard.correctedTomorrowKwh);
		guardStatus = guard.guardToday || guard.guardTomorrow ? `active: ${guard.reasonDe}` : `none: ${guard.reasonDe}`;
		if (guard.guardToday || guard.guardTomorrow) host.log.debug?.(`PV-Guard: ${guard.reasonDe}`);
	}
	await host.setStateAsync("learning.pv_bias.guard_status", { val: guardStatus, ack: true });
	await host.setStateAsync("learning.pv_bias.status_de", { val: visStatus, ack: true });
	await host.setStateAsync("learning.pv_bias.compare_json", {
		val: JSON.stringify({
			pairedDays: cmp.pairedDays,
			mainMapePct: cmp.mainMapePct,
			altMapePct: cmp.altMapePct,
			mainBiasPct: cmp.mainBiasPct,
			altBiasPct: cmp.altBiasPct,
			unguardedTodayKwh: unguardedToday,
			unguardedTomorrowKwh: unguardedTomorrow,
			days: cmp.days,
		}),
		ack: true,
	});
}

export async function runPvBiasLearning(host: PvBiasRunHost): Promise<void> {
	const cfg = pvBiasConfigFromAdapter(host.config);

	if (!cfg.enabled) {
		await host.setStateAsync("learning.pv_bias.status", { val: "disabled", ack: true });
		await host.setStateAsync("learning.pv_bias.reason", {
			val: "PV-Bias Learning in Admin deaktiviert.",
			ack: true,
		});
		return;
	}

	if (!pvBiasConfigReady(cfg)) {
		await host.setStateAsync("learning.pv_bias.status", { val: "no_config", ack: true });
		await host.setStateAsync("learning.pv_bias.reason", {
			val: cfg.freezeEnabled
				? "Historie-State für PV-Ist und gültige Freeze-Zeit in Admin konfigurieren."
				: "Historie-States für PV-Ist und PV-Forecast in Admin konfigurieren.",
			ack: true,
		});
		return;
	}

	try {
		await runForecastFreeze(host, cfg);
		await backfillDailyPersist(host, cfg);
		await runActualDailySnapshot(host, cfg);
		const altCfg = altSourceConfigFromAdapter(host.config);
		try {
			await runAltSourceCapture(host, cfg, altCfg);
		} catch (e) {
			host.log.warn(`PV-Zweitquelle: Erfassung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
		}

		const rawTodayKwh = await readLiveRawForecast(
			host,
			cfg.rawTodayStateId,
			"forecast.pv.today_kwh",
		);
		const rawTomorrowKwh = await readLiveRawForecast(
			host,
			cfg.rawTomorrowStateId,
			"forecast.pv.tomorrow_kwh",
		);

		const frozenRead = cfg.freezeEnabled
			? await readFrozenForecast(host)
			: { today: null, tomorrow: null, rolled: false };
		// Nach Tageswechsel vor dem neuen Freeze: fehlende Werte aus dem Live-Rohforecast ergänzen.
		const frozen = {
			today: frozenRead.today ?? (frozenRead.rolled ? rawTodayKwh : null),
			tomorrow: frozenRead.tomorrow ?? (frozenRead.rolled ? rawTomorrowKwh : null),
		};

		// Forecast-History für vergangene Tage: echte Provider-History (mehrtägig).
		// Der ems-interne Freeze-State hat keine Tiefe → nur als Heute-Override nutzen.
		const forecastHistoryStateId =
			cfg.historyForecastStateId || cfg.rawTodayStateId || FROZEN_TODAY_STATE_ID;
		const todayForecastOverride = cfg.freezeEnabled ? frozen.today : null;

		host.log.debug?.(
			`PV-Bias: loading history (90d, actual=${cfg.historyActualStateId || "—"} forecast=${forecastHistoryStateId})…`,
		);
		const dailyPersist = await loadDailyPersist(host);
		const dayPairs = await fetchPvBiasDayPairs(host, cfg.historyActualStateId, forecastHistoryStateId, {
			maxDays: 90,
			todayForecastOverride,
			dailyPersist,
		});
		const pairs = dayPairs.pairs;
		host.log.debug?.(
			`PV-Bias: history loaded, ${pairs.length} valid pair(s) (actual_days=${dayPairs.actualDays}, forecast_days=${dayPairs.forecastDays})`,
		);
		if (pairs.length < Math.min(7, dayPairs.actualDays || 7)) {
			const thinSide =
				dayPairs.forecastDays < dayPairs.actualDays
					? `Forecast-History dünn (${forecastHistoryStateId} → ${dayPairs.forecastDays}d) — history.0 auf diesem State aktivieren`
					: `Ist-History dünn (${cfg.historyActualStateId} → ${dayPairs.actualDays}d) — history.0 prüfen`;
			warnOnce(host.log, "pv_bias.thin", `PV-Bias: nur ${pairs.length} Paar(e) — ${thinSide}.`);
		}
		if (pairs.length === 0) {
			const liveActual = await readStateNum(host, cfg.historyActualStateId);
			const todayForecast = await readStateNum(host, forecastHistoryStateId);
			warnOnce(
				host.log,
				"pv_bias.nopairs",
				`PV-Bias: no pairs — today live actual=${liveActual ?? "—"} forecast=${todayForecast ?? "—"} (Historie am Alias + Provider-Forecast empfohlen)`,
			);
		}

		const forecastForCorrection = cfg.freezeEnabled
			? { today: frozen.today, tomorrow: frozen.tomorrow }
			: { today: rawTodayKwh, tomorrow: rawTomorrowKwh };

		const result = computePvBias(pairs, forecastForCorrection.today, forecastForCorrection.tomorrow);
		if (cfg.freezeEnabled && frozen.today === null) {
			result.status = "insufficient_data";
			result.reason = "Eingefrorener Forecast fehlt — Bias/Korrektur warten auf Freeze-Snapshot.";
		}

		const todayActual =
			pairs.find((p) => p.dayOffset === 0)?.actualKwh ??
			(await readStateNum(host, cfg.historyActualStateId));
		await writePvBiasResult(host, result, todayActual);
		try {
			await publishAltSourceInfo(host, result, altCfg, cfg.historyActualStateId, cfg.rawTodayStateId || cfg.historyForecastStateId);
		} catch (e) {
			host.log.warn(`PV-Zweitquelle: Auswertung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
		}
		host.log.debug?.(
			`PV-Bias: 14d=${result.bias14dPct ?? "—"}% 90d=${result.bias90dPct ?? "—"}% model=${result.modelBiasPct ?? "—"}% applied=${result.appliedBiasPct ?? "—"}% conf=${result.confidencePct}% samples=${result.sampleDays90d} freeze=${cfg.freezeEnabled}`,
		);
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		host.log.error(`PV-Bias Learning: ${msg}`);
		await host.setStateAsync("learning.pv_bias.status", { val: "error", ack: true });
		await host.setStateAsync("learning.pv_bias.reason", {
			val: `Fehler bei PV-Bias-Berechnung: ${msg}`,
			ack: true,
		});
	}
}
