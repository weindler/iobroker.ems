import { warnOnce } from "../../ems_light/log_once";
import { ensurePvBiasStates } from "./ensure_states";
import { markMemoryPhase, tickProfileStart, tickProfileMark, tickProfileEnd } from "../../app/memory_diag";
import { runPvBiasLearning, type PvBiasRunHost } from "./run";
import { pvBiasConfigFromAdapter } from "./config";
import { ensurePriceLearningStates, runPriceLearning } from "../price_learning";
import { ensurePriceForecastLearningStates, runPriceForecastLearning } from "../price_forecast";
import { ensureEnergyforecastStates } from "../energyforecast/ensure_states";
import { getTibberActualPrices, resolvePriceForecastSource, runEnergyforecast, type EnergyforecastHost } from "../energyforecast/run";
import { akkudoktorStatusDe, priceForecastSourceFromConfig, runAkkudoktor, type AkkudoktorHost } from "../akkudoktor/run";
import { ensurePriceOutlookStates, runPriceOutlook, type PriceOutlookHost } from "../price_outlook";
import { ensureHouseLoadLearningStates, runHouseLoadLearning } from "../house_load";
import { ensureThermalRuntimeLearningStates, runThermalRuntimeLearning } from "../thermal_runtime";
import { ensureThermalBoilerLearningStates, runThermalBoilerLearning } from "../thermal_boiler";
import { ensureBatteryRuntimeLearningStates, runBatteryRuntimeLearning } from "../battery_runtime";
import {
	ensureGridBalanceEconomicsStates,
	runGridBalanceEconomicsLearning,
} from "../grid_balance_economics";
import { ensureEnergyDailyRollupForLearning } from "../energy_daily_rollup";
import { ensurePowerRollupForLearning } from "../power_rollup";
import { ensurePvHorizonLearningStates, runPvHorizon } from "../pv_horizon";
import { ensureDayTelemetryStates } from "../day_telemetry";
import { ensureDailyEvaluatorStates, runDailyEvaluatorBatch, type DailyEvaluatorHost } from "../daily_evaluator";
import { runClimateSharedPowerLearning, type ClimateSharedPowerHost } from "../climate_shared_power";
import { ensureClimateSharedPowerRootStates } from "../climate_shared_power/ensure_states";
import { runClimateThermalLearning, type ClimateThermalHost } from "../climate_thermal";
import { ensureClimateThermalRootStates } from "../climate_thermal/ensure_states";
import { ensureShadowEngineStates, runShadowEngineBatch, type ShadowEngineHost } from "../shadow_engine";
import { ensureEconomicsStates, tickEconomics, type EconomicsHost } from "../../economics";
import { intentAdminConfigFromAdapter } from "../../intent/config";
import { withLearningDataPath } from "../data_dir";
import { withHistoryBridge } from "../history_bridge";
import {
	ensureLearningPersistenceStates,
	mirrorLearningPersistenceToStates,
	restoreLearningPersistenceFromStates,
	type PersistenceMirrorHost,
} from "../persistence_mirror";
import type { StateHost } from "../../ems_light/state_util";
import { isWinterOperationActive } from "../../season_control";

let pvBiasTimer: NodeJS.Timeout | null = null;
let learningTickInFlight = false;
let priceOutlookRunInFlight: Promise<void> | null = null;

export type LearningStateTreeHost = PvBiasRunHost & StateHost & PersistenceMirrorHost;

/** Phase B — Learning-States ohne Timer oder Persist-Restore. */
export async function ensureLearningStateTree(adapter: ioBroker.Adapter): Promise<LearningStateTreeHost> {
	const host = withHistoryBridge(
		adapter,
		withLearningDataPath(adapter, adapter as unknown as PvBiasRunHost & StateHost),
	) as LearningStateTreeHost;
	await ensurePvBiasStates(host);
	await ensurePvHorizonLearningStates(host);
	await ensurePriceLearningStates(host);
	await ensurePriceForecastLearningStates(host);
	await ensureEnergyforecastStates(host);
	await ensurePriceOutlookStates(host);
	await ensureHouseLoadLearningStates(host);
	await ensureThermalRuntimeLearningStates(host);
	await ensureThermalBoilerLearningStates(host);
	await ensureBatteryRuntimeLearningStates(host);
	await ensureGridBalanceEconomicsStates(host);
	await ensureDayTelemetryStates(host);
	await ensureDailyEvaluatorStates(host);
	await ensureClimateSharedPowerRootStates(host);
	await ensureClimateThermalRootStates(host);
	await ensureShadowEngineStates(host);
	await ensureEconomicsStates(host);
	await ensureLearningPersistenceStates(host);
	return host;
}

/** Phase D/F — Learning-Timer (Persist-Restore erfolgt in Phase D). */
export async function startPvBiasLearningRuntime(
	adapter: ioBroker.Adapter,
	host: LearningStateTreeHost,
): Promise<void> {
	const cfg = pvBiasConfigFromAdapter(adapter.config);
	stopPvBiasLearning();

	await host.setStateAsync("learning.price_outlook.status", { val: "starting", ack: true });
	await host.setStateAsync("learning.price_outlook.status_de", {
		val: "Erster Preis- und PV-Prognoselauf wird aufgebaut.",
		ack: true,
	});
	void runPriceOutlookImmediately(host).catch((e) => {
		adapter.log.error(`price_outlook initial run: ${e instanceof Error ? e.message : String(e)}`);
	});

	void runLearningTick(host, "startup").catch((e) => {
		adapter.log.error(`PV-Bias/Horizon initial run: ${e}`);
	});

	pvBiasTimer = setInterval(() => {
		void runLearningTick(host, "interval").catch((e) => {
			adapter.log.error(`PV-Bias/Horizon tick: ${e}`);
		});
	}, cfg.intervalSec * 1000);

	adapter.log.debug?.(
		`EMS-Light PV-Bias + PV-Horizon + Price + House-Load + Thermal + Battery-Runtime ready (read-only, interval ${cfg.intervalSec}s)`,
	);
}

/**
 * Der externe Preis-/PV-Ausblick darf beim Start nicht hinter dem langen History-Backfill warten.
 * Ein gemeinsam genutztes Promise verhindert dabei parallele SMARD-/Bright-Sky-Abrufe.
 */
function runPriceOutlookImmediately(host: PriceOutlookHost): Promise<void> {
	if (priceOutlookRunInFlight) return priceOutlookRunInFlight;
	const run = runPriceOutlook(host).catch(async (error) => {
		const message = error instanceof Error ? error.message : String(error);
		await host.setStateAsync("learning.price_outlook.status", { val: "error", ack: true });
		await host.setStateAsync("learning.price_outlook.status_de", {
			val: `Preisprognose konnte nicht aufgebaut werden: ${message}`,
			ack: true,
		});
		await host.setStateAsync("learning.price_outlook.error", { val: message, ack: true });
		throw error;
	}).finally(() => {
		if (priceOutlookRunInFlight === run) priceOutlookRunInFlight = null;
	});
	priceOutlookRunInFlight = run;
	return run;
}

/** Beim Neustart schwere Lernmodule überspringen, wenn ihr Ergebnis noch frisch ist (spart Arbeitsspeicher). */
export const STARTUP_SKIP_MAX_AGE_MS = 3 * 3_600_000;

export function isFreshLastRun(value: unknown, nowMs: number, maxAgeMs: number = STARTUP_SKIP_MAX_AGE_MS): boolean {
	if (typeof value !== "string" || value === "") return false;
	const ts = Date.parse(value);
	if (!Number.isFinite(ts)) return false;
	const age = nowMs - ts;
	return age >= 0 && age < maxAgeMs;
}

/**
 * Batterie-Laufzeit lädt je Lauf 91 Tage Rohdaten (rund 660 MB Heap-Spitze, gemessen am 16.11.). Das Ergebnis
 * (Nachtbedarf, Reserve) ändert sich nur langsam; deshalb im Intervall nur alle 6 h (5,5 h Schwelle gegen Zeitdrift).
 */
export const BATTERY_RUNTIME_INTERVAL_MIN_AGE_MS = 5.5 * 3_600_000;

async function startupResultIsFresh(host: StateHost, stateId: string, trigger: string): Promise<boolean> {
	if (trigger !== "startup") return false;
	try {
		return isFreshLastRun((await host.getStateAsync(stateId))?.val, Date.now());
	} catch {
		return false;
	}
}

async function intervalResultIsFresh(
	host: StateHost,
	stateId: string,
	trigger: string,
	minAgeMs: number,
): Promise<boolean> {
	if (trigger === "startup") return startupResultIsFresh(host, stateId, trigger);
	try {
		return isFreshLastRun((await host.getStateAsync(stateId))?.val, Date.now(), minAgeMs);
	} catch {
		return false;
	}
}

async function batteryRuntimeResultIsFresh(host: StateHost, trigger: string): Promise<boolean> {
	return intervalResultIsFresh(host, "learning.battery_runtime.last_run", trigger, BATTERY_RUNTIME_INTERVAL_MIN_AGE_MS);
}

/** Netzausgleich-Wirtschaft liest bis zu 45 Tagesdateien; Ergebnis ändert sich langsam → nicht stündlich. */
export const GRID_BALANCE_ECONOMICS_INTERVAL_MIN_AGE_MS = 5.5 * 3_600_000;

async function runLearningTick(
	host: PvBiasRunHost & StateHost,
	trigger: "startup" | "interval" = "interval",
): Promise<void> {
	if (learningTickInFlight) return;
	learningTickInFlight = true;
	const mark = (name: string): void => {
		if (trigger === "startup") markMemoryPhase(`lernlauf: ${name}`);
		tickProfileMark(name);
	};
	tickProfileStart(trigger);
	try {
		const seasonalPause = isWinterOperationActive();
		const heaterPaused = seasonalPause || (await host.getStateAsync("addons.immersion_heater.mode"))?.val === "off";
		const climatePaused = seasonalPause || (await host.getStateAsync("addons.air_conditioning.mode"))?.val === "off";
		/*
		 * Boiler zuerst: Live-Diagnose darf nicht hinter PV-Bias/House-Load/90-Tage-Puffer-History
		 * in der gemeinsamen History-Queue stecken bleiben.
		 */
		if (!heaterPaused) {
			try {
				await runThermalBoilerLearning(host, { trigger: trigger === "startup" ? "startup" : "learning_tick" });
			} catch (e) {
				host.log.error(`Boiler-Learning tick: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		mark("boiler");
		await ensureEnergyDailyRollupForLearning(host);
		mark("tages-rollup");
		await runPvBiasLearning(host);
		mark("pv-bias");
		await runPriceLearning(host);
		mark("preis-lernen");
		try {
			await runEnergyforecast(host as unknown as EnergyforecastHost);
		} catch (e) {
			warnOnce(host.log, "energyforecast.fetch", `Energyforecast: ${e instanceof Error ? e.message : String(e)}`);
		}
		try {
			await runAkkudoktor(host as unknown as AkkudoktorHost, getTibberActualPrices());
			// Quelle jetzt wählen, damit „Planung nutzt …“ nicht eine Runde hinterherhinkt.
			if (priceForecastSourceFromConfig((host as unknown as { config?: unknown }).config) !== "energyforecast") {
				resolvePriceForecastSource(Date.now());
				await host.setStateAsync("learning.energyforecast.akkudoktor_status_de", { val: akkudoktorStatusDe(), ack: true });
			}
		} catch (e) {
			warnOnce(host.log, "akkudoktor.fetch", `Akkudoktor-Preisprognose: ${e instanceof Error ? e.message : String(e)}`);
		}
		// Rollup-Backfill vor House-Load/Battery — sonst fällt der erste Lauf auf history.0 zurück.
		mark("energyforecast");
		await ensurePowerRollupForLearning(host);
		mark("leistungs-rollup");
		// House/Thermal/Battery vor Price Forecast — Forecast-Matching lädt viele History-Tage.
		await runHouseLoadLearning(host);
		mark("hauslast");
		if (!heaterPaused) await runThermalRuntimeLearning(host);
		mark("thermik");
		if (!(await batteryRuntimeResultIsFresh(host, trigger))) {
			await runBatteryRuntimeLearning(host);
		}
		mark("batterie-laufzeit");
		try {
			const timezone = intentAdminConfigFromAdapter(host.config).timezone || "Europe/Berlin";
			if (
				!(await intervalResultIsFresh(
					host,
					"learning.grid_balance_economics.last_run",
					trigger,
					GRID_BALANCE_ECONOMICS_INTERVAL_MIN_AGE_MS,
				))
			) {
				await runGridBalanceEconomicsLearning(host, { timezone });
			}
		} catch (e) {
			host.log.error(`grid_balance_economics: ${e instanceof Error ? e.message : String(e)}`);
		}
		mark("netzausgleich-wirtschaft");
		await runPriceForecastLearning(host);
		mark("preis-prognose");
		try {
			await runPriceOutlookImmediately(host as unknown as PriceOutlookHost);
		} catch (e) {
			host.log.error(`price_outlook: ${e instanceof Error ? e.message : String(e)}`);
		}
		mark("preis-ausblick");
		await runPvHorizon(host);
		mark("pv-horizont");
		await mirrorLearningPersistenceToStates(host as unknown as PersistenceMirrorHost);
		/*
		 * BLOCK A — Daily Evaluator (rein additiv/diagnostisch). Liest nur day_telemetry,
		 * schreibt ausschließlich in sein eigenes findings/scores/learning_state_v1 —
		 * nie in die aktiven Learning-Module oberhalb und nie ins reale Planner-/
		 * Control-Verhalten. Läuft bewusst im selben (langsamen) Lern-Intervall statt
		 * im schnellen EMS-Tick, da day_telemetry-Tage ohnehin nur einmal täglich
		 * abschließen.
		 */
		try {
			const timezone = intentAdminConfigFromAdapter(host.config).timezone || "Europe/Berlin";
			await runDailyEvaluatorBatch(host as unknown as DailyEvaluatorHost, { timezone });
		} catch (e) {
			host.log.error(`daily_evaluator batch: ${e instanceof Error ? e.message : String(e)}`);
		}
		mark("tageswertung");
		/*
		 * PHASE 3 — Shared-Power/Climate Learning. Liest nur day_telemetry (ClimateRunSegments),
		 * schreibt ausschließlich in seine eigene Persistenz/States — keine Fremd-Writes, kein
		 * Einfluss auf andere Learning-Module. Läuft im selben langsamen Lern-Intervall.
		 */
		if (!climatePaused) {
			try {
				await runClimateSharedPowerLearning(host as unknown as ClimateSharedPowerHost);
			} catch (e) {
				host.log.error(`climate_shared_power learning: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		/*
		 * Predictive Climate Foundation — Thermal Learning. Liest nur day_telemetry,
		 * schreibt ausschließlich eigene Persistenz/States. Kein Einfluss auf
		 * planCooling / Runtime / Unified / Shared-Power-Steuerung.
		 */
		if (!climatePaused) {
			try {
				await runClimateThermalLearning(host as unknown as ClimateThermalHost);
			} catch (e) {
				host.log.error(`climate_thermal learning: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		/*
		 * PHASE 5 — Shadow/Counterfactual-Engine. Rein additiv/diagnostisch, liest nur
		 * day_telemetry + Config, schreibt ausschließlich in seine eigene Persistenz. Läuft
		 * batch-weise (wie Daily Evaluator) im selben langsamen Lern-Intervall — kein
		 * täglicher 90-Tage-Replay, nur der jeweils neue Backlog.
		 */
		try {
			const timezone = intentAdminConfigFromAdapter(host.config).timezone || "Europe/Berlin";
			await runShadowEngineBatch(host as unknown as ShadowEngineHost, { timezone });
		} catch (e) {
			host.log.error(`shadow_engine batch: ${e instanceof Error ? e.message : String(e)}`);
		}
		mark("schatten-engine");
		/*
		 * PHASE 7 — Wirtschaftlichkeit. Bucht abgeschlossene Tage einmalig (Tarifvorteil aus
		 * Statistik, EMS-Vorteil/KI-Mehrwert aus der Shadow-Engine oben), aktualisiert die
		 * Zeitraum-Aggregation. Kein Fremd-Write, reines Reporting.
		 */
		try {
			await tickEconomics(host as unknown as EconomicsHost);
		} catch (e) {
			host.log.error(`economics tick: ${e instanceof Error ? e.message : String(e)}`);
		}
		mark("wirtschaft");
	} finally {
		tickProfileEnd();
		learningTickInFlight = false;
	}
}

export async function initPvBiasLearning(adapter: ioBroker.Adapter): Promise<void> {
	const host = await ensureLearningStateTree(adapter);
	await startPvBiasLearningRuntime(adapter, host);
}

export function stopPvBiasLearning(): void {
	if (pvBiasTimer) {
		clearInterval(pvBiasTimer);
		pvBiasTimer = null;
	}
}

/** Nur für Tests. */
export function __resetLearningRuntimeForTest(): void {
	stopPvBiasLearning();
	learningTickInFlight = false;
	priceOutlookRunInFlight = null;
}

export function __hasPvBiasLearningTimerForTest(): boolean {
	return pvBiasTimer != null;
}

export function __isLearningTickInFlightForTest(): boolean {
	return learningTickInFlight;
}
