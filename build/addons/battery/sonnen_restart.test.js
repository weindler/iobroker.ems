"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const sonnen_restart_1 = require("./sonnen_restart");
const TZ = "Europe/Berlin";
// 00:12 lokal (23:12 UTC am Vortag)
const day = (d, h, m, s = 0) => Date.UTC(2026, 11, d, h, m, s);
function outage(mem, start, durSec) {
    let r = (0, sonnen_restart_1.noteReachability)(mem, false, start, TZ).mem;
    r = (0, sonnen_restart_1.noteReachability)(r, true, start + durSec * 1000, TZ).mem;
    return r;
}
(0, node_test_1.describe)("Sonnen-Neustart", () => {
    (0, node_test_1.it)("Episode wird mit lokaler Uhrzeit und Dauer gelernt", () => {
        const m = outage((0, sonnen_restart_1.emptyRestartMemory)(), day(9, 23, 12), 90);
        strict_1.default.equal(m.history.length, 1);
        strict_1.default.equal(m.history[0].minOfDay, 12);
        strict_1.default.equal(m.history[0].durSec, 90);
    });
    (0, node_test_1.it)("lange Ausfälle zählen nicht als Neustart", () => {
        const m = outage((0, sonnen_restart_1.emptyRestartMemory)(), day(9, 10, 0), 3600);
        strict_1.default.equal(m.history.length, 0);
    });
    (0, node_test_1.it)("ab drei ähnlichen Uhrzeiten Vorhersage, Fenster mit Vorlauf", () => {
        let m = (0, sonnen_restart_1.emptyRestartMemory)();
        m = outage(m, day(8, 23, 13), 80);
        m = outage(m, day(9, 23, 12), 100);
        m = outage(m, day(10, 23, 14), 70);
        const p = (0, sonnen_restart_1.predictRestart)(m.history);
        strict_1.default.ok(p);
        strict_1.default.equal(p.startMin, 12);
        strict_1.default.equal(p.samples, 3);
        strict_1.default.equal((0, sonnen_restart_1.inPredictedRestartWindow)(p, day(11, 23, 10), TZ), true);
        strict_1.default.equal((0, sonnen_restart_1.inPredictedRestartWindow)(p, day(11, 23, 13), TZ), true);
        strict_1.default.equal((0, sonnen_restart_1.inPredictedRestartWindow)(p, day(11, 23, 30), TZ), false);
        strict_1.default.equal((0, sonnen_restart_1.inPredictedRestartWindow)(p, day(11, 12, 0), TZ), false);
    });
    (0, node_test_1.it)("Speichern und Laden", () => {
        const m = outage((0, sonnen_restart_1.emptyRestartMemory)(), day(9, 23, 12), 90);
        strict_1.default.deepEqual((0, sonnen_restart_1.parseRestartMemory)(JSON.stringify(m)), m);
        strict_1.default.deepEqual((0, sonnen_restart_1.parseRestartMemory)("kaputt"), (0, sonnen_restart_1.emptyRestartMemory)());
    });
});
