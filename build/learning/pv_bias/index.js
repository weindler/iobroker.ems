"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GRID_BALANCE_ECONOMICS_INTERVAL_MIN_AGE_MS = exports.BATTERY_RUNTIME_INTERVAL_MIN_AGE_MS = exports.STARTUP_SKIP_MAX_AGE_MS = void 0;
exports.ensureLearningStateTree = ensureLearningStateTree;
exports.startPvBiasLearningRuntime = startPvBiasLearningRuntime;
exports.isFreshLastRun = isFreshLastRun;
exports.initPvBiasLearning = initPvBiasLearning;
exports.stopPvBiasLearning = stopPvBiasLearning;
exports.__resetLearningRuntimeForTest = __resetLearningRuntimeForTest;
exports.__hasPvBiasLearningTimerForTest = __hasPvBiasLearningTimerForTest;
exports.__isLearningTickInFlightForTest = __isLearningTickInFlightForTest;
const log_once_1 = require("../../ems_light/log_once");
const ensure_states_1 = require("./ensure_states");
const memory_diag_1 = require("../../app/memory_diag");
const run_1 = require("./run");
const config_1 = require("./config");
const price_learning_1 = require("../price_learning");
const price_forecast_1 = require("../price_forecast");
const ensure_states_2 = require("../energyforecast/ensure_states");
const run_2 = require("../energyforecast/run");
const run_3 = require("../akkudoktor/run");
const price_outlook_1 = require("../price_outlook");
const house_load_1 = require("../house_load");
const thermal_runtime_1 = require("../thermal_runtime");
const thermal_boiler_1 = require("../thermal_boiler");
const battery_runtime_1 = require("../battery_runtime");
const grid_balance_economics_1 = require("../grid_balance_economics");
const energy_daily_rollup_1 = require("../energy_daily_rollup");
const power_rollup_1 = require("../power_rollup");
const pv_horizon_1 = require("../pv_horizon");
const day_telemetry_1 = require("../day_telemetry");
const daily_evaluator_1 = require("../daily_evaluator");
const climate_shared_power_1 = require("../climate_shared_power");
const ensure_states_3 = require("../climate_shared_power/ensure_states");
const climate_thermal_1 = require("../climate_thermal");
const ensure_states_4 = require("../climate_thermal/ensure_states");
const shadow_engine_1 = require("../shadow_engine");
const economics_1 = require("../../economics");
const config_2 = require("../../intent/config");
const data_dir_1 = require("../data_dir");
const history_bridge_1 = require("../history_bridge");
const persistence_mirror_1 = require("../persistence_mirror");
const season_control_1 = require("../../season_control");
let pvBiasTimer = null;
let learningTickInFlight = false;
let priceOutlookRunInFlight = null;
/** Phase B — Learning-States ohne Timer oder Persist-Restore. */
async function ensureLearningStateTree(adapter) {
    const host = (0, history_bridge_1.withHistoryBridge)(adapter, (0, data_dir_1.withLearningDataPath)(adapter, adapter));
    await (0, ensure_states_1.ensurePvBiasStates)(host);
    await (0, pv_horizon_1.ensurePvHorizonLearningStates)(host);
    await (0, price_learning_1.ensurePriceLearningStates)(host);
    await (0, price_forecast_1.ensurePriceForecastLearningStates)(host);
    await (0, ensure_states_2.ensureEnergyforecastStates)(host);
    await (0, price_outlook_1.ensurePriceOutlookStates)(host);
    await (0, house_load_1.ensureHouseLoadLearningStates)(host);
    await (0, thermal_runtime_1.ensureThermalRuntimeLearningStates)(host);
    await (0, thermal_boiler_1.ensureThermalBoilerLearningStates)(host);
    await (0, battery_runtime_1.ensureBatteryRuntimeLearningStates)(host);
    await (0, grid_balance_economics_1.ensureGridBalanceEconomicsStates)(host);
    await (0, day_telemetry_1.ensureDayTelemetryStates)(host);
    await (0, daily_evaluator_1.ensureDailyEvaluatorStates)(host);
    await (0, ensure_states_3.ensureClimateSharedPowerRootStates)(host);
    await (0, ensure_states_4.ensureClimateThermalRootStates)(host);
    await (0, shadow_engine_1.ensureShadowEngineStates)(host);
    await (0, economics_1.ensureEconomicsStates)(host);
    await (0, persistence_mirror_1.ensureLearningPersistenceStates)(host);
    return host;
}
/** Phase D/F — Learning-Timer (Persist-Restore erfolgt in Phase D). */
async function startPvBiasLearningRuntime(adapter, host) {
    const cfg = (0, config_1.pvBiasConfigFromAdapter)(adapter.config);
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
    adapter.log.debug?.(`EMS-Light PV-Bias + PV-Horizon + Price + House-Load + Thermal + Battery-Runtime ready (read-only, interval ${cfg.intervalSec}s)`);
}
/**
 * Der externe Preis-/PV-Ausblick darf beim Start nicht hinter dem langen History-Backfill warten.
 * Ein gemeinsam genutztes Promise verhindert dabei parallele SMARD-/Bright-Sky-Abrufe.
 */
function runPriceOutlookImmediately(host) {
    if (priceOutlookRunInFlight)
        return priceOutlookRunInFlight;
    const run = (0, price_outlook_1.runPriceOutlook)(host).catch(async (error) => {
        const message = error instanceof Error ? error.message : String(error);
        await host.setStateAsync("learning.price_outlook.status", { val: "error", ack: true });
        await host.setStateAsync("learning.price_outlook.status_de", {
            val: `Preisprognose konnte nicht aufgebaut werden: ${message}`,
            ack: true,
        });
        await host.setStateAsync("learning.price_outlook.error", { val: message, ack: true });
        throw error;
    }).finally(() => {
        if (priceOutlookRunInFlight === run)
            priceOutlookRunInFlight = null;
    });
    priceOutlookRunInFlight = run;
    return run;
}
/** Beim Neustart schwere Lernmodule überspringen, wenn ihr Ergebnis noch frisch ist (spart Arbeitsspeicher). */
exports.STARTUP_SKIP_MAX_AGE_MS = 3 * 3_600_000;
function isFreshLastRun(value, nowMs, maxAgeMs = exports.STARTUP_SKIP_MAX_AGE_MS) {
    if (typeof value !== "string" || value === "")
        return false;
    const ts = Date.parse(value);
    if (!Number.isFinite(ts))
        return false;
    const age = nowMs - ts;
    return age >= 0 && age < maxAgeMs;
}
/**
 * Batterie-Laufzeit lädt je Lauf 91 Tage Rohdaten (rund 660 MB Heap-Spitze, gemessen am 16.11.). Das Ergebnis
 * (Nachtbedarf, Reserve) ändert sich nur langsam; deshalb im Intervall nur alle 6 h (5,5 h Schwelle gegen Zeitdrift).
 */
exports.BATTERY_RUNTIME_INTERVAL_MIN_AGE_MS = 5.5 * 3_600_000;
async function startupResultIsFresh(host, stateId, trigger) {
    if (trigger !== "startup")
        return false;
    try {
        return isFreshLastRun((await host.getStateAsync(stateId))?.val, Date.now());
    }
    catch {
        return false;
    }
}
async function intervalResultIsFresh(host, stateId, trigger, minAgeMs) {
    if (trigger === "startup")
        return startupResultIsFresh(host, stateId, trigger);
    try {
        return isFreshLastRun((await host.getStateAsync(stateId))?.val, Date.now(), minAgeMs);
    }
    catch {
        return false;
    }
}
async function batteryRuntimeResultIsFresh(host, trigger) {
    return intervalResultIsFresh(host, "learning.battery_runtime.last_run", trigger, exports.BATTERY_RUNTIME_INTERVAL_MIN_AGE_MS);
}
/** Netzausgleich-Wirtschaft liest bis zu 45 Tagesdateien; Ergebnis ändert sich langsam → nicht stündlich. */
exports.GRID_BALANCE_ECONOMICS_INTERVAL_MIN_AGE_MS = 5.5 * 3_600_000;
async function runLearningTick(host, trigger = "interval") {
    if (learningTickInFlight)
        return;
    learningTickInFlight = true;
    const mark = (name) => {
        if (trigger === "startup")
            (0, memory_diag_1.markMemoryPhase)(`lernlauf: ${name}`);
        (0, memory_diag_1.tickProfileMark)(name);
    };
    (0, memory_diag_1.tickProfileStart)(trigger);
    try {
        const seasonalPause = (0, season_control_1.isWinterOperationActive)();
        const heaterPaused = seasonalPause || (await host.getStateAsync("addons.immersion_heater.mode"))?.val === "off";
        const climatePaused = seasonalPause || (await host.getStateAsync("addons.air_conditioning.mode"))?.val === "off";
        /*
         * Boiler zuerst: Live-Diagnose darf nicht hinter PV-Bias/House-Load/90-Tage-Puffer-History
         * in der gemeinsamen History-Queue stecken bleiben.
         */
        if (!heaterPaused) {
            try {
                await (0, thermal_boiler_1.runThermalBoilerLearning)(host, { trigger: trigger === "startup" ? "startup" : "learning_tick" });
            }
            catch (e) {
                host.log.error(`Boiler-Learning tick: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        mark("boiler");
        await (0, energy_daily_rollup_1.ensureEnergyDailyRollupForLearning)(host);
        mark("tages-rollup");
        await (0, run_1.runPvBiasLearning)(host);
        mark("pv-bias");
        await (0, price_learning_1.runPriceLearning)(host);
        mark("preis-lernen");
        try {
            await (0, run_2.runEnergyforecast)(host);
        }
        catch (e) {
            (0, log_once_1.warnOnce)(host.log, "energyforecast.fetch", `Energyforecast: ${e instanceof Error ? e.message : String(e)}`);
        }
        try {
            await (0, run_3.runAkkudoktor)(host, (0, run_2.getTibberActualPrices)());
            // Quelle jetzt wählen, damit „Planung nutzt …“ nicht eine Runde hinterherhinkt.
            if ((0, run_3.priceForecastSourceFromConfig)(host.config) !== "energyforecast") {
                (0, run_2.resolvePriceForecastSource)(Date.now());
                await host.setStateAsync("learning.energyforecast.akkudoktor_status_de", { val: (0, run_3.akkudoktorStatusDe)(), ack: true });
            }
        }
        catch (e) {
            (0, log_once_1.warnOnce)(host.log, "akkudoktor.fetch", `Akkudoktor-Preisprognose: ${e instanceof Error ? e.message : String(e)}`);
        }
        // Rollup-Backfill vor House-Load/Battery — sonst fällt der erste Lauf auf history.0 zurück.
        mark("energyforecast");
        await (0, power_rollup_1.ensurePowerRollupForLearning)(host);
        mark("leistungs-rollup");
        // House/Thermal/Battery vor Price Forecast — Forecast-Matching lädt viele History-Tage.
        await (0, house_load_1.runHouseLoadLearning)(host);
        mark("hauslast");
        if (!heaterPaused)
            await (0, thermal_runtime_1.runThermalRuntimeLearning)(host);
        mark("thermik");
        if (!(await batteryRuntimeResultIsFresh(host, trigger))) {
            await (0, battery_runtime_1.runBatteryRuntimeLearning)(host);
        }
        mark("batterie-laufzeit");
        try {
            const timezone = (0, config_2.intentAdminConfigFromAdapter)(host.config).timezone || "Europe/Berlin";
            if (!(await intervalResultIsFresh(host, "learning.grid_balance_economics.last_run", trigger, exports.GRID_BALANCE_ECONOMICS_INTERVAL_MIN_AGE_MS))) {
                await (0, grid_balance_economics_1.runGridBalanceEconomicsLearning)(host, { timezone });
            }
        }
        catch (e) {
            host.log.error(`grid_balance_economics: ${e instanceof Error ? e.message : String(e)}`);
        }
        mark("netzausgleich-wirtschaft");
        await (0, price_forecast_1.runPriceForecastLearning)(host);
        mark("preis-prognose");
        try {
            await runPriceOutlookImmediately(host);
        }
        catch (e) {
            host.log.error(`price_outlook: ${e instanceof Error ? e.message : String(e)}`);
        }
        mark("preis-ausblick");
        await (0, pv_horizon_1.runPvHorizon)(host);
        mark("pv-horizont");
        await (0, persistence_mirror_1.mirrorLearningPersistenceToStates)(host);
        /*
         * BLOCK A — Daily Evaluator (rein additiv/diagnostisch). Liest nur day_telemetry,
         * schreibt ausschließlich in sein eigenes findings/scores/learning_state_v1 —
         * nie in die aktiven Learning-Module oberhalb und nie ins reale Planner-/
         * Control-Verhalten. Läuft bewusst im selben (langsamen) Lern-Intervall statt
         * im schnellen EMS-Tick, da day_telemetry-Tage ohnehin nur einmal täglich
         * abschließen.
         */
        try {
            const timezone = (0, config_2.intentAdminConfigFromAdapter)(host.config).timezone || "Europe/Berlin";
            await (0, daily_evaluator_1.runDailyEvaluatorBatch)(host, { timezone });
        }
        catch (e) {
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
                await (0, climate_shared_power_1.runClimateSharedPowerLearning)(host);
            }
            catch (e) {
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
                await (0, climate_thermal_1.runClimateThermalLearning)(host);
            }
            catch (e) {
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
            const timezone = (0, config_2.intentAdminConfigFromAdapter)(host.config).timezone || "Europe/Berlin";
            await (0, shadow_engine_1.runShadowEngineBatch)(host, { timezone });
        }
        catch (e) {
            host.log.error(`shadow_engine batch: ${e instanceof Error ? e.message : String(e)}`);
        }
        mark("schatten-engine");
        /*
         * PHASE 7 — Wirtschaftlichkeit. Bucht abgeschlossene Tage einmalig (Tarifvorteil aus
         * Statistik, EMS-Vorteil/KI-Mehrwert aus der Shadow-Engine oben), aktualisiert die
         * Zeitraum-Aggregation. Kein Fremd-Write, reines Reporting.
         */
        try {
            await (0, economics_1.tickEconomics)(host);
        }
        catch (e) {
            host.log.error(`economics tick: ${e instanceof Error ? e.message : String(e)}`);
        }
        mark("wirtschaft");
    }
    finally {
        (0, memory_diag_1.tickProfileEnd)();
        learningTickInFlight = false;
    }
}
async function initPvBiasLearning(adapter) {
    const host = await ensureLearningStateTree(adapter);
    await startPvBiasLearningRuntime(adapter, host);
}
function stopPvBiasLearning() {
    if (pvBiasTimer) {
        clearInterval(pvBiasTimer);
        pvBiasTimer = null;
    }
}
/** Nur für Tests. */
function __resetLearningRuntimeForTest() {
    stopPvBiasLearning();
    learningTickInFlight = false;
    priceOutlookRunInFlight = null;
}
function __hasPvBiasLearningTimerForTest() {
    return pvBiasTimer != null;
}
function __isLearningTickInFlightForTest() {
    return learningTickInFlight;
}
