"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetForecastPlanRevisionForTest = resetForecastPlanRevisionForTest;
exports.forecastPlanRevisionForTest = forecastPlanRevisionForTest;
exports.runForecastPlanTick = runForecastPlanTick;
const state_write_1 = require("../../policy/core/state_write");
const read_1 = require("../contributions/read");
const pv_snow_1 = require("../contributions/pv_snow");
const battery_report_run_1 = require("../report/battery_report_run");
const build_1 = require("./build");
const states_1 = require("./states");
/** Schneeerkennung: Zustand in States (übersteht Neustart und Nacht); Wirkung beim nächsten Plan-Tick. */
async function updateSnowDetection(host, pvDetails) {
    const expected = typeof pvDetails.intradayExpectedSoFarKwh === "number" ? pvDetails.intradayExpectedSoFarKwh : null;
    const actual = typeof pvDetails.intradayActualSoFarKwh === "number" ? pvDetails.intradayActualSoFarKwh : null;
    const factorState = await host.getStateAsync?.("learning.pv_bias.snow_factor");
    const prevFactor = typeof factorState?.val === "number" && factorState.val < 1 ? factorState.val : 1;
    const prev = prevFactor < 1
        ? { suspected: true, factor: prevFactor, reasonDe: "" }
        : pv_snow_1.SNOW_NONE;
    const next = (0, pv_snow_1.evaluateSnow)(prev, expected, actual);
    await (0, state_write_1.setStateIfChanged)(host, "learning.pv_bias.snow_factor", next.factor);
    if (next.reasonDe)
        await (0, state_write_1.setStateIfChanged)(host, "learning.pv_bias.snow_status_de", next.reasonDe);
    if (next.suspected !== prev.suspected) {
        await (0, state_write_1.setStateIfChanged)(host, "ems_mirror.snow_cover_suspected", next.suspected);
    }
}
let lastRevisionPayload = "";
let revision = 0;
function resetForecastPlanRevisionForTest() {
    lastRevisionPayload = "";
    revision = 0;
}
function forecastPlanRevisionForTest() {
    return revision;
}
async function runForecastPlanTick(host, gridForecast, flexibleContributions = []) {
    const now = new Date();
    const collected = await (0, read_1.collectContributions)(host, now, gridForecast);
    const contributions = [...collected.contributions, ...flexibleContributions];
    try {
        const pvDetails = collected.contributions.find((c) => c.contributionId === "pv_forecast.supply")?.details;
        if (pvDetails) {
            await (0, state_write_1.setStateIfChanged)(host, "learning.pv_bias.profile_status_de", typeof pvDetails.pvProfileNoteDe === "string"
                ? pvDetails.pvProfileNoteDe
                : "PV-Profil: nicht aktiv (keine wetterbasierte PV-Form oder kein Standort verfügbar).");
        }
        if (pvDetails && typeof pvDetails.intradayFactor === "number") {
            await (0, state_write_1.setStateIfChanged)(host, "learning.pv_bias.intraday_factor", pvDetails.intradayFactor);
            if (typeof pvDetails.expectedTodayKwh === "number") {
                await (0, state_write_1.setStateIfChanged)(host, "learning.pv_bias.expected_today_kwh", pvDetails.expectedTodayKwh);
            }
            await (0, state_write_1.setStateIfChanged)(host, "learning.pv_bias.intraday_status_de", String(pvDetails.intradayReasonDe ?? ""));
        }
        if (pvDetails)
            await updateSnowDetection(host, pvDetails);
    }
    catch {
        /* Anzeige-States — nie den Plan blockieren */
    }
    await (0, battery_report_run_1.runBatteryReportTick)(host);
    const plan = (0, build_1.buildForecastPlan)({
        now,
        timezone: collected.timezone,
        contributions,
    });
    const payload = (0, build_1.forecastPlanRevisionPayload)(plan);
    if (payload !== lastRevisionPayload) {
        revision += 1;
        lastRevisionPayload = payload;
    }
    plan.revision = revision;
    try {
        await (0, state_write_1.setStateIfChanged)(host, states_1.FORECAST_PLAN_STATE_IDS.status, plan.status);
        await (0, state_write_1.setStateIfChanged)(host, states_1.FORECAST_PLAN_STATE_IDS.generatedAt, plan.generatedAt);
        await (0, state_write_1.setStateIfChanged)(host, states_1.FORECAST_PLAN_STATE_IDS.validUntil, plan.validUntil ?? "");
        await (0, state_write_1.setStateIfChanged)(host, states_1.FORECAST_PLAN_STATE_IDS.reasonDe, plan.reasonDe);
        await (0, state_write_1.setOptionalNumberIfChanged)(host, states_1.FORECAST_PLAN_STATE_IDS.revision, revision);
    }
    catch (e) {
        host.log?.warn?.(`forecast plan state write: ${String(e)}`);
        try {
            await (0, state_write_1.setStateIfChanged)(host, states_1.FORECAST_PLAN_STATE_IDS.status, "error");
            await (0, state_write_1.setStateIfChanged)(host, states_1.FORECAST_PLAN_STATE_IDS.reasonDe, `Forecast Plan Fehler: ${String(e)}`.slice(0, 480));
        }
        catch {
            // ignore secondary failure
        }
    }
    return plan;
}
