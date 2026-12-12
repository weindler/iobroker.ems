"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CAR_USAGE_STATES = void 0;
exports.tickCarUsage = tickCarUsage;
const model_1 = require("./model");
exports.CAR_USAGE_STATES = {
    logJson: "learning.car_usage.log_json",
    summaryDe: "learning.car_usage.summary_de",
};
let mem = null;
/** Alle 60 s: Anstecken/Abstecken des Autos mitschreiben. */
async function tickCarUsage(host, nowMs = Date.now()) {
    const tz = String(host.config?.intent_timezone || "Europe/Berlin");
    if (!mem)
        mem = (0, model_1.parseCarUsage)((await host.getStateAsync(exports.CAR_USAGE_STATES.logJson))?.val);
    const conn = (await host.getStateAsync("addons.wallbox.status.evcc.connected"))?.val;
    const soc = (await host.getStateAsync("addons.wallbox.status.evcc.vehicle_soc_pct"))?.val;
    const r = (0, model_1.noteCarState)(mem, typeof conn === "boolean" ? conn : null, typeof soc === "number" ? soc : null, nowMs, tz);
    const changed = r.event !== null || r.mem.prevConnected !== mem.prevConnected;
    mem = r.mem;
    if (!changed)
        return;
    if (r.event)
        host.log.info(`Auto ${r.event.type === "plug" ? "angesteckt" : "abgesteckt"} (${r.event.soc ?? "?"} %)`);
    await host.setStateAsync(exports.CAR_USAGE_STATES.logJson, { val: JSON.stringify(mem), ack: true });
    await host.setStateAsync(exports.CAR_USAGE_STATES.summaryDe, { val: (0, model_1.describeCarUsageDe)((0, model_1.summarizeCarUsage)(mem.events)), ack: true });
}
