"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const report_1 = require("./report");
const persist_1 = require("./persist");
function day(key, ev, home) {
    const d = (0, persist_1.emptyDayRecord)(key);
    d.mobility.homeGridKwh = ev.kwh - (ev.pv ?? 0);
    d.mobility.homePvKwh = ev.pv ?? 0;
    d.mobility.homeGridCostEur = ev.cost === undefined ? null : ev.cost;
    d.mobility.provisionalCostEur = ev.cost === undefined ? undefined : ev.cost;
    Object.assign(d.home, home ?? {});
    return d;
}
(0, node_test_1.describe)("Tagesbericht-Statistik", () => {
    (0, node_test_1.it)("Wochenbeginn ist Montag", () => {
        strict_1.default.equal((0, report_1.weekStartKey)("2026-12-13"), "2026-12-07"); // Sonntag
        strict_1.default.equal((0, report_1.weekStartKey)("2026-12-07"), "2026-12-07"); // Montag
    });
    (0, node_test_1.it)("gestern, Woche, Monat, Jahr enden gestern; Ø-Preis aus Kosten/kWh", () => {
        const days = {
            "2026-11-30": day("2026-11-30", { kwh: 10, cost: 3 }),
            "2026-12-08": day("2026-12-08", { kwh: 20, pv: 5, cost: 5 }),
            "2026-12-12": day("2026-12-12", { kwh: 10, cost: 2.8 }, { gridImportKwh: 6.1, dynamicCostEur: 2.21, gridExportKwh: 0.3, feedInCreditEur: 0.02 }),
            "2026-12-13": day("2026-12-13", { kwh: 99, cost: 99 }), // heute: zählt nicht
        };
        const r = (0, report_1.buildStatisticsReport)(days, "2026-12-13");
        strict_1.default.equal(r.yesterdayKey, "2026-12-12");
        strict_1.default.equal(r.ev.yesterday.kwh, 10);
        strict_1.default.equal(r.ev.yesterday.avgCt, 28);
        strict_1.default.equal(r.ev.week.fromKey, "2026-12-07");
        strict_1.default.equal(r.ev.week.kwh, 30);
        strict_1.default.equal(r.ev.week.pvKwh, 5);
        strict_1.default.equal(r.ev.week.costEur, 7.8);
        strict_1.default.equal(r.ev.month.kwh, 30);
        strict_1.default.equal(r.ev.year.kwh, 40);
        strict_1.default.equal(r.home.gridImportKwh, 6.1);
        strict_1.default.equal(r.home.gridImportEur, 2.21);
    });
    (0, node_test_1.it)("fehlender Preis an einem Ladetag → Kosten unbekannt statt zu niedrig", () => {
        const days = {
            "2026-12-10": day("2026-12-10", { kwh: 10, cost: 3 }),
            "2026-12-11": day("2026-12-11", { kwh: 5 }),
        };
        const r = (0, report_1.buildStatisticsReport)(days, "2026-12-12");
        strict_1.default.equal(r.ev.week.kwh, 15);
        strict_1.default.equal(r.ev.week.costEur, null);
        strict_1.default.equal(r.ev.week.avgCt, null);
    });
});
