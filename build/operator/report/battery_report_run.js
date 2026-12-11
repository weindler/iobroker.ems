"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resetBatteryReportForTest = resetBatteryReportForTest;
exports.runBatteryReportTick = runBatteryReportTick;
const state_util_1 = require("../../ems_light/state_util");
const state_util_2 = require("../../ems_light/state_util");
const config_1 = require("../../intent/config");
const evcc_config_1 = require("../../addons/wallbox/evcc_config");
const state_write_1 = require("../../policy/core/state_write");
const battery_report_1 = require("./battery_report");
const LOG_ID = "operator.report.battery_log_json";
const SUMMARY_ID = "operator.report.battery_summary_de";
const DEFAULT_EVCC_MODE_ID = "evcc.0.status.batteryMode";
/** Mindestabstand zwischen zwei Läufen (der Plan-Takt ist deutlich häufiger). */
const RUN_GAP_MS = 5 * 60_000;
let ready = false;
let log = [];
let lastRunMs = 0;
function resetBatteryReportForTest() {
    ready = false;
    log = [];
    lastRunMs = 0;
}
async function ensure(host) {
    await (0, state_util_2.ensureChannel)(host, "operator.report", "EMS-Light Berichte");
    const defs = [
        {
            id: SUMMARY_ID,
            common: { name: "Batterie-Bericht: Plan gegen Ergebnis der Nacht", type: "string", role: "text", read: true, write: false, def: "" },
        },
        {
            id: LOG_ID,
            common: { name: "Batterie-Bericht: Verlauf (JSON, 48 h)", type: "string", role: "json", read: true, write: false, def: "[]" },
        },
    ];
    await (0, state_util_2.ensureStates)(host, defs);
    try {
        const raw = (await host.getStateAsync(LOG_ID))?.val;
        if (typeof raw === "string" && raw.startsWith("[")) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed))
                log = parsed;
        }
    }
    catch {
        log = [];
    }
    ready = true;
}
async function readStr(host, id) {
    try {
        const v = (await host.getStateAsync(id))?.val;
        return v === null || v === undefined || v === "" ? null : String(v);
    }
    catch {
        return null;
    }
}
async function readNum(host, id) {
    try {
        return (0, state_util_1.asNum)((await host.getStateAsync(id))?.val);
    }
    catch {
        return null;
    }
}
async function readEvccMode(host) {
    const cfg = host.config;
    const id = typeof cfg?.[evcc_config_1.WB_EVCC_BATTERY_MODE] === "string" && cfg[evcc_config_1.WB_EVCC_BATTERY_MODE] ? String(cfg[evcc_config_1.WB_EVCC_BATTERY_MODE]) : DEFAULT_EVCC_MODE_ID;
    try {
        const st = (await host.getForeignStateAsync?.(id)) ?? (await host.getStateAsync(id));
        const v = st?.val;
        return v === null || v === undefined || v === "" ? null : String(v);
    }
    catch {
        return null;
    }
}
async function readGridPlan(host, nowMs) {
    const raw = await readStr(host, "planner.intent.allocation.battery.plan_json");
    if (!raw)
        return [];
    try {
        let o = JSON.parse(raw);
        if (o && typeof o === "object" && !Array.isArray(o) && "slots" in o)
            o = o.slots;
        if (!Array.isArray(o))
            return [];
        const out = [];
        for (const s of o) {
            const start = s.slot?.startIso;
            const kwh = s.allocatedEnergyKwh;
            if (s.energySource !== "grid" || !start || typeof kwh !== "number" || !(kwh > 0))
                continue;
            if (Date.parse(start) + 15 * 60_000 <= nowMs)
                continue;
            out.push([start, Math.round(kwh * 1000) / 1000]);
            if (out.length >= 24)
                break;
        }
        return out;
    }
    catch {
        return [];
    }
}
/** Sichert alle ~15 min Plan und Ist; baut daraus den lesbaren Bericht. Fehler blockieren nie den Plan. */
async function runBatteryReportTick(host, now = new Date()) {
    const nowMs = now.getTime();
    if (ready && nowMs - lastRunMs < RUN_GAP_MS)
        return;
    lastRunMs = nowMs;
    try {
        if (!ready)
            await ensure(host);
        const entry = {
            t: now.toISOString(),
            soc: await readNum(host, "live.battery.soc_pct"),
            evcc: await readEvccMode(host),
            ems: await readStr(host, "addons.battery.mode"),
            why: await readStr(host, "addons.battery.runtime.decision_source"),
            price: await readNum(host, "live.price.now_ct_per_kwh"),
            plan: await readGridPlan(host, nowMs),
            snow: await readNum(host, "learning.pv_bias.snow_factor"),
            pv: await readNum(host, "learning.pv_bias.actual_today_kwh"),
            topoff: await readNum(host, "learning.battery_runtime.topoff_days_remaining"),
        };
        const planReason = (await readStr(host, "planner.intent.daily_plan.reason_de"))?.slice(0, 300) ?? null;
        const lastBr = [...log].reverse().find((x) => x.br != null)?.br ?? null;
        if (planReason && planReason !== lastBr)
            entry.br = planReason;
        const next = (0, battery_report_1.appendEntry)(log, entry, nowMs);
        const tz = (0, config_1.intentAdminConfigFromAdapter)(host.config).timezone;
        if (next !== log) {
            log = next;
            await (0, state_write_1.setStateIfChanged)(host, LOG_ID, JSON.stringify(log));
        }
        await (0, state_write_1.setStateIfChanged)(host, SUMMARY_ID, (0, battery_report_1.summarize)(log, nowMs, tz));
    }
    catch (e) {
        host.log?.warn?.(`battery report: ${e instanceof Error ? e.message : String(e)}`);
    }
}
