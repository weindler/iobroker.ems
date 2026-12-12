"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const model_1 = require("./model");
const TZ = "Europe/Berlin";
(0, node_test_1.describe)("Auto-Nutzung", () => {
    (0, node_test_1.it)("nur echte Wechsel werden Ereignisse", () => {
        let m = (0, model_1.emptyCarUsage)();
        const a = (0, model_1.noteCarState)(m, true, 50, Date.UTC(2026, 11, 7, 17, 0), TZ);
        strict_1.default.equal(a.event, null);
        m = a.mem;
        const b = (0, model_1.noteCarState)(m, false, 80, Date.UTC(2026, 11, 8, 4, 40), TZ);
        strict_1.default.equal(b.event?.type, "unplug");
        strict_1.default.equal(b.event?.wd, 2);
        strict_1.default.equal(b.event?.min, 5 * 60 + 40);
    });
    (0, node_test_1.it)("Abfahrt (Median Mo–Fr) und Verbrauch pro Tag", () => {
        let m = { ...(0, model_1.emptyCarUsage)(), prevConnected: true };
        // Di, Mi, Do: 05:40, 05:45, 05:50 abgesteckt; abends wieder angesteckt
        const days = [8, 9, 10];
        const deps = [[4, 40], [4, 45], [4, 50]];
        let soc = 90;
        days.forEach((d, i) => {
            m = (0, model_1.noteCarState)(m, false, soc, Date.UTC(2026, 11, d, deps[i][0], deps[i][1]), TZ).mem;
            soc -= 7;
            m = (0, model_1.noteCarState)(m, true, soc, Date.UTC(2026, 11, d, 16, 0), TZ).mem;
        });
        const s = (0, model_1.summarizeCarUsage)(m.events);
        strict_1.default.equal(s.workdayDepartureMin, 5 * 60 + 45);
        strict_1.default.equal(s.workdayDepartureSamples, 3);
        strict_1.default.ok(s.socPerDay != null && s.socPerDay > 10);
        strict_1.default.match((0, model_1.describeCarUsageDe)(s), /meist 05:45 Uhr/);
    });
});
