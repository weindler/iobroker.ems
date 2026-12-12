import { tickCarUsage } from "../learning/car_usage/run";
import {
	ensureLearningStateTree,
	startPvBiasLearningRuntime,
	stopPvBiasLearning,
	type LearningStateTreeHost,
} from "../learning/pv_bias";
import { initWeatherLearning, stopWeatherLearning } from "../learning/weather";
import { withLearningDataPath } from "../learning/data_dir";
import {
	initEnergyDailyRollup,
	stopEnergyDailyRollup,
	tickEnergyDailyRollup,
	type EnergyDailyRollupHost,
} from "../learning/energy_daily_rollup";
import {
	tickStatistics,
	type StatisticsHost,
} from "../statistics";
import {
	initPowerRollup,
	stopPowerRollup,
	tickPowerRollup,
	type PowerRollupHost,
} from "../learning/power_rollup";
import { tickDayTelemetry, type DayTelemetryHost } from "../learning/day_telemetry";
import { ensurePolicyStateTree, initPolicyEngine, stopPolicyEngine, type PolicyEngineHost } from "../policy";
import { ensureIntentStates, initIntentEngine, stopIntentEngine, type IntentEngineHost } from "../intent";
import { ensurePlannerStateTree, stopPlanner, type PlannerHost } from "../planner";
import { resetGlobalModesRuntime } from "../global_modes";
import { setAddonModeReplanHook } from "../execution_mode";
import {
	invalidatePublishedPlanForAddonOff,
	requestForcedUnifiedReplan,
} from "../operator/daily_plan/tick";
import { ensureEmsLightStates } from "./ensure_states";
import { EMS_LIGHT_OWN_STATE_SUBSCRIPTIONS } from "./runtime_subscriptions";
import { runEmsLightPhase1Tick } from "./tick";
import type { LiveCacheHost } from "./live_cache";

import { tickNotify, type NotifyHost } from "../notify";
import { startAllocProfile, snapshotAllocProfile, stopAllocProfile, APP_ALLOC_PROFILE_STATE } from "../app/alloc_profile";
import { recordMemorySample, markMemoryPhase, APP_MEMORY_STATE, MEMORY_DIAG_INTERVAL_MS, buildMemoryDiagnostics } from "../app/memory_diag";
const DEFAULT_TICK_SEC = 60;
let memoryDiagLastMs = 0;
let memoryRssPeakMb = 0;
const POLICY_STARTUP_TIMEOUT_MS = 8000;
let tickTimer: NodeJS.Timeout | null = null;
let policyAdapter: ioBroker.Adapter | null = null;
let powerRollupHost: PowerRollupHost | null = null;
let energyDailyRollupHost: EnergyDailyRollupHost | null = null;
let statisticsHost: StatisticsHost | null = null;

function buildRollupHost(adapter: ioBroker.Adapter): PowerRollupHost & EnergyDailyRollupHost {
	const adapterAny = adapter as unknown as Record<string, unknown>;
	const base = withLearningDataPath(adapter, adapter as unknown as LiveCacheHost) as unknown as PowerRollupHost &
		EnergyDailyRollupHost;
	Object.assign(base, {
		namespace: adapter.namespace,
		config: adapter.config,
		log: adapter.log,
		getHistoryAsync: adapter.getHistoryAsync.bind(adapter),
		getStateAsync: adapter.getStateAsync.bind(adapter),
		setStateAsync: adapter.setStateAsync.bind(adapter),
		getForeignStateAsync: adapter.getForeignStateAsync.bind(adapter),
		getObjectAsync: adapter.getObjectAsync.bind(adapter),
		subscribeForeignStatesAsync:
			typeof adapterAny.subscribeForeignStatesAsync === "function"
				? adapterAny.subscribeForeignStatesAsync.bind(adapter)
				: undefined,
		unsubscribeForeignStatesAsync:
			typeof adapterAny.unsubscribeForeignStatesAsync === "function"
				? adapterAny.unsubscribeForeignStatesAsync.bind(adapter)
				: undefined,
	});
	return base;
}

function tickIntervalSec(config: unknown): number {
	if (!config || typeof config !== "object") {
		return DEFAULT_TICK_SEC;
	}
	const raw = (config as Record<string, unknown>).ems_light_tick_interval_sec;
	const n = typeof raw === "number" ? raw : parseInt(String(raw ?? ""), 10);
	if (!Number.isFinite(n) || n < 15 || n > 600) {
		return DEFAULT_TICK_SEC;
	}
	return Math.round(n);
}

async function waitWithStartupTimeout(
	promise: Promise<void>,
	timeoutMs: number,
	onTimeout: () => void,
): Promise<void> {
	let timer: NodeJS.Timeout | null = null;
	try {
		await Promise.race([
			promise,
			new Promise<void>((resolve) => {
				timer = setTimeout(() => {
					onTimeout();
					resolve();
				}, timeoutMs);
			}),
		]);
	} finally {
		if (timer) {
			clearTimeout(timer);
		}
	}
}

let learningHost: LearningStateTreeHost | null = null;

function buildIntentHost(adapter: ioBroker.Adapter): IntentEngineHost {
	const adapterAny = adapter as unknown as Record<string, unknown>;
	const base = withLearningDataPath(adapter, adapter as unknown as LiveCacheHost & IntentEngineHost);
	Object.assign(base, {
		namespace: adapter.namespace,
		config: adapter.config,
		log: adapter.log,
		setObjectNotExistsAsync: adapter.setObjectNotExistsAsync.bind(adapter),
		getStateAsync: adapter.getStateAsync.bind(adapter),
		setStateAsync: adapter.setStateAsync.bind(adapter),
		extendObjectAsync: adapter.extendObjectAsync?.bind(adapter),
		getForeignStateAsync: adapter.getForeignStateAsync.bind(adapter),
		subscribeStatesAsync: adapter.subscribeStatesAsync.bind(adapter),
		unsubscribeStatesAsync: adapter.unsubscribeStatesAsync.bind(adapter),
		subscribeForeignStatesAsync:
			typeof adapterAny.subscribeForeignStatesAsync === "function"
				? adapterAny.subscribeForeignStatesAsync.bind(adapter)
				: undefined,
		unsubscribeForeignStatesAsync:
			typeof adapterAny.unsubscribeForeignStatesAsync === "function"
				? adapterAny.unsubscribeForeignStatesAsync.bind(adapter)
				: undefined,
	});
	return base;
}

/** Referenz auf den in Phase B erzeugten Learning-Host (für Phase D). */
export function getLearningStateTreeHost(): LearningStateTreeHost | null {
	return learningHost;
}

/** Phase B — EMS-Light-, Planner-, Policy-, Intent- und Learning-Objekte. */
export async function ensureEmsLightStateTree(adapter: ioBroker.Adapter): Promise<void> {
	const version = String(adapter.common?.version ?? "0.0.0");
	const host = adapter as unknown as LiveCacheHost;
	await ensureEmsLightStates(host, version);
	const { ensureStatisticsStateTree } = await import("../statistics/index.js");
	await ensureStatisticsStateTree(host);
	await ensurePlannerStateTree(host as unknown as PlannerHost & LiveCacheHost);
	const policyHost = withLearningDataPath(adapter, adapter as unknown as LiveCacheHost & PolicyEngineHost);
	await ensurePolicyStateTree(policyHost);
	await ensureIntentStates(buildIntentHost(adapter));
	learningHost = await ensureLearningStateTree(adapter);
}

/** Phase F — Runtime, Ticks und initiale Auswertung (nach Bootstrap-Barriere). */
export async function startEmsLightPhase1Runtime(adapter: ioBroker.Adapter): Promise<void> {
	setAddonModeReplanHook((info) => {
		const reason = `replan_addon_execution_mode:${info.addonId}:${info.previous ?? "?"}→${info.next}`;
		if (info.next === "off" && info.addonId !== "global") {
			// Zuerst publizierte Plan-Darstellung leeren, dann Cache für frischen Replan verwerfen.
			void invalidatePublishedPlanForAddonOff(
				adapter as unknown as Parameters<typeof invalidatePublishedPlanForAddonOff>[0],
				info.addonId,
			)
				.then(() => requestForcedUnifiedReplan(reason))
				.catch((e) => {
					adapter.log.warn(`invalidate plan on addon off: ${e}`);
					requestForcedUnifiedReplan(reason);
				});
			return;
		}
		requestForcedUnifiedReplan(reason);
	});
	const host = withLearningDataPath(adapter, adapter as unknown as LiveCacheHost);
	energyDailyRollupHost = buildRollupHost(adapter);
	powerRollupHost = energyDailyRollupHost;
	statisticsHost = energyDailyRollupHost as unknown as StatisticsHost;
	await initEnergyDailyRollup(energyDailyRollupHost);
	markMemoryPhase("ems-light: energyDailyRollup init");
	await initPowerRollup(powerRollupHost);
	markMemoryPhase("ems-light: powerRollup init");
	if (learningHost) {
		await startPvBiasLearningRuntime(adapter, learningHost);
	} else {
		learningHost = await ensureLearningStateTree(adapter);
		await startPvBiasLearningRuntime(adapter, learningHost);
	}
	markMemoryPhase("ems-light: pv-bias learning");
	await initWeatherLearning(adapter);
	markMemoryPhase("ems-light: weather learning init");
	const policyHost = withLearningDataPath(adapter, adapter as unknown as LiveCacheHost & PolicyEngineHost);
	let policyInitTimedOut = false;
	const policyInitStartedMs = Date.now();
	const policyInit = initPolicyEngine(policyHost)
		.then(() => {
			const ms = Date.now() - policyInitStartedMs;
			if (policyInitTimedOut) {
				adapter.log.info(`Policy Engine init completed after ${ms}ms (startup continued asynchronously)`);
			} else {
				adapter.log.debug?.(`Policy Engine init completed in ${ms}ms`);
			}
		})
		.catch((e) => {
			adapter.log.error(`Policy Engine init failed: ${e instanceof Error ? e.stack ?? e.message : e}`);
		});
	await waitWithStartupTimeout(policyInit, POLICY_STARTUP_TIMEOUT_MS, () => {
		policyInitTimedOut = true;
		/*
		 * Init läuft bewusst im Hintergrund weiter (Phase-B ensure ist bereits durch).
		 * Kein Fehler — nur Hinweis, damit Adapter-Ready nicht blockiert wird.
		 */
		adapter.log.info(
			`Policy Engine init still running after ${POLICY_STARTUP_TIMEOUT_MS}ms; continuing adapter startup (completion will be logged)`,
		);
	});
	markMemoryPhase("ems-light: policy engine");
	const intentHost = buildIntentHost(adapter);
	try {
		await initIntentEngine(intentHost);
	} catch (e) {
		adapter.log.error(`User Intent Engine init failed: ${e instanceof Error ? e.stack ?? e.message : e}`);
	}
	markMemoryPhase("ems-light: intent engine");
	policyAdapter = adapter;
	try {
		for (const id of EMS_LIGHT_OWN_STATE_SUBSCRIPTIONS) {
			await adapter.subscribeStatesAsync(id);
		}
	} catch (e) {
		adapter.log.warn(`EMS-Light state subscribe: ${e}`);
	}
	await runEmsLightPhase1Tick(host);
	markMemoryPhase("ems-light: erster EMS-Tick");
	if (energyDailyRollupHost) {
		await tickEnergyDailyRollup(energyDailyRollupHost);
	}
	markMemoryPhase("ems-light: erster energyDailyRollup tick");
	if (powerRollupHost) {
		await tickPowerRollup(powerRollupHost);
	}
	markMemoryPhase("ems-light: erster powerRollup tick");
	if (statisticsHost) {
		await tickStatistics(statisticsHost).catch((e) => {
			adapter.log.warn(`statistics tick: ${e}`);
		});
		markMemoryPhase("ems-light: statistik");
	}
	if (energyDailyRollupHost) {
		await tickDayTelemetry(energyDailyRollupHost as unknown as DayTelemetryHost).catch((e) => {
			adapter.log.warn(`day_telemetry tick: ${e}`);
		});
		markMemoryPhase("ems-light: tages-telemetrie");
	}

	startAllocProfile();
	const sec = tickIntervalSec(adapter.config);
	stopEmsLightTick();
	const dailyHostForTick = energyDailyRollupHost;
	const powerHostForTick = powerRollupHost;
	const statisticsHostForTick = statisticsHost;
	tickTimer = setInterval(() => {
		void runEmsLightPhase1Tick(host).catch((e) => {
			adapter.log.error(`EMS-Light tick: ${e}`);
		});
		void tickCarUsage(adapter as never).catch(() => undefined);
		void tickNotify(adapter as unknown as NotifyHost).catch((e) => {
			adapter.log.warn(`Push-Nachrichten: ${e instanceof Error ? e.message : String(e)}`);
		});
		recordMemorySample();
		const nowMs = Date.now();
		if (nowMs - memoryDiagLastMs >= MEMORY_DIAG_INTERVAL_MS) {
			memoryDiagLastMs = nowMs;
			const diag = buildMemoryDiagnostics(process.memoryUsage(), nowMs, process.uptime(), memoryRssPeakMb);
			memoryRssPeakMb = diag.rssPeakMb;
			void host.setStateAsync(APP_MEMORY_STATE, { val: JSON.stringify(diag), ack: true }).catch(() => undefined);
			void snapshotAllocProfile(nowMs)
				.then((snap) => (snap ? host.setStateAsync(APP_ALLOC_PROFILE_STATE, { val: JSON.stringify(snap), ack: true }) : undefined))
				.catch(() => undefined);
		}
		if (dailyHostForTick) {
			void tickEnergyDailyRollup(dailyHostForTick).catch((e) => {
				adapter.log.error(`Energy-Daily-Rollup tick: ${e}`);
			});
		}
		if (powerHostForTick) {
			void tickPowerRollup(powerHostForTick).catch((e) => {
				adapter.log.error(`Power-Rollup tick: ${e}`);
			});
		}
		if (statisticsHostForTick) {
			void tickStatistics(statisticsHostForTick).catch((e) => {
				adapter.log.error(`Statistics tick: ${e}`);
			});
		}
		if (dailyHostForTick) {
			void tickDayTelemetry(dailyHostForTick as unknown as DayTelemetryHost).catch((e) => {
				adapter.log.error(`day_telemetry tick: ${e}`);
			});
		}
	}, sec * 1000);

	adapter.log.debug(`EMS-Light Phase 1 ready (read-only, tick ${sec}s)`);
}

export async function initEmsLightPhase1(adapter: ioBroker.Adapter): Promise<void> {
	await ensureEmsLightStateTree(adapter);
	await startEmsLightPhase1Runtime(adapter);
}

/** Nur Live-Tick-Timer stoppen (Learning-Intervalle laufen weiter). */
function stopEmsLightTick(): void {
	if (tickTimer) {
		clearInterval(tickTimer);
		tickTimer = null;
	}
}

export async function stopEmsLightPhase1(): Promise<void> {
	stopAllocProfile();
	if (policyAdapter) {
		const adapter = policyAdapter;
		policyAdapter = null;
		for (const id of EMS_LIGHT_OWN_STATE_SUBSCRIPTIONS) {
			void Promise.resolve(adapter.unsubscribeStatesAsync(id)).catch((e) =>
				adapter.log.debug?.(`unsubscribe ${id}: ${e}`),
			);
		}
	}
	stopIntentEngine();
	stopPolicyEngine();
	resetGlobalModesRuntime();
	stopPvBiasLearning();
	stopWeatherLearning();
	stopPowerRollup();
	stopEnergyDailyRollup();
	stopPlanner();
	powerRollupHost = null;
	energyDailyRollupHost = null;
	statisticsHost = null;
	learningHost = null;
	stopEmsLightTick();
}
