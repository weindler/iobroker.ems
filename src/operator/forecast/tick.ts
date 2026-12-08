import { setOptionalNumberIfChanged, setStateIfChanged } from "../../policy/core/state_write";
import { collectContributions, type ContributionsReadHost } from "../contributions/read";
import type { PlanContribution } from "../types";
import type { GridSupplyForecast } from "../types";
import { evaluateSnow, SNOW_NONE, type SnowState } from "../contributions/pv_snow";
import { runBatteryReportTick } from "../report/battery_report_run";
import { buildForecastPlan, forecastPlanRevisionPayload } from "./build";
import { FORECAST_PLAN_STATE_IDS } from "./states";
import type { ForecastPlan } from "./types";

/** Schneeerkennung: Zustand in States (übersteht Neustart und Nacht); Wirkung beim nächsten Plan-Tick. */
async function updateSnowDetection(host: ContributionsReadHost, pvDetails: Record<string, unknown>): Promise<void> {
	const expected = typeof pvDetails.intradayExpectedSoFarKwh === "number" ? pvDetails.intradayExpectedSoFarKwh : null;
	const actual = typeof pvDetails.intradayActualSoFarKwh === "number" ? pvDetails.intradayActualSoFarKwh : null;
	const factorState = await host.getStateAsync?.("learning.pv_bias.snow_factor");
	const prevFactor = typeof factorState?.val === "number" && factorState.val < 1 ? factorState.val : 1;
	const prev: SnowState = prevFactor < 1
		? { suspected: true, factor: prevFactor, reasonDe: "" }
		: SNOW_NONE;
	const next = evaluateSnow(prev, expected, actual);
	await setStateIfChanged(host, "learning.pv_bias.snow_factor", next.factor);
	if (next.reasonDe) await setStateIfChanged(host, "learning.pv_bias.snow_status_de", next.reasonDe);
	if (next.suspected !== prev.suspected) {
		await setStateIfChanged(host, "ems_mirror.snow_cover_suspected", next.suspected);
	}
}

let lastRevisionPayload = "";
let revision = 0;

export function resetForecastPlanRevisionForTest(): void {
	lastRevisionPayload = "";
	revision = 0;
}

export function forecastPlanRevisionForTest(): number {
	return revision;
}

export async function runForecastPlanTick(
	host: ContributionsReadHost,
	gridForecast?: GridSupplyForecast,
	flexibleContributions: PlanContribution[] = [],
): Promise<ForecastPlan> {
	const now = new Date();
	const collected = await collectContributions(host, now, gridForecast);
	const contributions = [...collected.contributions, ...flexibleContributions];
	try {
		const pvDetails = collected.contributions.find((c) => c.contributionId === "pv_forecast.supply")?.details;
		if (pvDetails) {
			await setStateIfChanged(
				host,
				"learning.pv_bias.profile_status_de",
				typeof pvDetails.pvProfileNoteDe === "string"
					? pvDetails.pvProfileNoteDe
					: "PV-Profil: nicht aktiv (keine wetterbasierte PV-Form oder kein Standort verfügbar).",
			);
		}
		if (pvDetails && typeof pvDetails.intradayFactor === "number") {
			await setStateIfChanged(host, "learning.pv_bias.intraday_factor", pvDetails.intradayFactor);
			if (typeof pvDetails.expectedTodayKwh === "number") {
				await setStateIfChanged(host, "learning.pv_bias.expected_today_kwh", pvDetails.expectedTodayKwh);
			}
			await setStateIfChanged(host, "learning.pv_bias.intraday_status_de", String(pvDetails.intradayReasonDe ?? ""));
		}
		if (pvDetails) await updateSnowDetection(host, pvDetails);
	} catch {
		/* Anzeige-States — nie den Plan blockieren */
	}
	await runBatteryReportTick(host);
	const plan = buildForecastPlan({
		now,
		timezone: collected.timezone,
		contributions,
	});

	const payload = forecastPlanRevisionPayload(plan);
	if (payload !== lastRevisionPayload) {
		revision += 1;
		lastRevisionPayload = payload;
	}
	plan.revision = revision;

	try {
		await setStateIfChanged(host, FORECAST_PLAN_STATE_IDS.status, plan.status);
		await setStateIfChanged(host, FORECAST_PLAN_STATE_IDS.generatedAt, plan.generatedAt);
		await setStateIfChanged(host, FORECAST_PLAN_STATE_IDS.validUntil, plan.validUntil ?? "");
		await setStateIfChanged(host, FORECAST_PLAN_STATE_IDS.reasonDe, plan.reasonDe);
		await setOptionalNumberIfChanged(host, FORECAST_PLAN_STATE_IDS.revision, revision);
	} catch (e) {
		host.log?.warn?.(`forecast plan state write: ${String(e)}`);
		try {
			await setStateIfChanged(host, FORECAST_PLAN_STATE_IDS.status, "error");
			await setStateIfChanged(
				host,
				FORECAST_PLAN_STATE_IDS.reasonDe,
				`Forecast Plan Fehler: ${String(e)}`.slice(0, 480),
			);
		} catch {
			// ignore secondary failure
		}
	}

	return plan;
}
