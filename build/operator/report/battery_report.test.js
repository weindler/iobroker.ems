"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const battery_report_1 = require("./battery_report");
const TZ = "Europe/Berlin";
const e = (t, o = {}) => ({
    t, soc: 20, evcc: "normal", ems: "dryrun", why: "daily_plan_zero", price: 40, plan: [], snow: 1, pv: 0, topoff: 8, ...o,
});
(0, node_test_1.describe)("battery_report", () => {
    (0, node_test_1.it)("zonedMs rechnet Winterzeit (UTC+1) richtig um", () => {
        strict_1.default.equal(new Date((0, battery_report_1.zonedMs)(2026, 12, 8, 20, 0, TZ)).toISOString(), "2026-12-08T19:00:00.000Z");
    });
    (0, node_test_1.it)("Nachtfenster: abends laufend, tagsüber die letzte Nacht", () => {
        const evening = (0, battery_report_1.nightWindow)(Date.parse("2026-12-08T20:30:00Z"), TZ);
        strict_1.default.equal(new Date(evening.startMs).toISOString(), "2026-12-08T19:00:00.000Z");
        strict_1.default.equal(new Date(evening.endMs).toISOString(), "2026-12-09T08:00:00.000Z");
        const afternoon = (0, battery_report_1.nightWindow)(Date.parse("2026-12-09T14:00:00Z"), TZ);
        strict_1.default.equal(new Date(afternoon.startMs).toISOString(), "2026-12-08T19:00:00.000Z");
        strict_1.default.equal(new Date(afternoon.endMs).toISOString(), "2026-12-09T08:00:00.000Z");
    });
    (0, node_test_1.it)("appendEntry hält Mindestabstand und Höchstalter ein", () => {
        const now = Date.parse("2026-12-09T10:00:00Z");
        let log = (0, battery_report_1.appendEntry)([], e("2026-12-09T09:50:00Z"), now);
        log = (0, battery_report_1.appendEntry)(log, e("2026-12-09T09:55:00Z"), now);
        strict_1.default.equal(log.length, 1);
        log = (0, battery_report_1.appendEntry)(log, e("2026-12-09T10:10:00Z"), now + 600_000);
        strict_1.default.equal(log.length, 2);
        const old = (0, battery_report_1.appendEntry)([e("2026-12-06T10:00:00Z")], e("2026-12-09T10:00:00Z"), now);
        strict_1.default.equal(old.length, 1);
    });
    (0, node_test_1.it)("Zusammenfassung vergleicht Plan und Ergebnis der Nacht", () => {
        const log = [
            e("2026-12-08T18:00:00Z", { soc: 16, plan: [["2026-12-09T02:00:00.000Z", 1], ["2026-12-09T02:15:00.000Z", 1]] }),
            e("2026-12-09T02:00:00Z", { soc: 16, evcc: "charge" }),
            e("2026-12-09T02:15:00Z", { soc: 30, evcc: "charge" }),
            e("2026-12-09T02:30:00Z", { soc: 42, evcc: "normal" }),
            e("2026-12-09T14:00:00Z", { soc: 40, pv: 1.2 }),
        ];
        const text = (0, battery_report_1.summarize)(log, Date.parse("2026-12-09T14:00:00Z"), TZ);
        strict_1.default.match(text, /EMS plante .* Netzladung: 03:00–03:30 \(2,0 kWh\)/);
        strict_1.default.match(text, /16 % → 42 %/);
        strict_1.default.match(text, /evcc lud im Modus „charge“: 03:00–03:30/);
    });
    (0, node_test_1.it)("ohne Daten kommt ein Hinweis", () => {
        strict_1.default.match((0, battery_report_1.summarize)([], 0, TZ), /Noch keine Daten/);
    });
});
