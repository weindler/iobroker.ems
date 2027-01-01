"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const log_once_1 = require("./log_once");
(0, node_test_1.describe)("warnOnce", () => {
    (0, node_test_1.it)("gleiche Warnung nur einmal je 24 h, neuer Text sofort", () => {
        (0, log_once_1.resetWarnOnce)();
        const w = [];
        const log = { warn: (m) => w.push(m), debug: () => undefined };
        (0, log_once_1.warnOnce)(log, "k", "a", 0);
        (0, log_once_1.warnOnce)(log, "k", "a", 3_600_000);
        (0, log_once_1.warnOnce)(log, "k", "b", 7_200_000);
        (0, log_once_1.warnOnce)(log, "k", "b", 7_200_000 + 25 * 3_600_000);
        strict_1.default.deepEqual(w, ["a", "b", "b"]);
    });
});
