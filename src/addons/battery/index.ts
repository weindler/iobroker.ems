import { globalPolicyConfigFromAdapter } from "../../policy/global/config";
import { isAddonGovernanceEnabledFromState } from "../governance";
import {
	plannerStatusFromDailyPlan,
	publishAddonRuntimeSurface,
	type ExecutionStatus,
	type IntentStatus,
} from "../runtime_surface";
import { touchEmsActivity } from "../../ems_activity";
import {
	isAddonExecutionOff,
	isLiveWriteAllowed,
	isExecutionModeStateRelativeId,
	parseAddonMode,
	parseGlobalMode,
} from "../../execution_mode";
import { addonMode, GLOBAL } from "../../tree_paths";
import { batteryConfigFromAdapter, type BatteryConfig } from "./config";
import { isChargingAction } from "./core/intent";
import { validateBatteryIntent } from "./core/validation";
import type { BatteryAction, BatteryDeviceIntent, BatteryOperatingMode } from "./core/types";
import { assembleBatterySnapshot, type BatterySnapshot } from "./diagnostics";
import { BAT, ensureBatteryArchitectureStates } from "./ensure_states";
import { ensureBatteryEmsMirrorStates, EMS_MIRROR_BATTERY, EMS_MIRROR_BATTERY_IDS } from "./ems_mirror";
import { resolveController } from "./grid_balance";
import {
	GRID_BALANCE_EXECUTION_ENABLED,
	classifyGridBalanceEvConflict,
	gridBalanceSocAtFloor,
	type GridBalanceSafetyInput,
	type GridBalanceSafetyResult,
} from "./grid_balance_contract";
import {
	GRID_BALANCE_KEEPALIVE_MAX_MS,
	applyGridBalanceLiveTestPulse,
	consumeGridBalanceLiveTest,
	emptyGridBalanceLiveTest,
	evaluateGridBalanceTick,
	type GridBalanceLiveTestState,
	type GridBalanceTickDecision,
} from "./grid_balance_power";
import { resolveGridBalancePolicyLoadAdjustment } from "./grid_balance_policy";
import { asNum } from "../../ems_light/state_util";
import { isEvccBatteryHoldMode, resolveGridBalanceHoldSignals } from "./hold_freshness";
import { isRestoreInProgress } from "../../restore/barrier";
import { WALLBOX_EVCC_STATES } from "../wallbox/ensure_evcc_states";
import { WALLBOX_RUNTIME_STATES } from "../wallbox/runtime/states";
import { WALLBOX_EV_FOUNDATION_STATES } from "../wallbox/ev_foundation/ensure_states";
import { batteryMappingFromConfig, type BatteryMappingTable } from "./mapping";
import { getBatteryProfile } from "./profiles/registry";
import {
	clearBatteryFault,
	initialSonnenRuntime,
	isBatterySafetyWriteState,
	isBatterySimulatedProgressState,
	stepSonnenFsm,
	type SonnenFsmContext,
	type SonnenRuntime,
} from "./runtime/fsm";
import {
	decideEvccBatteryMode,
	EVCC_OUTPUT_INITIAL,
	planEvccOutputStep,
	writeEvccBatteryMode,
	isEvccLiveOwned,
	releaseEvccBatteryModeIfOwned,
	type EvccOutputState,
} from "./evcc_output";
import { decideManualCharge } from "./manual_charge";
import {
	directChargePowerW,
	evGridChargeNeedsHold,
	planHoldReasonDe,
	chargeWithEvW,
	latchPlanMode,
	topOffChargeThrough,
	plannedChargeW,
	planChargeStopReached,
	type DirectBatteryMode,
	type PlanModeLatch,
} from "./direct_output";
import {
	directIdsFromConfig,
	directLastMode,
	directOutputBusy,
	isDirectLiveOwned,
	releaseDirectIfOwned,
	runDirectOutput,
} from "./direct_run";
import {
	describeRestartDe,
	inPredictedRestartWindow,
	noteReachability,
	parseRestartMemory,
	predictRestart,
	type RestartMemory,
} from "./sonnen_restart";
import { executeBatteryWrite, type BatteryWriteHost, type FinalWriteGate } from "./runtime/execute";
import { emptyOwnership, isForeignManualControl } from "./runtime/ownership";
import { evaluateStopCondition } from "./runtime/safety";
import {
	applyHandover,
	applyZeroRelease,
	consumeFailsafeSetpointTakeover,
	getBatterySetpointSession,
	markReleasePending,
	notePositiveSetpointWrite,
	resetBatterySetpointSession,
	resolveBatterySetpointHandover,
	setBatterySetpointSession,
	setpointOwnerFromAction,
} from "./runtime/setpoint_session";
import {
	deviceIntentFromResolvedBattery,
	parseResolvedBatteryIntentJson,
	resolvedIntentHasManualPriority,
} from "./runtime/intent_read";
import {
	clearGridBalanceWatch,
	isGridBalanceWatchState,
	scheduleGridBalanceTick,
	setupGridBalanceWatch,
} from "./runtime/grid_balance_watch";
import {
	ALLOCATION_ADDON_STATE_IDS,
	DAILY_PLAN_STATE_IDS,
} from "../../operator/daily_plan/states";
import {
	deviceIntentFromDailyPlan,
	isBatteryDailyPlanAuthoritative,
	resetBatteryDailyPlanCache,
	resolveBatteryDailyPlanAllocation,
	type BatteryDailyPlanRuntimeContext,
	type BatteryDecisionSource,
} from "./runtime/daily_plan";
import { setStateIfChanged } from "../../policy/core/state_write";
import { refreshLivePowerStrip } from "../../ems_light/live_cache";
import type { RawBatteryReading } from "./core/telemetry";

export const BATTERY_ADDON_ID = "battery";

function batteryControlIntervalMs(config: BatteryConfig): number {
	const sec = config.gridBalance.updateIntervalSec;
	return Math.min(15_000, Math.max(3000, sec * 1000));
}

function clearGridBalanceKeepalive(): void {
	if (gbKeepaliveTimer) {
		clearTimeout(gbKeepaliveTimer);
		gbKeepaliveTimer = null;
	}
}

function scheduleGridBalanceKeepalive(host: Host): void {
	clearGridBalanceKeepalive();
	gbKeepaliveTimer = setTimeout(() => {
		gbKeepaliveTimer = null;
		if (!gridBalanceOwnsSetpoint) return;
		void runBatteryControlTick(host).catch((e) => host.log.error(`battery grid_balance keepalive: ${e}`));
	}, GRID_BALANCE_KEEPALIVE_MAX_MS);
}

type Host = ioBroker.Adapter & { config: unknown };

let controlTimer: NodeJS.Timeout | null = null;
let runtime: SonnenRuntime = initialSonnenRuntime(Date.now());
let gridBalancePausedByFsm = false;
let ownershipLive = false;
let lastEffectiveMinPriceCt: number | null = null;
let evccOutState: EvccOutputState = EVCC_OUTPUT_INITIAL;
let restartMem: RestartMemory | null = null;
let prevLiveWriteAllowed = false;
let ticking = false;
let lastGridBalanceWriteW: number | null = null;
let lastGridBalanceWriteAtMs: number | null = null;
let lastGridBalanceAction = "";
let lastGridBalanceActionAt = "";
/** Nach Restart einmal schreiben, auch wenn last_action schon derselbe String ist (sonst bleibt ein alter Timestamp stehen). */
let gridBalanceLastActionAtSynced = false;
let gridBalanceOwnsSetpoint = false;
let gridBalanceLiveTest: GridBalanceLiveTestState = emptyGridBalanceLiveTest();
/** Plan-Modus (Halten/Normal) je Viertelstunde eingerastet. */
let directPlanLatch: PlanModeLatch | null = null;
/** Pflege-Volladung läuft (durchladen bis 100 %). */
let directTopOffLatched = false;
let gbKeepaliveTimer: NodeJS.Timeout | null = null;

const DAILY_PLAN_TRIGGER_IDS = new Set<string>([
	DAILY_PLAN_STATE_IDS.revision,
	DAILY_PLAN_STATE_IDS.status,
	ALLOCATION_ADDON_STATE_IDS.battery.planJson,
]);

/** Nur für Tests: internen Laufzeitzustand zurücksetzen. */
export function __resetBatteryRuntimeForTest(now = Date.now()): void {
	runtime = initialSonnenRuntime(now);
	gridBalancePausedByFsm = false;
	ownershipLive = false;
	prevLiveWriteAllowed = false;
	lastGridBalanceWriteW = null;
	lastGridBalanceWriteAtMs = null;
	lastGridBalanceAction = "";
	lastGridBalanceActionAt = "";
	gridBalanceLastActionAtSynced = false;
	gridBalanceOwnsSetpoint = false;
	gridBalanceLiveTest = emptyGridBalanceLiveTest();
	directPlanLatch = null;
	clearGridBalanceKeepalive();
	resetBatteryDailyPlanCache();
	resetBatterySetpointSession();
}

export async function ensureBatteryStateTree(adapter: ioBroker.Adapter): Promise<void> {
	await ensureBatteryEmsMirrorStates(adapter);
	await ensureBatteryArchitectureStates(adapter);
}

export async function startBatteryModuleRuntime(adapter: ioBroker.Adapter): Promise<null> {
	runtime = initialSonnenRuntime(Date.now());
	gridBalancePausedByFsm = false;
	ownershipLive = false;
	prevLiveWriteAllowed = false;
	lastGridBalanceWriteW = null;
	lastGridBalanceWriteAtMs = null;
	lastGridBalanceAction = "";
	lastGridBalanceActionAt = "";
	gridBalanceLastActionAtSynced = false;
	gridBalanceOwnsSetpoint = false;
	gridBalanceLiveTest = emptyGridBalanceLiveTest();
	directPlanLatch = null;
	clearGridBalanceKeepalive();
	resetBatterySetpointSession();

	const host = adapter as Host;
	for (const relId of EMS_MIRROR_BATTERY_IDS) {
		await adapter.subscribeStatesAsync(relId);
	}
	await adapter.subscribeStatesAsync(BAT.control.faultReset);
	await adapter.subscribeStatesAsync(BAT.gridBalance.liveTestArmed);
	await adapter.subscribeStatesAsync("live.price.now_ct_per_kwh");
	await adapter.subscribeStatesAsync("planner.constraints.battery_hold_active");
	await adapter.subscribeStatesAsync(WALLBOX_RUNTIME_STATES.batteryHoldForEvCharge);
	await adapter.subscribeStatesAsync(WALLBOX_EV_FOUNDATION_STATES.evExecutionAuthority);
	await adapter.subscribeStatesAsync(WALLBOX_EVCC_STATES.batteryMode);
	await adapter.subscribeStatesAsync(WALLBOX_RUNTIME_STATES.tibberGridRewardsActive);
	for (const id of DAILY_PLAN_TRIGGER_IDS) {
		await adapter.subscribeStatesAsync(id);
	}

	await detectForeignOwnershipOnStart(host);

	const config = batteryConfigFromAdapter(host.config);
	const table = batteryMappingFromConfig(host.config);
	if (config.gridBalance.enabled) {
		await setupGridBalanceWatch(adapter, table);
	}

	const intervalMs = batteryControlIntervalMs(config);
	controlTimer = setInterval(() => {
		void runBatteryControlTick(host).catch((e) => adapter.log.error(`battery tick: ${e}`));
	}, intervalMs);

	void runBatteryControlTick(host).catch((e) => adapter.log.error(`battery tick (startup): ${e}`));
	return null;
}

export async function initBatteryModule(adapter: ioBroker.Adapter): Promise<null> {
	await ensureBatteryStateTree(adapter);
	return startBatteryModuleRuntime(adapter);
}

export function stopBatteryModule(_timer: NodeJS.Timeout | null): void {
	if (controlTimer) {
		clearInterval(controlTimer);
		controlTimer = null;
	}
	clearGridBalanceKeepalive();
	clearGridBalanceWatch();
	lastGridBalanceWriteW = null;
	lastGridBalanceWriteAtMs = null;
	resetBatteryDailyPlanCache();
}

export function handleBatteryAdapterStateChange(adapter: ioBroker.Adapter, stateId: string): void {
	const ns = `${adapter.namespace}.`;
	const rel = stateId.startsWith(ns) ? stateId.slice(ns.length) : stateId;
	if (
		rel === BAT.control.faultReset ||
		rel === BAT.gridBalance.liveTestArmed ||
		rel === "live.price.now_ct_per_kwh" ||
		rel === "planner.constraints.battery_hold_active" ||
		rel === WALLBOX_RUNTIME_STATES.batteryHoldForEvCharge ||
		rel === WALLBOX_EV_FOUNDATION_STATES.evExecutionAuthority ||
		rel === WALLBOX_EVCC_STATES.batteryMode ||
		rel === WALLBOX_RUNTIME_STATES.tibberGridRewardsActive ||
		isExecutionModeStateRelativeId(rel) ||
		(EMS_MIRROR_BATTERY_IDS as readonly string[]).includes(rel) ||
		DAILY_PLAN_TRIGGER_IDS.has(rel)
	) {
		void runBatteryControlTick(adapter as Host).catch((e) =>
			adapter.log.error(`battery state change tick: ${e}`),
		);
	}
}

/** Reagiert auf Änderungen an gemapptem consumption/PV/SOC/Mode (Netzausgleich on-change). */
export function handleBatteryGridBalanceForeignStateChange(adapter: ioBroker.Adapter, stateId: string): void {
	if (!isGridBalanceWatchState(stateId)) {
		return;
	}
	scheduleGridBalanceTick(adapter as Host, runBatteryControlTick);
}

/** @deprecated use handleBatteryAdapterStateChange */
export function handleBatteryForeignStateChange(adapter: ioBroker.Adapter, stateId: string): void {
	handleBatteryAdapterStateChange(adapter, stateId);
}

// ---------------------------------------------------------------------------

async function readForeign(
	host: Host,
	id: string,
): Promise<{ val: ioBroker.StateValue; ts: number } | null> {
	const t = id.trim();
	if (!t) return null;
	try {
		const st = await host.getForeignStateAsync(t);
		if (!st || st.val === undefined || st.val === null) return null;
		return { val: st.val, ts: typeof st.ts === "number" ? st.ts : Date.now() };
	} catch {
		return null;
	}
}

async function readMappedNumber(host: Host, table: BatteryMappingTable, role: keyof BatteryMappingTable): Promise<{ val: number | null; ts: number | null }> {
	const slot = table[role];
	if (!slot || !slot.enabled || !slot.targetState) return { val: null, ts: null };
	const r = await readForeign(host, slot.targetState);
	if (!r) return { val: null, ts: null };
	const n = Number(r.val);
	return { val: Number.isFinite(n) ? n : null, ts: r.ts };
}

async function readMappedBool(host: Host, table: BatteryMappingTable, role: keyof BatteryMappingTable): Promise<boolean | null> {
	const slot = table[role];
	if (!slot || !slot.enabled || !slot.targetState) return null;
	const r = await readForeign(host, slot.targetState);
	if (!r) return null;
	return r.val === true || r.val === 1 || r.val === "true";
}

async function readRelNumber(host: Host, id: string): Promise<number | null> {
	const st = await host.getStateAsync(id);
	if (st?.val == null) return null;
	const n = Number(st.val);
	return Number.isFinite(n) ? n : null;
}

async function readRelNumberTs(
	host: Host,
	id: string,
	nowMs: number,
): Promise<{ val: number | null; ageMs: number | null }> {
	const st = await host.getStateAsync(id);
	if (st?.val == null) return { val: null, ageMs: null };
	const n = Number(st.val);
	const val = Number.isFinite(n) ? n : null;
	const ts = typeof st.ts === "number" && Number.isFinite(st.ts) ? st.ts : null;
	const ageMs = ts != null ? Math.max(0, nowMs - ts) : null;
	return { val, ageMs };
}

async function readRelString(host: Host, id: string): Promise<string | null> {
	const st = await host.getStateAsync(id);
	if (st?.val == null) return null;
	const s = String(st.val).trim();
	return s.length > 0 ? s : null;
}

async function readRelBool(host: Host, id: string): Promise<boolean> {
	const st = await host.getStateAsync(id);
	return st?.val === true;
}

async function readRelOptionalBool(host: Host, id: string): Promise<boolean | null> {
	const st = await host.getStateAsync(id);
	if (st?.val === true) return true;
	if (st?.val === false) return false;
	return null;
}

/** Startschutz auch für gezielte Tests des EVCC-Handoffs. */
export async function detectForeignOwnershipOnStart(host: Host): Promise<void> {
	const config = batteryConfigFromAdapter(host.config);
	if (config.profile !== "sonnen_em") return;
	const table = batteryMappingFromConfig(host.config);
	const mode = await readMappedNumber(host, table, "operating_mode_read");
	if (
		isForeignManualControl({
			currentMode: mode.val,
			manualModeValue: config.sonnenModeValues.manual,
			ownership: runtime.ownership,
		})
	) {
		const evccBatteryMode = await readRelString(host, WALLBOX_EVCC_STATES.batteryMode);
		if (isEvccBatteryHoldMode(evccBatteryMode)) {
			host.log.info("battery: Sonnen Mode 1 is held by EVCC — no EMS ownership or device write");
			return;
		}
		host.log.warn(
			"battery: device already in manual mode at startup without EMS ownership — live control degraded, awaiting user decision",
		);
		runtime.faultCode = "foreign_manual_control";
		runtime.faultReason = "manual_mode_without_ownership";
		runtime.faultSinceMs = Date.now();
	}
}

function buildReading(
	host: Host,
	table: BatteryMappingTable,
	config: BatteryConfig,
	profileNormalizeMode: (raw: unknown) => BatteryOperatingMode,
	raw: {
		soc: { val: number | null; ts: number | null };
		power: { val: number | null; ts: number | null };
		charging: { val: number | null };
		discharging: { val: number | null };
		capacity: { val: number | null };
		mode: { val: number | null };
		online: boolean | null;
	},
): RawBatteryReading {
	void host;
	void table;
	void config;
	const ts = [raw.soc.ts, raw.power.ts].filter((t): t is number => t !== null);
	return {
		socPct: raw.soc.val,
		powerW: raw.power.val,
		chargingPowerW: raw.charging.val,
		dischargingPowerW: raw.discharging.val,
		capacityNetKwh: raw.capacity.val,
		operatingMode: profileNormalizeMode(raw.mode.val),
		online: raw.online,
		updatedAtMs: ts.length ? Math.max(...ts) : null,
	};
}

export async function runBatteryControlTick(host: Host): Promise<void> {
	try {
		await refreshLivePowerStrip(host);
	} catch (e) {
		host.log.warn(`live power strip: ${e}`);
	}
	if (ticking) return;
	ticking = true;
	try {
		await controlTickInner(host);
	} finally {
		ticking = false;
	}
}

async function controlTickInner(host: Host): Promise<void> {
	touchEmsActivity();
	if (consumeFailsafeSetpointTakeover()) {
		runtime = {
			...runtime,
			state: "completed",
			ownership: emptyOwnership(),
			effectivePowerW: 0,
		};
		ownershipLive = false;
		gridBalanceOwnsSetpoint = false;
		lastGridBalanceWriteW = null;
		lastGridBalanceWriteAtMs = null;
		clearGridBalanceKeepalive();
		gridBalancePausedByFsm = false;
	}
	const nowMs = Date.now();
	const config = batteryConfigFromAdapter(host.config);
	const profile = getBatteryProfile(config.profile);
	const table = batteryMappingFromConfig(host.config);

	const governanceEnabled = await isAddonGovernanceEnabledFromState(
		(id) => host.getStateAsync(id),
		BATTERY_ADDON_ID,
	);
	const liveWriteAllowed = await isLiveWriteAllowed((id) => host.getStateAsync(id), BATTERY_ADDON_ID);
	const executionOff = isAddonExecutionOff((await host.getStateAsync(addonMode(BATTERY_ADDON_ID)))?.val);

	if (
		liveWriteAllowed &&
		!prevLiveWriteAllowed &&
		!ownershipLive &&
		isBatterySimulatedProgressState(runtime.state)
	) {
		host.log.info("battery: live write enabled — restarting charge sequence (prior dryrun progress discarded)");
		runtime = initialSonnenRuntime(nowMs);
		gridBalancePausedByFsm = false;
		resetBatterySetpointSession();
	}
	prevLiveWriteAllowed = liveWriteAllowed;

	// Fault reset button.
	if (await readRelBool(host, BAT.control.faultReset)) {
		runtime = clearBatteryFault(runtime, nowMs);
		await host.setStateAsync(BAT.control.faultReset, { val: false, ack: true });
	}

	// Telemetry.
	const soc = await readMappedNumber(host, table, "soc_pct");
	const power = await readMappedNumber(host, table, "power_w");
	const charging = await readMappedNumber(host, table, "charging_power_w");
	const discharging = await readMappedNumber(host, table, "discharging_power_w");
	const capacityMapped = await readMappedNumber(host, table, "capacity_kwh");
	const modeRead = await readMappedNumber(host, table, "operating_mode_read");
	const online = await readMappedBool(host, table, "online");

	const reading = buildReading(
		host,
		table,
		config,
		(raw) => profile.normalizeOperatingMode(raw, { config, mapping: table, limits: config.limits }),
		{ soc, power, charging, discharging, capacity: capacityMapped, mode: modeRead, online },
	);

	const snapshot = assembleBatterySnapshot({
		config,
		mapping: table,
		profile,
		reading,
		mappedCapacityKwh: capacityMapped.val,
		nowMs,
		globalLive: liveWriteAllowed,
		governanceEnabled,
		requiredValues: ["soc", "power"],
	});
	// Schreibweg direkt: den Handbetrieb setzt EMS selbst — das ist keine fremde Steuerung.
	const foreignManualNow =
		!(config.controlPath === "direct" && directLastMode() === "charge") &&
		isForeignManualControl({
			currentMode: modeRead.val,
			manualModeValue: config.sonnenModeValues.manual,
			ownership: runtime.ownership,
		});

	// Device intent: manual user intent → daily plan → EMS mirror / safe default (Block 5: no winter/legacy planner).
	const resolvedRaw = await host.getStateAsync("user_intent.battery.resolved_json");
	const resolvedIntent = parseResolvedBatteryIntentJson(resolvedRaw?.val);
	const fromManual =
		resolvedIntent && resolvedIntentHasManualPriority(resolvedIntent)
			? deviceIntentFromResolvedBattery(resolvedIntent)
			: null;

	const topOffActive =
		resolvedIntent?.top_off_requested.status === "valid" && resolvedIntent.top_off_requested.value === true;
	const targetSocFromIntent =
		resolvedIntent?.target_soc_pct.status === "valid" ? resolvedIntent.target_soc_pct.value : null;
	const [priceHoldUntil, priceHoldHeartbeat, priceTarget] = await Promise.all([
		readRelString(host, BAT.runtime.priceHoldUntilIso),
		readRelString(host, BAT.runtime.priceHoldHeartbeatIso),
		readRelNumber(host, BAT.runtime.priceTargetSocPct),
	]);
	const holdBeatMs = Date.parse(priceHoldHeartbeat ?? "");
	const freshPricePlan = Number.isFinite(holdBeatMs) && holdBeatMs <= nowMs &&
		nowMs - holdBeatMs < 30 * 60_000;

	const dailyPlanContext = await resolveBatteryDailyPlanAllocation(host, profile, snapshot.limits, {
		now: new Date(nowMs),
		socPct: snapshot.telemetry.socPct,
		topOffActive,
		targetSocFromIntent: targetSocFromIntent ?? (freshPricePlan && priceTarget != null && priceTarget > 0 ? priceTarget : null),
		governanceEnabled,
	});
	const holdEndMs = Date.parse(priceHoldUntil ?? "");
	const priceHoldActive = Number.isFinite(holdEndMs) && nowMs < holdEndMs &&
		freshPricePlan &&
		!topOffActive && snapshot.telemetry.socPct != null &&
		(snapshot.limits.minSocPct == null || snapshot.telemetry.socPct > snapshot.limits.minSocPct) &&
		!snapshot.telemetry.stale && snapshot.capabilities.hold_battery.available;

	let deviceIntent: BatteryDeviceIntent;
	let wantsCharge: boolean;
	let requestId: string;
	let runtimeDecisionSource: BatteryDecisionSource = dailyPlanContext.decisionSource;

	if (fromManual?.intent) {
		deviceIntent = fromManual.intent;
		wantsCharge = fromManual.wantsCharge;
		requestId = deviceIntent.requestId;
		runtimeDecisionSource = "manual_user_intent";
		if (wantsCharge && (deviceIntent.maxChargeW ?? 0) <= 0) {
			const mirrorW = await readRelNumber(host, EMS_MIRROR_BATTERY.chargePowerWRequest);
			if (mirrorW != null && mirrorW > 0) {
				deviceIntent = { ...deviceIntent, maxChargeW: mirrorW };
			}
		}
	} else if (!executionOff && priceHoldActive && !dailyPlanContext.chargingAllowed &&
		!dailyPlanContext.legacyFallbackActive) {
		requestId = `price-bridge-${priceHoldUntil}`;
		wantsCharge = true;
		runtimeDecisionSource = "price_bridge";
		deviceIntent = {
			requestId, action: "hold", targetSocPct: null, maxChargeW: 0, maxDischargeW: 0,
			energySource: "any", validFrom: null, validUntil: priceHoldUntil,
			issuedAt: priceHoldHeartbeat!, reason: "Preisbrücke: Entladung bis zur Hochpreisphase aussetzen",
			source: "price_bridge",
		};
	} else if (!executionOff && dailyPlanContext.useDailyPlan) {
		deviceIntent = deviceIntentFromDailyPlan(dailyPlanContext, nowMs);
		wantsCharge = dailyPlanContext.chargingAllowed && (dailyPlanContext.effectiveChargePowerW ?? 0) > 0;
		requestId = deviceIntent.requestId;
		runtimeDecisionSource = dailyPlanContext.decisionSource;
	} else if (runtime.ownership.active && runtime.requestId?.startsWith("winter-planner")) {
		// Cleanup ownership from pre-Block-5 installs that still hold a winter-planner request.
		requestId = runtime.requestId ?? `winter-planner-${nowMs}`;
		wantsCharge = false;
		runtimeDecisionSource = "restore";
		deviceIntent = {
			requestId,
			action: "self_consumption",
			targetSocPct: null,
			maxChargeW: null,
			maxDischargeW: null,
			energySource: "any",
			validFrom: null,
			validUntil: null,
			issuedAt: new Date(nowMs).toISOString(),
			reason: "Legacy Winter-Ownership beendet — Rückkehr Mode 2",
			source: "winter_planner",
		};
	} else {
		const intentActive = await readRelBool(host, EMS_MIRROR_BATTERY.batteryIntentActive);
		const modeTarget = await readRelNumber(host, EMS_MIRROR_BATTERY.operatingModeTarget);
		const chargeReq = await readRelNumber(host, EMS_MIRROR_BATTERY.chargePowerWRequest);
		wantsCharge = intentActive && modeTarget === 1 && (chargeReq ?? 0) > 0;
		requestId = `bat-${(await readRelNumber(host, EMS_MIRROR_BATTERY.modeRequestId)) ?? 0}`;
		deviceIntent = {
			requestId,
			action: wantsCharge ? "charge" : "self_consumption",
			targetSocPct: null,
			maxChargeW: chargeReq,
			maxDischargeW: null,
			energySource: "any",
			validFrom: null,
			validUntil: null,
			issuedAt: new Date(nowMs).toISOString(),
			reason: `mirror intent_active=${intentActive} mode=${modeTarget}`,
			source: "ems_mirror",
		};
		runtimeDecisionSource = wantsCharge ? "legacy_planner_fallback" : "safe_default";
		dailyPlanContext.legacyFallbackActive = !dailyPlanContext.useDailyPlan;
		dailyPlanContext.legacyFallbackSource = wantsCharge ? "ems_mirror" : "safe_default";
		dailyPlanContext.legacyFallbackReasonDe = dailyPlanContext.allocationReasonDe;
	}

	/*
	 * Befund 005: mode=off — keine neue Lade-Strategie.
	 * Nur wenn EMS-Ownership noch aktiv: einmalige Steuerungsübergabe (Restore).
	 */
	if (executionOff) {
		wantsCharge = false;
		if (runtime.ownership.active || ownershipLive) {
			runtimeDecisionSource = "restore";
			deviceIntent = {
				...deviceIntent,
				action: "self_consumption",
				maxChargeW: null,
				reason: "Add-on Aus — Ownership-Steuerungsübergabe an Self-Consumption",
			};
		} else {
			runtimeDecisionSource = "safe_default";
		}
	}

	if (runtime.faultCode !== null) runtimeDecisionSource = "fault";
	if (runtime.lockout) runtimeDecisionSource = "lockout";

	const telemetryFresh = !snapshot.telemetry.stale && snapshot.quality.socValid && snapshot.quality.powerValid;
	const validation = validateBatteryIntent({
		intent: deviceIntent,
		limits: snapshot.limits,
		capabilities: snapshot.capabilities,
		governanceEnabled,
		telemetrySocValid: snapshot.quality.socValid,
		telemetryFreshForAction: telemetryFresh,
		fault: runtime.faultCode !== null,
		lockout: runtime.lockout,
	});

	// A manual mode set by EVCC (or any other controller) is never claimed by
	// this FSM, even after a fault reset or if the EVCC hold signal disappears.
	const intentValid = validation.accepted && wantsCharge && profile.supportsLive && !foreignManualNow;
	const effectiveChargeW = validation.effectiveChargeW ?? 0;

	const emsMirrorIntentActive = await readRelBool(host, EMS_MIRROR_BATTERY.batteryIntentActive);
	const dailyPlanDriven = deviceIntent.source === "daily_plan";
	const dailyPlanAuthoritative = isBatteryDailyPlanAuthoritative(dailyPlanContext);
	const [
		batteryHoldConstraintSt,
		wallboxBatteryHold,
		priceNowCt,
		evccLoadpointMode,
		evccChargingFlag,
		evccChargePowerW,
		evccConnectedFlag,
		evccBatteryMode,
		evccBatteryBoost,
		evccPlanActive,
		evccSmartCostActive,
		tibberRewardsRuntime,
		evAuthority,
		wallboxEnergySource,
		globalModeRaw,
		addonModeRaw,
	] = await Promise.all([
		host.getStateAsync("planner.constraints.battery_hold_active"),
		readRelBool(host, WALLBOX_RUNTIME_STATES.batteryHoldForEvCharge),
		readRelNumber(host, "live.price.now_ct_per_kwh"),
		readRelString(host, WALLBOX_EVCC_STATES.loadpointMode),
		readRelBool(host, WALLBOX_EVCC_STATES.charging),
		readRelNumber(host, WALLBOX_EVCC_STATES.chargePowerW),
		readRelOptionalBool(host, WALLBOX_EVCC_STATES.connected),
		readRelString(host, WALLBOX_EVCC_STATES.batteryMode),
		readRelBool(host, WALLBOX_EVCC_STATES.batteryBoost),
		readRelBool(host, WALLBOX_EVCC_STATES.planActive),
		readRelBool(host, WALLBOX_EVCC_STATES.smartCostActive),
		readRelBool(host, WALLBOX_RUNTIME_STATES.tibberGridRewardsActive),
		readRelString(host, WALLBOX_EV_FOUNDATION_STATES.evExecutionAuthority),
		readRelString(host, WALLBOX_RUNTIME_STATES.energySource),
		host.getStateAsync(GLOBAL.executionMode),
		host.getStateAsync(addonMode(BATTERY_ADDON_ID)),
	]);
	const globalLive = parseGlobalMode(globalModeRaw?.val) === "live";
	const addonLive = parseAddonMode(addonModeRaw?.val) === "live";
	const evChargeHold =
		evccConnectedFlag === false ? false : wallboxBatteryHold;
	const holdSignals = resolveGridBalanceHoldSignals({
		nowMs,
		constraintHoldState: batteryHoldConstraintSt,
		deviceIntentHold: deviceIntent.action === "hold" && deviceIntent.source !== "price_bridge",
		batteryHoldForEvCharge: evChargeHold,
		evccBatteryMode,
	});
	const evccBatteryModeHold = holdSignals.evccBatteryModeHold;
	if (foreignManualNow && runtime.faultCode === null) {
		runtimeDecisionSource = "safety";
		dailyPlanContext.allocationReasonDe = evccBatteryModeHold
			? "EVCC hält die Sonnen im manuellen Modus; EMS-Steuerung pausiert bis zur externen Freigabe."
			: "Sonnen ist im manuellen Modus ohne EMS-Steuerhoheit; EMS-Steuerung pausiert.";
	}
	const holdPlanned = holdSignals.holdPlanned;
	const holdActive = holdSignals.holdActive;
	if (holdPlanned || holdActive || (evAuthority ?? "").toLowerCase() === "external") {
		wantsCharge = false;
	}
	const evConflict = classifyGridBalanceEvConflict({
		loadpointMode: evccLoadpointMode,
		charging: evccChargingFlag,
		chargePowerW: evccChargePowerW,
		wallboxHold: wallboxBatteryHold,
		batteryBoost: evccBatteryBoost,
		plannedCharging: evccPlanActive === true || evccSmartCostActive === true,
		externalAuthority: (evAuthority ?? "").toLowerCase() === "external",
		tibberRewardsActive: tibberRewardsRuntime,
		wallboxEnergySource,
		wallboxAllocatedGridW: null,
		vehicleConnected: evccConnectedFlag,
	});
	if (deviceIntent.source === "price_bridge" && evConflict.conflict) wantsCharge = false;
	const gridBalanceSuppressed =
		holdActive ||
		holdPlanned ||
		evConflict.conflict ||
		foreignManualNow ||
		runtime.ownership.active ||
		(config.controlPath === "direct" && directOutputBusy());
	const emsBatteryIntentActive = Boolean(
		fromManual
			? wantsCharge
			: deviceIntent.source === "price_bridge"
				? wantsCharge
				: dailyPlanDriven
				? wantsCharge || (runtime.ownership.active && runtime.requestId?.startsWith("daily-plan"))
				: deviceIntent.source === "winter_planner"
					? wantsCharge || runtime.ownership.active
					: emsMirrorIntentActive && wantsCharge,
	);

	// Grid balance controller — Admin-Schalter ist die einzige Feature-Freigabe.
	const adapterFeature = snapshot.capabilities.control_grid_balance.available;
	await setStateIfChanged(host, EMS_MIRROR_BATTERY.gridBalanceEnabled, config.gridBalance.enabled);
	const controller = resolveController({
		emsBatteryIntentActive,
		emsGridBalanceEnabled: config.gridBalance.enabled,
		adapterFeatureEnabled: adapterFeature,
		batteryAddonEnabled: governanceEnabled,
		gridBalancePaused: gridBalancePausedByFsm || runtime.ownership.active,
		gridBalanceSuppressed,
	});

	/*
	 * Leave-Live / LIVE→OFF: Restore nur wenn EMS zuvor real Ownership hatte (`ownershipLive`).
	 * Dryrun-Ownership allein darf nie safetyOverride öffnen (sonst Dryrun→echte Writes).
	 */
	const safetyOverride = ownershipLive && !liveWriteAllowed;
	const effectiveLive = liveWriteAllowed || safetyOverride;
	if (executionOff && safetyOverride) {
		host.log.info("battery: Add-on Aus — einmalige Ownership-Steuerungsübergabe (Restore)");
	}

	const targetSocReached =
		deviceIntent.targetSocPct != null &&
		snapshot.telemetry.socPct != null &&
		snapshot.telemetry.socPct >= deviceIntent.targetSocPct;

	// Hardware-Sicherheitsdecke unabhängig vom Intent-Ziel: nie über den konfigurierten
	// HW-Max-SOC hinaus laden, auch wenn der Intent kein (oder ein höheres) Ziel setzt.
	const safetyBlocked =
		runtime.ownership.active && runtime.action !== "hold" &&
		snapshot.limits.maxSocPct != null &&
		snapshot.telemetry.socPct != null &&
		snapshot.telemetry.socPct >= snapshot.limits.maxSocPct;

	const stopReasonRaw = evaluateStopCondition({
		targetSocReached,
		intentExpired:
			deviceIntent.validUntil != null && Date.parse(deviceIntent.validUntil) <= nowMs,
		intentRevoked: runtime.ownership.active && (!wantsCharge ||
			(runtime.action != null && runtime.action !== deviceIntent.action)),
		addonDisabled: !governanceEnabled,
		globalLeftLive: ownershipLive && !liveWriteAllowed,
		safetyBlocked,
		telemetryStale: runtime.ownership.active && snapshot.telemetry.stale,
		communicationLost: runtime.ownership.active && online === false,
		fault: runtime.faultCode !== null,
		unloading: false,
		higherPriorityIntent: false,
	});
	const manualStartedMs = Date.parse(runtime.ownership.startedAt ?? "");
	const manualDurationExceeded = runtime.action === "hold" && runtime.ownership.active &&
		Number.isFinite(manualStartedMs) && nowMs - manualStartedMs >= config.sequence.maxManualModeMs;
	const setpointHandover = resolveBatterySetpointHandover({
		hold: runtime.action === "hold" ||
			(runtime.action === "grid_charge" && runtime.requestId?.startsWith("daily-plan"))
			? false : holdPlanned || holdActive,
		external: (evAuthority ?? "").toLowerCase() === "external",
		restoreOrFault: isRestoreInProgress(),
		higherPriority: false,
	});
	const sessionNow = getBatterySetpointSession();
	const fsmOwnsSetpoint =
		sessionNow.wrotePositive &&
		(sessionNow.owner === "grid_charge" || sessionNow.owner === "planned_charge");
	let stopReason = stopReasonRaw ?? (manualDurationExceeded ? "manual_mode_timeout" : null);
	let stopDisposition: "release_zero" | "drop_ownership" | undefined;
	const inChargeSequence =
		runtime.state !== "idle" &&
		runtime.state !== "completed" &&
		runtime.state !== "rejected" &&
		runtime.state !== "lockout" &&
		runtime.state !== "fault";
	if (
		setpointHandover !== "none" &&
		(runtime.ownership.active || fsmOwnsSetpoint || inChargeSequence)
	) {
		stopDisposition = "drop_ownership";
		if (!stopReason) stopReason = `authority_${setpointHandover}`;
	} else if (stopReason) {
		stopDisposition = "release_zero";
	}
	const forceZeroSetpointWrite =
		stopDisposition === "release_zero" && fsmOwnsSetpoint && sessionNow.setpointW > 0;
	if (forceZeroSetpointWrite) {
		setBatterySetpointSession(markReleasePending(getBatterySetpointSession(), stopReason ?? "regular_end"));
	}

	const ctx: SonnenFsmContext = {
		nowMs,
		intentValid,
		chargingActionRequested: wantsCharge,
		action: deviceIntent.action,
		requestId,
		effectiveChargeW,
		targetSocPct: deviceIntent.targetSocPct,
		stopReason,
		actualMode: modeRead.val,
		actualChargingW: snapshot.telemetry.chargingPowerW,
		actualDischargingW: snapshot.telemetry.dischargingPowerW,
		socPct: snapshot.telemetry.socPct,
		modeValues: config.sonnenModeValues,
		sequence: config.sequence,
		tolerance: config.feedbackTolerance,
		gridBalanceActive: controller === "grid_balance",
		simulateFeedback: !effectiveLive || config.controlPath !== "sonnen",
		stopDisposition,
		forceZeroSetpointWrite: stopDisposition === "release_zero" ? forceZeroSetpointWrite : undefined,
	};

	const fsmStateBefore = runtime.state;
	const step = profile.supportsLive ? stepSonnenFsm(runtime, ctx) : { runtime, writes: [], gridBalance: null, log: null, transitioned: false };
	runtime = step.runtime;

	if (step.gridBalance === "pause") gridBalancePausedByFsm = true;
	if (step.gridBalance === "restore") gridBalancePausedByFsm = false;
	// Kein Ladeablauf aktiv und keine EMS-Ownership: eine „Pause“ kann nichts mehr halten.
	// Ohne diese Sicherung blieb der Netzausgleich nach einem beendeten Ladevorgang dauerhaft auf
	// controller_not_grid_balance stehen, falls das „restore“ des Ablaufs nie kam.
	if (
		gridBalancePausedByFsm &&
		!runtime.ownership.active &&
		(runtime.state === "idle" || runtime.state === "completed" || runtime.state === "rejected")
	) {
		gridBalancePausedByFsm = false;
	}
	// Der alte Ablauf läuft im direkten Steuerweg / Trockenlauf nur simuliert mit: Info nur ins Debug-Log.
	if (step.log) {
		const level = ctx.simulateFeedback && step.log.level === "info" ? "debug" : step.log.level;
		host.log[level](step.log.msg);
	}

	// Apply FSM writes through the single central write function.
	// Sicherheits-/Restore-Writes (stop_charge…restore_grid_balance) müssen auch bei
	// aktivem Fault/Lockout durchkommen — sonst bleibt die Batterie im unsicheren
	// Zustand hängen, weil genau diese Writes den Fault erst kontrolliert beenden.
	const safetyWrite = isBatterySafetyWriteState(runtime.state) && runtime.ownership.active;
	const foreignOwnershipConflict = isForeignManualControl({
		currentMode: modeRead.val,
		manualModeValue: config.sonnenModeValues.manual,
		ownership: runtime.ownership,
	});
	const gate: FinalWriteGate = {
		globalLive: effectiveLive,
		governanceEnabled,
		profileId: config.profile,
		profileLiveControlAvailable: snapshot.capabilities.live_control.available,
		profileReady: snapshot.readiness.liveReady,
		intentValid: intentValid || safetyOverride || safetyWrite,
		telemetryReady: snapshot.readiness.telemetryReady,
		fault: runtime.faultCode !== null && !safetyWrite,
		lockout: runtime.lockout && !safetyWrite,
		targetMappingConfigured: true,
		ownershipValid: !foreignOwnershipConflict,
	};

	let lastWrite: { state: string; value: number; success: boolean; expected: number | null } | null = null;
	for (const w of step.writes) {
		const stateId = w.kind === "operating_mode" ? table.set_operating_mode.targetState :
			w.kind === "discharge_power" ? table.set_discharge_power.targetState : table.set_charge_power.targetState;
		const result = await executeBatteryWrite(host as unknown as BatteryWriteHost, {
			kind: w.kind,
			stateId,
			value: w.value,
			requestId,
			reason: `fsm:${runtime.state}`,
			expectedFeedback: w.expectedFeedback,
			// Schreibweg evcc: Sonnen-Writes der Ladesequenz nur simulieren; EMS schreibt den evcc-Batteriemodus.
			dryrun: !effectiveLive || config.controlPath !== "sonnen",
			numericTolerance: w.kind === "operating_mode" ? 0 : config.feedbackTolerance.absoluteW,
			gate: { ...gate, targetMappingConfigured: stateId.length > 0 },
		});
		lastWrite = { state: stateId, value: w.value, success: result.executed, expected: result.expectedFeedback };
		if (result.executed && w.kind === "operating_mode" && w.value === config.sonnenModeValues.manual) {
			ownershipLive = true;
		}
		if (w.kind === "charge_power") {
			const accepted = result.executed || result.written || result.simulated;
			const owner =
				setpointOwnerFromAction(runtime.action) === "none"
					? "planned_charge"
					: setpointOwnerFromAction(runtime.action);
			if (accepted && w.value > 0) {
				setBatterySetpointSession(
					notePositiveSetpointWrite(
						getBatterySetpointSession(),
						owner,
						w.value,
						Boolean(result.executed || result.written),
					),
				);
			}
			if (accepted && w.value === 0) {
				setBatterySetpointSession(
					applyZeroRelease(
						getBatterySetpointSession(),
						new Date(nowMs).toISOString(),
						stopReason ?? "regular_end",
					),
				);
			}
		}
	}
	// Schreibweg evcc: Batteriemodus (hold/charge/normal) über evcc setzen, nie parallel zur Sonnen-Sequenz.
	await setStateIfChanged(host, BAT.evccOut.path, config.controlPath);
	// Täglicher Neustart der Sonnen: unabhängig vom Schreibweg beobachten und lernen.
	const tzR = String((host.config as Record<string, unknown> | undefined)?.intent_timezone || "Europe/Berlin");
	let restartWindow = false;
	try {
		if (!restartMem) restartMem = parseRestartMemory((await host.getStateAsync(BAT.evccOut.sonnenRestartJson))?.val);
		const ids = directIdsFromConfig(config, table);
		const conn = (await host.getForeignStateAsync(ids.connection))?.val;
		const syncRaw = (await host.getForeignStateAsync(ids.lastSync))?.val;
		const sync = typeof syncRaw === "number" ? syncRaw : null;
		const reachable = conn !== false && (sync == null || nowMs - sync <= 60_000);
		const r = noteReachability(restartMem, reachable, nowMs, tzR);
		restartMem = r.mem;
		const pred = predictRestart(restartMem.history);
		restartWindow = inPredictedRestartWindow(pred, nowMs, tzR);
		if (r.ended) host.log.info(`battery: Sonnen-Neustart erkannt (${r.ended.durSec} s ab ${r.ended.at})`);
		await setStateIfChanged(host, BAT.evccOut.sonnenRestartJson, JSON.stringify({ ...restartMem, prediction: pred }));
		await setStateIfChanged(host, BAT.evccOut.sonnenRestartDe, describeRestartDe(pred, restartMem.history.at(-1) ?? null));
	} catch (e) {
		host.log.debug(`battery: Sonnen-Neustart-Beobachtung fehlgeschlagen: ${String(e)}`);
	}
	if (config.controlPath === "direct") {
		const manual = decideManualCharge({
			enabled: await readRelBool(host, BAT.manual.gridCharge),
			targetSocPct: await readRelNumber(host, BAT.manual.targetSocPct),
			socPct: snapshot.telemetry.socPct,
		});
		if (manual.reset) await host.setStateAsync(BAT.manual.gridCharge, { val: false, ack: true });
		await setStateIfChanged(host, BAT.manual.statusDe, manual.statusDe);
		const soc = snapshot.telemetry.socPct;
		const evHold = evGridChargeNeedsHold({
			evConflict: evConflict.conflict,
			evCharging: evccChargingFlag === true,
			evChargePowerW: evccChargePowerW,
		});
		let mode: DirectBatteryMode = "normal";
		let reasonDe: string;
		let evChargeShareLimited = false;
		const planWantsCharge =
			decideEvccBatteryMode({ intent: deviceIntent, externalAuthority: false, socPct: soc, currentlyCharging: directLastMode() === "charge" }).mode === "charge";
		const topOff = topOffChargeThrough({
			untilIso: (await readRelString(host, BAT.runtime.priceTopOffUntilIso)) ?? null,
			planFresh: freshPricePlan,
			nowMs,
			socPct: soc,
			planWantsCharge,
			latched: directTopOffLatched,
		});
		directTopOffLatched = topOff.latched;
		if (manual.charge) {
			mode = "charge";
			reasonDe = `Manuelles Netzladen (VIS): ${manual.statusDe}`;
			directPlanLatch = null;
		} else if (topOff.charge && !evHold) {
			directPlanLatch = null;
			mode = "charge";
			reasonDe = topOff.reasonDe;
		} else if (
			(evHold || planHoldReasonDe({ constraintHoldFresh: holdSignals.constraintHoldFresh, evChargeHold, holdPlanned: holdSignals.holdPlanned }) !== null) &&
			(planWantsCharge || topOff.charge)
		) {
			// Auto lädt/wartet UND der Plan will die Batterie aus dem Netz laden: beides gleichzeitig.
			// Hold sperrt nur das Entladen — Laden bleibt erlaubt (Leistung begrenzt durch Hausanschluss).
			directPlanLatch = null;
			mode = "charge";
			evChargeShareLimited = evHold;
			reasonDe = evHold
				? "Auto lädt, Batterie wird laut Plan trotzdem aus dem Netz geladen."
				: topOff.charge ? topOff.reasonDe : "Netzladen laut Plan (Halten sperrt nur das Entladen).";
		} else if (evHold) {
			directPlanLatch = null;
			mode = "hold";
			reasonDe = "Auto lädt aus dem Netz — Hausbatterie wird gehalten.";
		} else if (
			planHoldReasonDe({
				constraintHoldFresh: holdSignals.constraintHoldFresh,
				evChargeHold,
				holdPlanned: holdSignals.holdPlanned,
			}) !== null
		) {
			directPlanLatch = null;
			mode = "hold";
			reasonDe =
				planHoldReasonDe({
					constraintHoldFresh: holdSignals.constraintHoldFresh,
					evChargeHold,
					holdPlanned: holdSignals.holdPlanned,
				}) ?? "";
		} else {
			const d = decideEvccBatteryMode({
				intent: deviceIntent,
				externalAuthority: false,
				socPct: soc,
				currentlyCharging: directLastMode() === "charge",
			});
			const planMode: DirectBatteryMode = d.mode === "charge" ? "charge" : d.mode === "hold" ? "hold" : "normal";
			const planReason = d.reasonDe.replace(/ — evcc-Modus „[^“]*“\.?/, ".").replace("evcc und Batterie laufen", "Batterie läuft");
			const latched = latchPlanMode(directPlanLatch, nowMs, { mode: planMode, reasonDe: planReason });
			directPlanLatch = latched.latch;
			mode = latched.mode;
			reasonDe = latched.reasonDe;
		}
		if (mode === "charge" && !manual.charge && !topOff.charge) {
			const stopSoc = await readRelNumber(host, BAT.runtime.priceChargeStopSocPct);
			if (planChargeStopReached({ stopSocPct: stopSoc, socPct: soc, planFresh: freshPricePlan })) {
				mode = "hold";
				directPlanLatch = null;
				reasonDe = `Planziel dieser Viertelstunde erreicht (${Math.round(stopSoc!)} %) — Netzladen beendet, Batterie wird gehalten.`;
			}
		}
		const ceiling = snapshot.limits.maxSocPct ?? 100;
		if (mode === "charge" && soc != null && soc >= ceiling) {
			mode = "normal";
			reasonDe = `Obergrenze ${Math.round(ceiling)} % erreicht — kein Netzladen.`;
		}
		let chargeW =
			mode === "charge"
				? plannedChargeW({
						curveW: directChargePowerW({
							maxChargeW: snapshot.limits.maxChargeW ?? 0,
							socPct: soc,
							gentle: config.gentleGridCharge,
						}),
						plannedW: deviceIntent?.maxChargeW ?? null,
						fromPlan: !manual.charge && !topOff.charge,
					})
				: 0;
		if (mode === "charge" && evChargeShareLimited) {
			const gp = globalPolicyConfigFromAdapter(host.config);
			const limits = [gp.houseFuseLimitW, gp.maxGridImportW].filter((v): v is number => typeof v === "number" && v > 0);
			chargeW = chargeWithEvW({
				chargeW,
				evPowerW: evccChargePowerW,
				gridLimitW: limits.length ? Math.min(...limits) : null,
			});
			if (chargeW <= 0) {
				mode = "hold";
				reasonDe = "Auto lädt, für die Batterie bleibt am Hausanschluss nichts übrig — Hausbatterie wird gehalten.";
			}
		}
		if (mode === "charge" && chargeW <= 0) {
			mode = "normal";
			reasonDe = "Keine maximale Ladeleistung eingestellt — kein Netzladen.";
		}
		const directLive = liveWriteAllowed && !executionOff && governanceEnabled;
		if (!directLive && isDirectLiveOwned()) {
			await releaseDirectIfOwned(host as unknown as BatteryWriteHost, config, table, "live_left");
		}
		const res = await runDirectOutput(host as unknown as BatteryWriteHost, {
			config,
			table,
			desired: { mode, chargeW, reasonDe },
			socPct: soc,
			modeValue: modeRead.val,
			live: directLive,
			nowMs,
			restartWindow,
		});
		if (res.written) {
			await setStateIfChanged(host, BAT.evccOut.lastWrittenMode, `${res.written.kind}=${res.written.value}`);
			await setStateIfChanged(host, BAT.evccOut.lastWriteAt, new Date(nowMs).toISOString());
		}
		await setStateIfChanged(host, BAT.evccOut.wouldWrite, res.simulated);
		await setStateIfChanged(host, BAT.evccOut.desiredMode, mode === "charge" ? `charge ${chargeW} W` : mode);
		await setStateIfChanged(host, BAT.evccOut.reasonDe, `${reasonDe} ${res.step.noteDe}`.trim());
	}
	if (config.controlPath === "evcc") {
		const recentOwnHold =
			evccOutState.lastWrittenMode === "hold" && nowMs - evccOutState.lastWriteMs < 90_000;
		const externalAuthority =
			(evAuthority ?? "").toLowerCase() === "external" ||
			tibberRewardsRuntime === true ||
			evConflict.conflict ||
			(evccBatteryModeHold && !recentOwnHold);
		const manual = decideManualCharge({
			enabled: await readRelBool(host, BAT.manual.gridCharge),
			targetSocPct: await readRelNumber(host, BAT.manual.targetSocPct),
			socPct: snapshot.telemetry.socPct,
		});
		if (manual.reset) await host.setStateAsync(BAT.manual.gridCharge, { val: false, ack: true });
		await setStateIfChanged(host, BAT.manual.statusDe, manual.statusDe);
		const decision =
			runtime.faultCode !== null || runtime.lockout
				? { mode: null, reasonDe: "Störung/Sperre — EMS schreibt nichts an das evcc-System" }
				: manual.charge
					? { mode: "charge" as const, reasonDe: `Manuelles Netzladen (VIS): ${manual.statusDe}` }
					: decideEvccBatteryMode({
						intent: deviceIntent,
						externalAuthority,
						socPct: snapshot.telemetry.socPct,
						currentlyCharging: evccOutState.lastWrittenMode === "charge",
					});
		const evccLive = liveWriteAllowed && !executionOff && governanceEnabled;
		// Live verlassen (Dryrun/Aus/Governance) mit aktivem evcc-Modus: real freigeben, nicht nur simulieren.
		if (!evccLive && isEvccLiveOwned()) {
			const released = await releaseEvccBatteryModeIfOwned(
				host as unknown as BatteryWriteHost,
				config.evccModeSetStateId,
				"live_left",
			);
			if (released) {
				host.log.info("battery: evcc-Batteriemodus bei Live-Ende freigegeben (unknown)");
				evccOutState = EVCC_OUTPUT_INITIAL;
			}
		}
		const evccStep = planEvccOutputStep(decision.mode, evccOutState, nowMs);
		let evccReason = decision.reasonDe;
		if (evccStep.write !== null) {
			const wr = await writeEvccBatteryMode(host as unknown as BatteryWriteHost, {
				stateId: config.evccModeSetStateId,
				mode: evccStep.write,
				live: evccLive,
				reason: decision.reasonDe,
			});
			if (wr.rejectCode) {
				evccReason = `${decision.reasonDe} (Write abgelehnt: ${wr.rejectCode})`;
			} else if (wr.written || wr.simulated) {
				evccOutState = evccStep.next;
				await setStateIfChanged(host, BAT.evccOut.lastWrittenMode, evccStep.write);
				await setStateIfChanged(host, BAT.evccOut.lastWriteAt, new Date(nowMs).toISOString());
			}
			await setStateIfChanged(host, BAT.evccOut.wouldWrite, !evccLive);
		} else {
			await setStateIfChanged(host, BAT.evccOut.wouldWrite, false);
		}
		await setStateIfChanged(host, BAT.evccOut.desiredMode, decision.mode ?? "normal");
		await setStateIfChanged(host, BAT.evccOut.reasonDe, evccReason);
	}
	if (
		fsmStateBefore === "set_charge_power" &&
		runtime.state === "active" &&
		runtime.effectivePowerW > 0 &&
		!step.writes.some((w) => w.kind === "charge_power" && w.value > 0)
	) {
		const owner =
			setpointOwnerFromAction(runtime.action) === "none"
				? "planned_charge"
				: setpointOwnerFromAction(runtime.action);
		setBatterySetpointSession(
			notePositiveSetpointWrite(getBatterySetpointSession(), owner, runtime.effectivePowerW, effectiveLive),
		);
	}
	if (stopDisposition === "drop_ownership" && getBatterySetpointSession().owner !== "none") {
		setBatterySetpointSession(applyHandover(getBatterySetpointSession(), `handover_${setpointHandover}`));
	}
	if (!runtime.ownership.active) {
		ownershipLive = false;
	}

	// Grid balance: safety + EV-Abzug + Deadband; Writes bei Dauerbetrieb oder Rest-One-Shot.
	const consumption = (await readMappedNumber(host, table, "consumption_w")).val ?? 0;
	const pv = (await readMappedNumber(host, table, "pv_ac_power_w")).val ?? 0;

	const gridBalancePolicyAdjustment = resolveGridBalancePolicyLoadAdjustment({
		rawConsumptionW: consumption,
		excludedConsumers: [],
	});

	const evPower = await readRelNumberTs(host, WALLBOX_EVCC_STATES.chargePowerW, nowMs);
	const armedSt = await host.getStateAsync(BAT.gridBalance.liveTestArmed);
	gridBalanceLiveTest = applyGridBalanceLiveTestPulse(
		gridBalanceLiveTest,
		armedSt?.val,
		armedSt?.ack,
		nowMs,
	);
	if (armedSt?.ack === false) {
		await host.setStateAsync(BAT.gridBalance.liveTestArmed, {
			val: gridBalanceLiveTest.armed,
			ack: true,
		});
	}

	const offset =
		snapshot.telemetry.socPct != null && snapshot.telemetry.socPct > config.gridBalance.socThresholdPct
			? config.gridBalance.offsetHighSocW
			: config.gridBalance.offsetLowSocW;

	// Wirksame (dynamische) Preisschwelle aus dem Tagesplaner; ohne Wert gilt der Admin-Mindestpreis.
	const plannerMinPriceCt = asNum((await host.getStateAsync("planner.battery_discharge.min_price_ct"))?.val);
	const effectiveMinPriceCt =
		plannerMinPriceCt != null && plannerMinPriceCt > 0 ? plannerMinPriceCt : config.gridBalance.minPriceCtPerKwh;
	lastEffectiveMinPriceCt = effectiveMinPriceCt;
	const safetyInput: GridBalanceSafetyInput = {
		adminEnabled: config.gridBalance.enabled,
		emsMirrorEnabled: config.gridBalance.enabled,
		globalLive,
		addonLive,
		addonEnabled: !executionOff,
		governanceEnabled,
		faultActive: runtime.faultCode !== null,
		lockoutActive: runtime.lockout,
		restoreInProgress: isRestoreInProgress(),
		sourceStale: snapshot.telemetry.stale,
		sourceOffline: online === false,
		holdPlanned,
		holdActive,
		evccBatteryModeHold,
		plannedBatteryAction: emsBatteryIntentActive,
		ownershipActive: runtime.ownership.active,
		dailyPlanAuthoritative,
		mode1Active: runtime.ownership.active,
		priceNowCt,
		priceMinCt: effectiveMinPriceCt,
		economicsUsable: (await host.getStateAsync("planner.battery_discharge.economics_usable"))?.val === true,
		evConflictKind: evConflict.kind,
		externalEvAuthority: (evAuthority ?? "").toLowerCase() === "external",
		// Nicht unter den Backup-Puffer aus dem Admin (bzw. Hardware-Mindest-SOC) entladen.
		socAtFloor: gridBalanceSocAtFloor(snapshot.telemetry.socPct, config.backupBufferNormalPct, snapshot.limits.minSocPct),
	};
	const gbSession = getBatterySetpointSession();
	const leavingLiveWithOwnership =
		gridBalanceOwnsSetpoint &&
		gbSession.owner === "grid_balance" &&
		gbSession.wroteLive &&
		!liveWriteAllowed;
	const mode2Confirmed = snapshot.telemetry.operatingMode === "self_consumption";

	/*
	 * Phase 1b: Der Unified Planner (operator/daily_plan/tick.ts) entscheidet, ob Entladung
	 * wirtschaftlich zulässig ist und welches Budget gilt. grid_balance übernimmt das nur als
	 * zusätzliche Obergrenze — Hardware-/Ownership-/Kommunikationsschutz (weiter unten:
	 * hardwareMaxDischargeW, Safety-Gates) bleiben unverändert lokal und begrenzen weiter.
	 * Kein Planner-Wert (State noch nicht geschrieben) → sicher geschlossen (0 W), nicht offen.
	 */
	const plannerDischargeAllowedSt = await host.getStateAsync("planner.battery_discharge.allowed");
	const plannerMaxDischargeWSt = await host.getStateAsync("planner.battery_discharge.max_discharge_w");
	const plannerDischargeAllowed = plannerDischargeAllowedSt?.val === true;
	const plannerMaxDischargeW = Math.max(0, asNum(plannerMaxDischargeWSt?.val) ?? 0);
	const plannerAdmittedMaxW = plannerDischargeAllowed ? plannerMaxDischargeW : 0;
	const gbConfiguredMaxW = Math.min(config.gridBalance.maxTargetW, plannerAdmittedMaxW);

	const gbDecision = evaluateGridBalanceTick({
		nowMs,
		safety: safetyInput,
		consumptionW: gridBalancePolicyAdjustment.policyAdjustedConsumptionW,
		pvAcPowerW: pv,
		charging: evccChargingFlag,
		chargePowerW: evPower.val ?? evccChargePowerW,
		chargePowerAgeMs: evPower.ageMs,
		vehicleConnected: evccConnectedFlag,
		deadbandW: config.gridBalance.deadbandW,
		offsetW: offset,
		configuredMaxW: gbConfiguredMaxW,
		configuredMaxWZeroFromPlanner: plannerAdmittedMaxW <= 0,
		hardwareMaxChargeW: snapshot.limits.maxChargeW,
		hardwareMaxDischargeW: snapshot.limits.maxDischargeW,
		minChangeW: config.gridBalance.minChangeW,
		lastWrittenW: lastGridBalanceWriteW,
		lastWriteAtMs: lastGridBalanceWriteAtMs,
		ownsSetpoint: gridBalanceOwnsSetpoint,
		liveTest: gridBalanceLiveTest,
		controllerIsGridBalance: controller === "grid_balance" && !gridBalancePausedByFsm && !executionOff,
		mode2Confirmed,
		keepaliveMaxMs: GRID_BALANCE_KEEPALIVE_MAX_MS,
		leavingLiveWithOwnership,
	});
	gridBalanceLiveTest = gbDecision.liveTestNext;

	const gbState = table.set_discharge_power.targetState;
	let gbWouldWrite = false;
	let gbEffective = gbDecision.effectivePowerW;
	// Batterie nicht im Normalbetrieb (evcc lädt/hält, Sonnen im Manuellmodus ohne EMS-Besitz):
	// Netzausgleich schreibt dann gar nichts auf discharge, auch keine Freigabe mit 0.
	const evccModeLower = (evccBatteryMode ?? "").toLowerCase();
	const gbBlockedByBattery =
		foreignOwnershipConflict ||
		["charge", "holdcharge", "hold", "holddischarge"].includes(evccModeLower);
	if ((gbDecision.shouldWrite || gbDecision.shouldRelease) && gbState.length > 0 && !gbBlockedByBattery) {
		if (gbDecision.shouldRelease && getBatterySetpointSession().owner === "grid_balance") {
			setBatterySetpointSession(
				markReleasePending(getBatterySetpointSession(), "grid_balance_idle"),
			);
		}
		const gbReleaseLive = gbDecision.shouldRelease && getBatterySetpointSession().wroteLive;
		const gbWriteLive = liveWriteAllowed || gbReleaseLive;
		const wr = await executeBatteryWrite(host as unknown as BatteryWriteHost, {
			kind: "discharge_power",
			stateId: gbState,
			value: gbDecision.writePowerW,
			requestId: "grid_balance",
			reason: gbDecision.shouldRelease
				? "grid_balance_release"
				: gbDecision.lastAction === "keepalive"
					? "grid_balance_keepalive"
					: "grid_balance",
			expectedFeedback: gbDecision.writePowerW,
			dryrun: !gbWriteLive,
			force: gbDecision.forceWrite === true,
			gate: {
				...gate,
				globalLive: gbWriteLive,
				intentValid: true,
				fault: false,
				lockout: false,
				targetMappingConfigured: true,
			},
		});
		lastWrite = {
			state: gbState,
			value: gbDecision.writePowerW,
			success: Boolean(wr.executed || wr.written || wr.simulated),
			expected: gbDecision.writePowerW,
		};
		if (wr.executed || wr.written || wr.simulated) {
			gbWouldWrite = gbDecision.shouldWrite;
			gbEffective = gbDecision.shouldRelease ? 0 : gbDecision.writePowerW;
			if (gbDecision.shouldWrite) {
				lastGridBalanceWriteW = gbDecision.writePowerW;
				lastGridBalanceWriteAtMs = nowMs;
				gridBalanceOwnsSetpoint = true;
				setBatterySetpointSession(
					notePositiveSetpointWrite(
						getBatterySetpointSession(),
						"grid_balance",
						gbDecision.writePowerW,
						Boolean(wr.executed || wr.written),
					),
				);
				if (gbDecision.lastAction !== "keepalive" && !GRID_BALANCE_EXECUTION_ENABLED) {
					gridBalanceLiveTest = consumeGridBalanceLiveTest(gridBalanceLiveTest, nowMs);
				}
				scheduleGridBalanceKeepalive(host);
			}
			if (gbDecision.shouldRelease) {
				lastGridBalanceWriteW = null;
				lastGridBalanceWriteAtMs = null;
				gridBalanceOwnsSetpoint = false;
				clearGridBalanceKeepalive();
				setBatterySetpointSession(
					applyZeroRelease(
						getBatterySetpointSession(),
						new Date(nowMs).toISOString(),
						"grid_balance_idle",
					),
				);
			}
		} else if (gbDecision.shouldWrite) {
			gridBalanceOwnsSetpoint = false;
			clearGridBalanceKeepalive();
		} else if (gbDecision.shouldRelease) {
			gridBalanceOwnsSetpoint = true;
		}
	} else if (gbDecision.shouldWrite || gbDecision.shouldRelease) {
		lastGridBalanceWriteW = null;
		lastGridBalanceWriteAtMs = null;
		gridBalanceOwnsSetpoint = false;
		clearGridBalanceKeepalive();
	} else {
		gridBalanceOwnsSetpoint = gbDecision.ownsSetpointNext;
		if (!gbDecision.ownsSetpointNext) {
			clearGridBalanceKeepalive();
			lastGridBalanceWriteW = null;
			lastGridBalanceWriteAtMs = null;
			if (getBatterySetpointSession().owner === "grid_balance") {
				const gbHandover = resolveBatterySetpointHandover({
					hold: gbDecision.holdDetected,
					external: gbDecision.authority === "external_ev",
					restoreOrFault:
						gbDecision.authority === "safety" &&
						(safetyInput.restoreInProgress || safetyInput.faultActive || safetyInput.lockoutActive),
					higherPriority: gbDecision.authority === "planned_battery",
				});
				const reason = gbHandover === "none" ? "grid_balance_drop" : `handover_${gbHandover}`;
				setBatterySetpointSession(applyHandover(getBatterySetpointSession(), reason));
			}
		}
	}

	const isoNow = new Date(nowMs).toISOString();
	lastGridBalanceAction = gbDecision.lastAction;
	lastGridBalanceActionAt = isoNow;
	const gbSafety: GridBalanceSafetyResult = {
		...gbDecision.safety,
		ready: gbDecision.ready,
		active: gbDecision.active,
		blockReason: gbDecision.blockReason,
		explain: gbDecision.explain,
	};

	await persist(host, snapshot, {
		nowMs,
		globalLive: liveWriteAllowed,
		governanceEnabled,
		controller,
		lastWrite,
		gb: {
			wouldWrite: gbWouldWrite,
			target: gbDecision.requestedPowerW,
			state: gbState,
			effective: gbEffective,
			importW: gbDecision.rawGridDeltaW,
			safety: gbSafety,
			decision: gbDecision,
			policyExcludedLoadW: gridBalancePolicyAdjustment.excludedLoadW,
			policyExcludedReasonDe: gridBalancePolicyAdjustment.reasonDe,
		},
		clamps: validation.clamps,
		requestedPowerW: deviceIntent.maxChargeW ?? 0,
		effectiveChargeW,
		action: deviceIntent.action,
		actualMode: modeRead.val,
		actualChargingW: snapshot.telemetry.chargingPowerW,
		dailyPlan: dailyPlanContext,
		decisionSource: runtimeDecisionSource,
		priceNowCt,
		priceMinCt: lastEffectiveMinPriceCt ?? config.gridBalance.minPriceCtPerKwh,
	});
}

interface PersistExtra {
	nowMs: number;
	globalLive: boolean;
	governanceEnabled: boolean;
	controller: string;
	lastWrite: { state: string; value: number; success: boolean; expected: number | null } | null;
	gb: {
		wouldWrite: boolean;
		target: number;
		state: string;
		effective: number;
		importW: number;
		safety: GridBalanceSafetyResult;
		decision: GridBalanceTickDecision;
		policyExcludedLoadW: number;
		policyExcludedReasonDe: string;
	};
	clamps: Array<{ field: string; from: number; to: number; reason: string }>;
	requestedPowerW: number;
	effectiveChargeW: number;
	action: BatteryAction;
	actualMode: number | null;
	actualChargingW: number | null;
	dailyPlan: BatteryDailyPlanRuntimeContext;
	decisionSource: BatteryDecisionSource;
	priceNowCt: number | null;
	priceMinCt: number;
}

async function persist(host: Host, s: BatterySnapshot, x: PersistExtra): Promise<void> {
	const iso = new Date(x.nowMs).toISOString();
	const set = (id: string, val: ioBroker.StateValue): Promise<unknown> =>
		host.setStateAsync(id, { val, ack: true });

	await set(BAT.identity.manufacturer, s.identity.manufacturer);
	await set(BAT.identity.model, s.identity.model);
	await set(BAT.identity.controllerProfile, s.identity.controllerProfile);
	await set(BAT.identity.capacityNetKwh, s.identity.capacityNetKwh);
	await set(BAT.identity.capacitySource, s.identity.capacitySource);

	await set(BAT.telemetry.socPct, s.telemetry.socPct);
	await set(BAT.telemetry.powerW, s.telemetry.powerW);
	await set(BAT.telemetry.chargingPowerW, s.telemetry.chargingPowerW);
	await set(BAT.telemetry.dischargingPowerW, s.telemetry.dischargingPowerW);
	await set(BAT.telemetry.capacityEffectiveKwh, s.capacity.effectiveKwh);
	await set(BAT.telemetry.operatingMode, s.telemetry.operatingMode);
	await set(BAT.telemetry.online, s.telemetry.online);
	await set(BAT.telemetry.valid, s.telemetry.valid);
	await set(BAT.telemetry.stale, s.telemetry.stale);
	if (s.telemetry.updatedAt) await set(BAT.telemetry.lastUpdate, s.telemetry.updatedAt);

	await set(BAT.status.telemetryReady, s.readiness.telemetryReady);
	await set(BAT.status.effectiveExecutionMode, s.effectiveExecutionMode);
	await set(BAT.status.state, runtime.state);
	await set(BAT.status.reason, s.readiness.reason);
	await set(BAT.status.fault, runtime.faultCode !== null);
	await set(BAT.status.lockout, runtime.lockout);

	/* Hardwaregrenzen aus der Konfiguration sichtbar machen (VIS: „Tiefster Wert, den das Gerät zulässt“). */
	const lim = s.limits;
	if (lim.minSocPct !== null) await set(BAT.limits.hardwareMinSocPct, lim.minSocPct);
	if (lim.maxSocPct !== null) await set(BAT.limits.hardwareMaxSocPct, lim.maxSocPct);
	if (lim.maxChargeW !== null) await set(BAT.limits.hardwareMaxChargeW, lim.maxChargeW);
	if (lim.maxDischargeW !== null) await set(BAT.limits.hardwareMaxDischargeW, lim.maxDischargeW);

	await set(BAT.runtime.action, runtime.action ?? "");
	await set(BAT.runtime.state, runtime.state);
	await set(BAT.runtime.ownershipActive, runtime.ownership.active);
	const sp = getBatterySetpointSession();
	await set(BAT.runtime.batterySetpointOwner, sp.owner);
	await set(BAT.runtime.batterySetpointKind, sp.kind);
	await set(BAT.runtime.batterySetpointW, sp.setpointW);

	const dp = x.dailyPlan;
	await setStateIfChanged(host, BAT.runtime.decisionSource, x.decisionSource);
	await setStateIfChanged(host, BAT.runtime.reasonDe, dp.allocationReasonDe || "");
	await setStateIfChanged(host, BAT.runtime.dailyPlanStatus, dp.dailyPlanStatus);
	await setStateIfChanged(host, BAT.runtime.dailyPlanValid, dp.useDailyPlan);
	await setStateIfChanged(host, BAT.runtime.dailyPlanRevision, dp.dailyPlanRevision ?? 0);
	await setStateIfChanged(host, BAT.runtime.allocatedChargePowerW, dp.allocatedChargePowerW ?? null);
	await setStateIfChanged(host, BAT.runtime.energySource, dp.energySource);

	const fault = runtime.faultCode !== null;
	const lockout = runtime.lockout === true;
	let intentStatus: IntentStatus = "idle";
	if (fault || lockout || x.decisionSource === "safety") {
		intentStatus = "blocked";
	} else if (isChargingAction(x.action) || (x.requestedPowerW ?? 0) > 0) {
		intentStatus = "active";
	} else if (x.decisionSource === "addon_disabled" || x.decisionSource === "governance_disabled") {
		intentStatus = "none";
	}
	let executionStatus: ExecutionStatus = x.globalLive ? "live" : "dryrun";
	if (fault) {
		executionStatus = "fault";
	} else if (lockout) {
		executionStatus = "lockout";
	}
	await publishAddonRuntimeSurface(host, "battery", {
		decisionDetail: x.decisionSource,
		decisionReason: dp.allocationReasonDe || s.readiness.reason || "",
		nowIso: iso,
		plannerStatus: plannerStatusFromDailyPlan({
			governanceEnabled: x.governanceEnabled,
			useDailyPlan: dp.useDailyPlan,
			dailyPlanValid: dp.useDailyPlan,
			dailyPlanStatus: dp.dailyPlanStatus,
		}),
		intentStatus,
		executionStatus,
		profileReady: s.readiness.dryrunReady || s.readiness.liveReady || s.readiness.controlReady,
		telemetryReady: s.readiness.telemetryReady,
		fault,
		lockout,
	});

	await set(BAT.diagnostics.faultCode, runtime.faultCode ?? "");
	await set(BAT.diagnostics.faultReason, runtime.faultReason ?? "");

	const d = x.gb.decision;
	await setStateIfChanged(host, BAT.gridBalance.enabled, d.enabled);
	await setStateIfChanged(host, BAT.gridBalance.active, d.active);
	await setStateIfChanged(host, BAT.gridBalance.ready, d.ready);
	await setStateIfChanged(host, BAT.gridBalance.blockReason, d.blockReason);
	await setStateIfChanged(
		host,
		BAT.gridBalance.currentPriceCtKwh,
		x.priceNowCt != null && Number.isFinite(x.priceNowCt) ? Math.round(x.priceNowCt * 10) / 10 : x.priceNowCt,
	);
	await setStateIfChanged(host, BAT.gridBalance.priceMinCtKwh, x.priceMinCt);
	await setStateIfChanged(host, BAT.gridBalance.priceAllowed, d.priceAllowed);
	await setStateIfChanged(host, BAT.gridBalance.gridPowerW, d.rawGridDeltaW);
	await setStateIfChanged(host, BAT.gridBalance.requestedPowerW, d.requestedPowerW);
	await setStateIfChanged(host, BAT.gridBalance.requestedDischargeW, d.requestedPowerW);
	await setStateIfChanged(host, BAT.gridBalance.policyExcludedLoadW, x.gb.policyExcludedLoadW);
	await setStateIfChanged(host, BAT.gridBalance.policyExcludedReasonDe, x.gb.policyExcludedReasonDe);
	await setStateIfChanged(host, BAT.gridBalance.effectivePowerW, d.effectivePowerW);
	await setStateIfChanged(host, BAT.gridBalance.holdDetected, d.holdDetected);
	await setStateIfChanged(host, BAT.gridBalance.evConflict, d.evConflict);
	const actionChanged = await setStateIfChanged(host, BAT.gridBalance.lastAction, lastGridBalanceAction);
	if (actionChanged || !gridBalanceLastActionAtSynced) {
		await host.setStateAsync(BAT.gridBalance.lastActionAt, { val: lastGridBalanceActionAt, ack: true });
		gridBalanceLastActionAtSynced = true;
	} else {
		const at = await host.getStateAsync(BAT.gridBalance.lastActionAt);
		const atVal = at?.val != null ? String(at.val).trim() : "";
		if (!atVal) {
			await host.setStateAsync(BAT.gridBalance.lastActionAt, { val: lastGridBalanceActionAt, ack: true });
		}
	}
	await setStateIfChanged(host, BAT.gridBalance.explain, d.explain);
	await setStateIfChanged(host, BAT.gridBalance.liveTestArmed, gridBalanceLiveTest.armed);
	await setStateIfChanged(
		host,
		BAT.gridBalance.liveTestArmedAt,
		gridBalanceLiveTest.armedAtMs != null ? new Date(gridBalanceLiveTest.armedAtMs).toISOString() : "",
	);
	await setStateIfChanged(host, BAT.gridBalance.liveTestResult, gridBalanceLiveTest.result);
}

/** Adapter-Unload: best-effort Safe Restore nur bei aktiver Live-Ownership. */
export async function batteryUnloadRestore(host: Host): Promise<void> {
	try {
		const cfg = batteryConfigFromAdapter(host.config);
		if (cfg.controlPath === "direct") {
			await releaseDirectIfOwned(
				host as unknown as BatteryWriteHost,
				cfg,
				batteryMappingFromConfig(host.config),
				"unload",
			);
		}
		if (cfg.controlPath === "evcc") {
			await releaseEvccBatteryModeIfOwned(
				host as unknown as BatteryWriteHost,
				cfg.evccModeSetStateId,
				"unload",
			);
		}
	} catch (e) {
		host.log.warn(`battery evcc release on unload failed: ${String(e)}`);
	}
	const session = getBatterySetpointSession();
	const fsmLive = runtime.ownership.active && ownershipLive;
	const setpointLive = session.wroteLive && session.owner !== "none";
	if (!fsmLive && !setpointLive) {
		return;
	}
	const config = batteryConfigFromAdapter(host.config);
	const table = batteryMappingFromConfig(host.config);
	// Unload-Restore ist selbst der Safety-Write-Pfad (Gegenstück zu safetyWrite im Tick) —
	// Fault/Lockout darf ihn nicht blockieren, sonst bleibt die Batterie beim Adapter-Stop
	// im unsicheren Zustand hängen. Ownership ist durch die Precondition oben bereits belegt.
	const gate: FinalWriteGate = {
		globalLive: true,
		governanceEnabled: true,
		profileId: config.profile,
		profileLiveControlAvailable: true,
		profileReady: true,
		intentValid: true,
		telemetryReady: true,
		fault: false,
		lockout: false,
		targetMappingConfigured: true,
		ownershipValid: runtime.ownership.active || setpointLive,
	};
	try {
		const gbDischarge =
			session.kind === "discharge" || session.owner === "grid_balance";
		if (setpointLive && gbDischarge) {
			await executeBatteryWrite(host as unknown as BatteryWriteHost, {
				kind: "discharge_power",
				stateId: table.set_discharge_power.targetState,
				value: 0,
				requestId: "unload",
				reason: "unload_stop_discharge",
				dryrun: false,
				force: true,
				gate,
			});
			setBatterySetpointSession(applyZeroRelease(session, new Date().toISOString(), "unload_stop"));
		} else if (setpointLive || (fsmLive && runtime.action !== "hold")) {
			await executeBatteryWrite(host as unknown as BatteryWriteHost, {
				kind: "charge_power",
				stateId: table.set_charge_power.targetState,
				value: 0,
				requestId: "unload",
				reason: "unload_stop",
				dryrun: false,
				gate,
			});
			setBatterySetpointSession(applyZeroRelease(session, new Date().toISOString(), "unload_stop"));
		}
		if (fsmLive) {
			await executeBatteryWrite(host as unknown as BatteryWriteHost, {
				kind: "operating_mode",
				stateId: table.set_operating_mode.targetState,
				value: config.sonnenModeValues.selfConsumption,
				requestId: "unload",
				reason: "unload_restore",
				dryrun: false,
				gate,
			});
		}
	} catch (e) {
		host.log.warn(`battery unload restore best-effort failed: ${String(e)}`);
	}
}
