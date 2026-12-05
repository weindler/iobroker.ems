"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const utils = __importStar(require("@iobroker/adapter-core"));
const battery_1 = require("./addons/battery");
const air_conditioning_1 = require("./addons/air_conditioning");
const immersion_heater_1 = require("./addons/immersion_heater");
const measured_consumers_1 = require("./addons/measured_consumers");
const failsafe_1 = require("./addons/wallbox/failsafe");
const wallbox_1 = require("./addons/wallbox");
const ems_activity_1 = require("./ems_activity");
const failsafe_runner_1 = require("./failsafe_runner");
const dryrun_mirror_1 = require("./dryrun_mirror");
const execution_mode_1 = require("./execution_mode");
const barrier_1 = require("./bootstrap/barrier");
const startup_1 = require("./bootstrap/startup");
const export_handler_1 = require("./backup/export_handler");
const handler_1 = require("./restore/handler");
const startup_recovery_1 = require("./restore/startup_recovery");
const barrier_2 = require("./restore/barrier");
const retention_1 = require("./backup/retention");
const startup_2 = require("./backup_integration/startup");
const startup_rearm_1 = require("./backup_integration/startup_rearm");
const execution_mode_2 = require("./execution_mode");
const tree_paths_1 = require("./tree_paths");
const inbox_1 = require("./inbox");
const mapping_config_1 = require("./mapping_config");
const ems_light_1 = require("./ems_light");
const memory_diag_1 = require("./app/memory_diag");
const energy_daily_rollup_1 = require("./learning/energy_daily_rollup");
const power_rollup_1 = require("./learning/power_rollup");
const policy_1 = require("./policy");
const intent_1 = require("./intent");
const pipeline_1 = require("./pipeline");
const states_1 = require("./states");
const season_control_1 = require("./season_control");
const tick_1 = require("./operator/daily_plan/tick");
class Ems extends utils.Adapter {
    processingInbox = false;
    constructor(options = {}) {
        super({
            ...options,
            name: "ems",
        });
        this.on("ready", () => void this.onReady());
        this.on("stateChange", (id, state) => void this.onStateChange(id, state ?? null));
        this.on("unload", (callback) => void this.onUnload(callback));
        this.on("message", (obj) => this.onMessage(obj));
    }
    onMessage(obj) {
        if (!obj?.command) {
            return;
        }
        if (obj.command === "applyGoeTemplate") {
            // obj.callback is an ioBroker message token (string), not a JS function.
            if (obj.callback) {
                this.sendTo(obj.from, obj.command, (0, mapping_config_1.goeWallboxTemplateFlat)(), obj.callback);
            }
            return;
        }
        if (obj.command === "getExecutionModeOptions") {
            const msg = (obj.message && typeof obj.message === "object" ? obj.message : {});
            const target = String(msg.target ?? "global");
            const relativeId = target === "global" ? tree_paths_1.GLOBAL.executionMode : (0, tree_paths_1.addonMode)(target);
            void this.getStateAsync(relativeId).then((st) => {
                const addon = target !== "global";
                const values = addon ? ["off", "dryrun", "live"] : ["dryrun", "live"];
                const labels = { off: "Aus", dryrun: "Dry-run", live: "Live" };
                const current = String(st?.val ?? "dryrun");
                if (obj.callback)
                    this.sendTo(obj.from, obj.command, values.map((value) => ({ label: `${labels[value]}${value === current ? " (aktiv)" : ""}`, value })), obj.callback);
            });
            return;
        }
        if (obj.command === "notifyTest") {
            void (async () => {
                const { sendNotifyTest } = await import("./notify/index.js");
                const res = await sendNotifyTest(this);
                if (obj.callback)
                    this.sendTo(obj.from, obj.command, res.ok ? { result: res.text } : { error: res.text }, obj.callback);
            })().catch((e) => {
                if (obj.callback)
                    this.sendTo(obj.from, obj.command, { error: e instanceof Error ? e.message : String(e) }, obj.callback);
            });
            return;
        }
        if (obj.command === "getStorageReport") {
            void (async () => {
                const { resolveEmsPaths } = await import("./backup_integration/paths.js");
                const { buildStorageReport, storageReportText, storageReportHtml, STORAGE_REPORT_HTML_STATE } = await import("./storage_report.js");
                const layout = resolveEmsPaths(this);
                const report = await buildStorageReport(layout.runtimeDataDir, new Date(), layout.durableDataDir);
                const hint = storageReportText(report);
                await this.setStateAsync(STORAGE_REPORT_HTML_STATE, { val: storageReportHtml(report), ack: true });
                if (obj.callback)
                    this.sendTo(obj.from, obj.command, {
                        result: hint, ...report, hint,
                    }, obj.callback);
            })().catch((e) => {
                if (obj.callback)
                    this.sendTo(obj.from, obj.command, { result: "error", error: e instanceof Error ? e.message : String(e) }, obj.callback);
            });
            return;
        }
        if (obj.command === "setExecutionMode") {
            void (async () => {
                const msg = (obj.message && typeof obj.message === "object" ? obj.message : {});
                const targets = {
                    global: tree_paths_1.GLOBAL.executionMode,
                    wallbox: (0, tree_paths_1.addonMode)("wallbox"),
                    battery: (0, tree_paths_1.addonMode)("battery"),
                    immersion_heater: (0, tree_paths_1.addonMode)("immersion_heater"),
                    air_conditioning: (0, tree_paths_1.addonMode)("air_conditioning"),
                };
                const relativeId = targets[String(msg.target ?? "")];
                const requested = String(msg.mode ?? "").toLowerCase();
                const valid = relativeId && (relativeId === tree_paths_1.GLOBAL.executionMode
                    ? requested === "dryrun" || requested === "live"
                    : requested === "off" || requested === "dryrun" || requested === "live");
                if (!valid) {
                    if (obj.callback)
                        this.sendTo(obj.from, obj.command, { result: "error", error: "Ungültiger Modus" }, obj.callback);
                    return;
                }
                await (0, execution_mode_1.handleExecutionModeStateChange)(this, `${this.namespace}.${relativeId}`, {
                    val: requested,
                    ack: false,
                    ts: Date.now(),
                });
                const confirmed = await this.getStateAsync(relativeId);
                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, {
                        result: "ok",
                        target: msg.target,
                        mode: confirmed?.val,
                        hint: `Modus ${String(confirmed?.val ?? requested)} ist ohne Neustart aktiv.`,
                    }, obj.callback);
                }
            })().catch((e) => {
                const error = e instanceof Error ? e.message : String(e);
                if (obj.callback)
                    this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
            });
            return;
        }
        if (obj.command === "requestBackupExport") {
            void (async () => {
                try {
                    const { handleBackupExportRequest } = await import("./backup/export_handler.js");
                    await handleBackupExportRequest(this, true, false);
                    const file = String((await this.getStateAsync("backup.last_file_name"))?.val ?? "");
                    const err = String((await this.getStateAsync("backup.last_error"))?.val ?? "");
                    const ready = (await this.getStateAsync("backup.export_register_ready"))?.val === true;
                    const payload = {
                        result: err ? "error" : "ok",
                        fileName: file,
                        error: err,
                        exportRegisterReady: ready,
                        hint: "Host: ems-runtime.%INSTANCE%/exports/backup/ — zusätzlich unter Adapter-Dateien backup/ (Admin Download)",
                    };
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, payload, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    this.log.error(`requestBackupExport: ${error}`);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })().catch((e) => {
                this.log.error(`requestBackupExport unhandled: ${e instanceof Error ? e.message : String(e)}`);
            });
            return;
        }
        if (obj.command === "downloadBackup" || obj.command === "deleteBackup" || obj.command === "deleteOldBackups" || obj.command === "listBackups") {
            void (async () => {
                try {
                    const admin = await import("./backup/admin_files.js");
                    const msg = obj.message;
                    let file = String(msg?.file ?? "").trim();
                    const names = await admin.listBackupFileNames(this);
                    if (!file && obj.command === "downloadBackup")
                        file = names[0] ?? "";
                    if (file === "__oldest__")
                        file = names.length > 1 ? (names[names.length - 1] ?? "") : "";
                    let payload;
                    if (obj.command === "listBackups") {
                        const listText = names.length
                            ? `${names.length} Backup(s), neuestes zuerst:\n${names.join("\n")}`
                            : "Keine Backups vorhanden";
                        /* Admin zeigt bei Unbekanntem result den Text selbst an. */
                        payload = { result: listText, hint: listText };
                    }
                    else if (obj.command === "downloadBackup") {
                        const dl = file ? await admin.readBackupFileBase64(this, file) : null;
                        if (!dl || !dl.ok) {
                            payload = { result: "error", error: dl && !dl.ok ? dl.error : "Kein Backup vorhanden" };
                        }
                        else {
                            payload = {
                                result: "ok",
                                fileName: dl.fileName,
                                openUrl: dl.downloadPath,
                                window: "_blank",
                                downloadFileName: dl.fileName,
                                mimeType: dl.mimeType,
                                sizeBytes: dl.sizeBytes,
                                hint: `Download gestartet: ${dl.fileName}`,
                            };
                            if (dl.sizeBytes <= 6_000_000)
                                payload.base64 = dl.base64;
                        }
                    }
                    else if (obj.command === "deleteBackup") {
                        if (!file) {
                            payload = { result: "error", error: "Es gibt nur ein Backup — das neueste bleibt immer erhalten" };
                        }
                        else {
                            const r = await admin.deleteBackupFile(this, file);
                            payload = r.ok
                                ? { result: "ok", hint: `Gelöscht: ${r.fileName}` }
                                : { result: "error", error: r.error };
                            if (r.ok)
                                this.log.info(`backup: ${r.fileName} auf Wunsch gelöscht`);
                        }
                    }
                    else {
                        const keep = Number(msg?.keep);
                        const r = await admin.deleteOldBackups(this, Number.isFinite(keep) && keep >= 1 ? keep : 3);
                        payload = {
                            result: "ok",
                            hint: r.deleted.length
                                ? `${r.deleted.length} alte Backup(s) gelöscht, ${r.kept.length} behalten`
                                : "Nichts zu löschen",
                        };
                        if (r.deleted.length)
                            this.log.info(`backup: ${r.deleted.length} alte Backups gelöscht`);
                    }
                    if (obj.callback)
                        this.sendTo(obj.from, obj.command, payload, obj.callback);
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    this.log.error(`${obj.command}: ${error}`);
                    if (obj.callback)
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                }
            })();
            return;
        }
        if (obj.command === "startDiagnosticMode") {
            void (async () => {
                try {
                    const msg = (obj.message && typeof obj.message === "object" ? obj.message : {});
                    const raw = msg.durationMin ?? msg.diagnostic_duration_min ?? 60;
                    const durationMin = typeof raw === "number" ? raw : Number(raw);
                    const { handleDiagnosticModeRequest, syncDiagnosticStatus } = await import("./backup/export_handler.js");
                    const started = await handleDiagnosticModeRequest(this, true, false, durationMin);
                    await syncDiagnosticStatus(this);
                    if (obj.callback) {
                        if (started.ok) {
                            this.sendTo(obj.from, obj.command, {
                                result: "ok",
                                active: true,
                                durationMin: started.durationMin,
                                expiresAt: started.expiresAt,
                                hint: `Diagnosemodus ${started.durationMin} Min — endet automatisch ${started.expiresAt}`,
                            }, obj.callback);
                        }
                        else {
                            this.sendTo(obj.from, obj.command, { result: "error", error: started.error }, obj.callback);
                        }
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    this.log.error(`startDiagnosticMode: ${error}`);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "stopDiagnosticMode") {
            void (async () => {
                try {
                    const { handleDiagnosticStopRequest } = await import("./backup/export_handler.js");
                    const stopped = await handleDiagnosticStopRequest(this);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, {
                            result: "ok",
                            active: false,
                            wasActive: stopped.wasActive,
                            hint: stopped.wasActive
                                ? "Diagnosemodus manuell beendet"
                                : "Diagnosemodus war bereits aus",
                        }, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "getDiagnosticModeStatus") {
            void (async () => {
                try {
                    const { syncDiagnosticStatus } = await import("./backup/export_handler.js");
                    const { diagnosticModeStatus } = await import("./support/diagnostic_mode.js");
                    await syncDiagnosticStatus(this);
                    const st = diagnosticModeStatus();
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, {
                            result: "ok",
                            active: st.active,
                            expiresAt: st.expiresAt,
                            hint: st.active
                                ? `Aktiv — endet automatisch ${st.expiresAt}`
                                : "Inaktiv (Auto-Ende oder gestoppt)",
                        }, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "requestSupportExport") {
            void (async () => {
                try {
                    const { handleSupportExportRequest } = await import("./backup/export_handler.js");
                    await handleSupportExportRequest(this, true, false);
                    const file = String((await this.getStateAsync("backup.last_file_name"))?.val ?? "");
                    const err = String((await this.getStateAsync("backup.last_error"))?.val ?? "");
                    const { readSupportFileBase64 } = await import("./backup/admin_files.js");
                    const dl = err ? null : await readSupportFileBase64(this, file);
                    const payload = {
                        result: err ? "error" : "ok",
                        fileName: file,
                        error: err,
                        hint: "Download über Adapter-Dateien support/ (Dateiname mit .emssupport)",
                    };
                    // Admin sendTo openUrl: Browser speichert/öffnet die Datei (nur wenn nicht zu groß).
                    if (dl && dl.ok) {
                        payload.openUrl = dl.downloadPath;
                        payload.window = "_blank";
                        payload.downloadFileName = dl.fileName;
                        payload.mimeType = dl.mimeType;
                        payload.sizeBytes = dl.sizeBytes;
                        if (dl.sizeBytes <= 6_000_000) {
                            payload.base64 = dl.base64;
                        }
                    }
                    if (dl && dl.ok && dl.sizeBytes > 6_000_000) {
                        payload.hint =
                            `Datei ${dl.fileName} (${dl.sizeBytes} Bytes) — zu groß für Direkt-Download; unter Adapter-Dateien → support/ herunterladen`;
                    }
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, payload, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    this.log.error(`requestSupportExport: ${error}`);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })().catch((e) => {
                this.log.error(`requestSupportExport unhandled: ${e instanceof Error ? e.message : String(e)}`);
            });
            return;
        }
        if (obj.command === "listRestoreFiles" || obj.command === "syncRestoreInbox") {
            void (async () => {
                try {
                    const { listRestoreFileOptions } = await import("./backup/admin_files.js");
                    const options = await listRestoreFileOptions(this);
                    if (obj.callback) {
                        if (obj.command === "syncRestoreInbox") {
                            const files = options.filter((o) => o.value).map((o) => o.value);
                            this.sendTo(obj.from, obj.command, {
                                result: files.length ? "ok" : "empty",
                                files,
                                hint: files.length
                                    ? `${files.length} Datei(en) verfügbar — unten „Backup-Datei wählen“`
                                    : "Keine .emsbackup — zuerst Export oder Upload",
                            }, obj.callback);
                        }
                        else {
                            this.sendTo(obj.from, obj.command, options, obj.callback);
                        }
                    }
                }
                catch (e) {
                    this.log.warn(`listRestoreFiles: ${e instanceof Error ? e.message : String(e)}`);
                    if (obj.callback) {
                        if (obj.command === "syncRestoreInbox") {
                            this.sendTo(obj.from, obj.command, { result: "error", error: e instanceof Error ? e.message : String(e) }, obj.callback);
                        }
                        else {
                            this.sendTo(obj.from, obj.command, [{ label: "Fehler beim Lesen", value: "" }], obj.callback);
                        }
                    }
                }
            })();
            return;
        }
        if (obj.command === "restoreUploadToInbox") {
            void (async () => {
                try {
                    const msg = (obj.message && typeof obj.message === "object" ? obj.message : {});
                    const data = String(msg.data ?? msg.restore_upload ?? "");
                    const { writeRestoreUploadToInbox } = await import("./backup/admin_files.js");
                    const res = await writeRestoreUploadToInbox(this, String(msg.fileName ?? ""), data);
                    if (res.ok) {
                        await this.setStateAsync("backup.restore.selected_file", { val: res.fileName, ack: true });
                    }
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, res, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { ok: false, error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "restoreValidate") {
            void (async () => {
                try {
                    const msg = (obj.message && typeof obj.message === "object" ? obj.message : {});
                    const fileName = String(msg.file ?? msg.restore_selected_file ?? "").trim();
                    if (!fileName) {
                        if (obj.callback) {
                            this.sendTo(obj.from, obj.command, { result: "error", error: "no_file_selected" }, obj.callback);
                        }
                        return;
                    }
                    await this.setStateAsync("backup.restore.selected_file", { val: fileName, ack: true });
                    const { handleRestoreValidateRequest } = await import("./restore/handler.js");
                    await handleRestoreValidateRequest(this, true, false);
                    const status = String((await this.getStateAsync("backup.restore.status"))?.val ?? "");
                    const planId = String((await this.getStateAsync("backup.restore.plan_id"))?.val ?? "");
                    const err = String((await this.getStateAsync("backup.restore.last_error"))?.val ?? "");
                    const summary = String((await this.getStateAsync("backup.restore.summary_json"))?.val ?? "");
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, {
                            result: status === "ready" ? "ok" : "error",
                            status,
                            planId,
                            error: err,
                            summaryJson: summary,
                            hint: planId
                                ? `Validierung ok. Danach „Restore ausführen“ — Plan-ID wird automatisch verwendet (${planId}).`
                                : "Validierung fehlgeschlagen",
                        }, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "getAiStatus") {
            void (async () => {
                try {
                    const { AI_STATES } = await import("./ai/index.js");
                    const status = String((await this.getStateAsync(AI_STATES.status))?.val ?? "off");
                    const callsToday = Number((await this.getStateAsync(AI_STATES.callsToday))?.val ?? 0);
                    const callsLimit = Number((await this.getStateAsync(AI_STATES.callsLimit))?.val ?? 0);
                    const costToday = Number((await this.getStateAsync(AI_STATES.costEstimateTodayEur))?.val ?? 0);
                    const lastRunAt = String((await this.getStateAsync(AI_STATES.lastRunAt))?.val ?? "");
                    const lastReason = String((await this.getStateAsync(AI_STATES.lastReasonDe))?.val ?? "");
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, {
                            result: "ok",
                            status,
                            hint: `Status: ${status} — Aufrufe heute: ${callsToday}/${callsLimit} — ` +
                                `≈ ${costToday.toFixed(4)} € heute${lastRunAt ? ` — letzter Lauf ${lastRunAt}` : ""}` +
                                (lastReason ? ` — ${lastReason}` : ""),
                        }, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "aiOptimizeNow") {
            void (async () => {
                try {
                    const { runAiOptimizationManual } = await import("./ai/index.js");
                    const outcome = await runAiOptimizationManual(this);
                    if (obj.callback) {
                        const result = outcome.ran && outcome.status === "ready"
                            ? "ok"
                            : outcome.status === "error"
                                ? "error"
                                : "skipped";
                        this.sendTo(obj.from, obj.command, {
                            result,
                            status: outcome.status,
                            hint: outcome.reasonDe,
                        }, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    this.log.error(`aiOptimizeNow: ${error}`);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "aiDailyAnalystNow") {
            void (async () => {
                try {
                    const { runDailyAnalystFromAdminButton, asDailyAnalystAdapterHost } = await import("./ai/daily_analyst/index.js");
                    const payload = await runDailyAnalystFromAdminButton(asDailyAnalystAdapterHost(this));
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, payload, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    this.log.error(`aiDailyAnalystNow: ${error}`);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error, hint: "Fehler" }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "getPlanCompareStatus") {
            void (async () => {
                try {
                    const { COMPARE_STATES } = await import("./ai/compare/index.js");
                    const generatedAt = String((await this.getStateAsync(COMPARE_STATES.generatedAt))?.val ?? "");
                    const activePlan = String((await this.getStateAsync(COMPARE_STATES.activePlan))?.val ?? "a");
                    const deltaRaw = (await this.getStateAsync(COMPARE_STATES.deltaSummaryJson))?.val;
                    let deltaHint = "Noch kein Vergleich berechnet.";
                    if (typeof deltaRaw === "string" && deltaRaw) {
                        try {
                            const delta = JSON.parse(deltaRaw);
                            deltaHint = delta.decisionReasonDe ?? deltaHint;
                        }
                        catch {
                            // deltaHint bleibt Default
                        }
                    }
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, {
                            result: "ok",
                            activePlan,
                            hint: `Rechnerisch günstiger: Plan ${activePlan.toUpperCase()} — ${deltaHint}` +
                                (generatedAt ? ` — berechnet ${generatedAt}` : ""),
                        }, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
        if (obj.command === "restoreApply") {
            void (async () => {
                try {
                    const msg = (obj.message && typeof obj.message === "object" ? obj.message : {});
                    const fileName = String(msg.file ?? msg.restore_selected_file ?? "").trim();
                    let planId = String(msg.planId ?? msg.restore_confirm_plan_id ?? "").trim();
                    if (!fileName) {
                        if (obj.callback) {
                            this.sendTo(obj.from, obj.command, { result: "error", error: "no_file_selected" }, obj.callback);
                        }
                        return;
                    }
                    if (!planId) {
                        const status = String((await this.getStateAsync("backup.restore.status"))?.val ?? "");
                        const stored = String((await this.getStateAsync("backup.restore.plan_id"))?.val ?? "").trim();
                        if (status === "ready" && stored) {
                            planId = stored;
                        }
                    }
                    if (!planId) {
                        if (obj.callback) {
                            this.sendTo(obj.from, obj.command, {
                                result: "error",
                                error: "zuerst „Backup validieren“ — danach Restore ohne Plan-ID-Feld",
                            }, obj.callback);
                        }
                        return;
                    }
                    await this.setStateAsync("backup.restore.selected_file", { val: fileName, ack: true });
                    await this.setStateAsync("backup.restore.confirm_plan_id", { val: planId, ack: true });
                    const { handleRestoreApplyRequest } = await import("./restore/handler.js");
                    await handleRestoreApplyRequest(this, true, false);
                    const status = String((await this.getStateAsync("backup.restore.status"))?.val ?? "");
                    const err = String((await this.getStateAsync("backup.restore.last_error"))?.val ?? "");
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, {
                            result: status.startsWith("success") ? "ok" : "error",
                            status,
                            error: err,
                            hint: status.startsWith("success")
                                ? "Restore ok — Adapter-Neustart erforderlich (dryrun)."
                                : err || status,
                        }, obj.callback);
                    }
                }
                catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    if (obj.callback) {
                        this.sendTo(obj.from, obj.command, { result: "error", error }, obj.callback);
                    }
                }
            })();
            return;
        }
    }
    /**
     * Init-Schritt isoliert ausführen: Ein Fehler in einem Modul (z. B. einem
     * Add-on) darf nie die übrigen Module oder das Learning blockieren.
     */
    async step(label, fn, timeoutMs = 30_000) {
        const started = Date.now();
        this.log.debug(`init step '${label}' starting`);
        let timedOut = false;
        let timer = null;
        try {
            await Promise.race([
                fn().catch((e) => {
                    if (timedOut) {
                        this.log.error(`init step '${label}' failed after timeout: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
                        return;
                    }
                    throw e;
                }),
                new Promise((resolve) => {
                    timer = setTimeout(() => {
                        timedOut = true;
                        this.log.warn(`init step '${label}' timed out after ${timeoutMs}ms; continuing adapter startup`);
                        resolve();
                    }, timeoutMs);
                }),
            ]);
            if (timer) {
                clearTimeout(timer);
            }
            (0, memory_diag_1.markMemoryPhase)(label);
            if (!timedOut) {
                this.log.debug(`init step '${label}' ok (${Date.now() - started}ms)`);
            }
        }
        catch (e) {
            if (timer) {
                clearTimeout(timer);
            }
            this.log.error(`init step '${label}' failed: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
        }
    }
    async onReady() {
        const integrationCtx = await (0, startup_2.runBackupIntegrationStartup)(this);
        const recovery = await (0, startup_recovery_1.runRestoreStartupRecovery)(this);
        if (!recovery.ok) {
            this.log.error(`Restore startup recovery failed: ${recovery.error}`);
            return;
        }
        await (0, season_control_1.initSeasonControl)(this);
        await (0, startup_1.runAdapterBootstrap)(this, this.step.bind(this));
        if (!(0, barrier_1.isBootstrapComplete)()) {
            this.log.warn("EMS adapter: Bootstrap unvollständig — Geräte-Runtime bleibt gesperrt");
            return;
        }
        this.log.info("EMS adapter ready — Failsafe Heizstab/Batterie/Wallbox (nur Live)");
        // Clear restore/stateChange gate BEFORE optional inits that can time out —
        // otherwise execution-mode / rearm handlers stay dead for the whole process.
        await (0, startup_recovery_1.clearRestoreRestartRequiredAfterBootstrap)(this);
        (0, startup_rearm_1.markBootstrapCompletedForRearm)();
        await (0, startup_rearm_1.captureExecutionModeBaselineFromHost)(this, [
            tree_paths_1.GLOBAL.executionMode,
            ...execution_mode_2.EXECUTION_MODE_ADDON_IDS.map((id) => (0, tree_paths_1.addonMode)(id)),
        ]);
        const manifest = integrationCtx.manifest ?? (0, startup_2.getBackupIntegrationContext)()?.manifest;
        if (manifest) {
            await (0, startup_2.updateBootGuardAfterBootstrap)(this, manifest);
        }
        await this.step("backup export init", async () => {
            await (0, retention_1.cleanupTempExports)(this);
            const { ensureAdapterFilesMeta } = await import("./backup/admin_files.js");
            await ensureAdapterFilesMeta(this);
            await (0, export_handler_1.initBackupExportRuntime)(this);
            await (0, handler_1.initRestoreRuntime)(this);
        });
        await this.step("process pending inbox", async () => {
            const inbox = await this.getStateAsync(states_1.STATE.command.inbox);
            if (inbox && !inbox.ack && inbox.val != null) {
                this.log.debug("Processing pending command.inbox on start");
                await this.processInbox(inbox.val, inbox.ack);
            }
        });
    }
    async onUnload(callback) {
        (0, export_handler_1.stopDiagnosticMode)();
        await (0, ems_light_1.stopEmsLightPhase1)();
        // Begrenzt abwarten, damit die evcc-Freigabe vor dem Prozessende noch rausgeht.
        await Promise.race([
            (0, battery_1.batteryUnloadRestore)(this).catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
        (0, battery_1.stopBatteryModule)(null);
        (0, immersion_heater_1.stopImmersionHeaterModule)();
        (0, air_conditioning_1.stopAirConditioningModule)();
        (0, measured_consumers_1.stopMeasuredConsumersModule)();
        (0, wallbox_1.stopWallboxModule)();
        (0, failsafe_runner_1.stopFailsafeRunner)();
        callback();
    }
    async onStateChange(id, state) {
        if (!(0, barrier_1.isBootstrapComplete)() || (0, barrier_2.isRestoreInProgress)()) {
            return;
        }
        if (state) {
            if (await (0, season_control_1.handleSeasonStateChange)(this, id, state)) {
                (0, tick_1.requestForcedUnifiedReplan)("season_state_change");
                return;
            }
            const rel = id.startsWith(`${this.namespace}.`) ? id.slice(this.namespace.length + 1) : id;
            if ((0, export_handler_1.isBackupRelatedState)(rel)) {
                await (0, export_handler_1.handleBackupStateChange)(this, rel, state.val, state.ack);
                return;
            }
            if ((0, handler_1.isRestoreRelatedState)(rel)) {
                await (0, handler_1.handleRestoreStateChange)(this, rel, state.val, state.ack);
                return;
            }
            const { isStatisticsRelatedState, handleStatisticsStateChange } = await import("./statistics/index.js");
            if (isStatisticsRelatedState(rel) &&
                (rel.endsWith("public_charge.submit_request") ||
                    rel.endsWith("adjust_request") ||
                    rel === "statistics.period_id")) {
                await handleStatisticsStateChange(this, rel, state.val, state.ack);
                return;
            }
            await (0, execution_mode_1.handleExecutionModeStateChange)(this, id, state);
            (0, battery_1.handleBatteryAdapterStateChange)(this, id);
            (0, battery_1.handleBatteryGridBalanceForeignStateChange)(this, id);
            (0, immersion_heater_1.handleImmersionHeaterStateChange)(this, id);
            (0, air_conditioning_1.handleAirConditioningStateChange)(this, id);
            (0, policy_1.handleGlobalModesStateChange)(this.namespace, id);
            (0, intent_1.handleIntentStateChange)(this.namespace, id, state);
            (0, wallbox_1.handleWallboxForeignStateChange)(this.namespace, id);
            (0, wallbox_1.handleWallboxStateChange)(this.namespace, id);
            (0, power_rollup_1.handlePowerRollupStateChange)(id, state);
            (0, energy_daily_rollup_1.handleEnergyDailyRollupStateChange)(id, state);
        }
        const inboxId = `${this.namespace}.${states_1.STATE.command.inbox}`;
        if (id !== inboxId || !state)
            return;
        await this.processInbox(state.val, state.ack);
    }
    async processInbox(val, ack) {
        if (ack)
            return;
        if ((0, barrier_2.isRestoreInProgress)())
            return;
        if (this.processingInbox)
            return;
        if (val === null || val === undefined || val === "") {
            return;
        }
        this.processingInbox = true;
        try {
            this.log.debug(`command.inbox received: ${typeof val === "object" ? JSON.stringify(val) : String(val)}`);
            await this.handleInbox(val);
            await this.setStateAsync(states_1.STATE.command.inbox, {
                val: val,
                ack: true,
            });
        }
        catch (e) {
            this.log.error(`handleInbox: ${e}`);
        }
        finally {
            this.processingInbox = false;
        }
    }
    async handleInbox(val) {
        const intent = (0, inbox_1.parseInboxValue)(val);
        if (!intent) {
            const outcome = {
                result: "invalid_command",
                reason: "json_parse",
                checks_passed: [],
                checks_failed: ["parse"],
            };
            await this.writeAudit({ ...outcome, intent: null });
            await this.setStateAsync(states_1.STATE.command.lastResult, {
                val: JSON.stringify(outcome),
                ack: true,
            });
            this.log.warn("command.inbox: invalid JSON");
            return;
        }
        (0, ems_activity_1.touchEmsActivity)();
        const outcome = await (0, pipeline_1.runCommandPipeline)(intent, {
            getState: (relativeId) => this.getStateAsync(relativeId),
            getForeignState: (stateId) => this.getForeignStateAsync(stateId),
            setForeignState: async (stateId, value) => {
                await this.setForeignStateAsync(stateId, { val: value, ack: true });
            },
            isLiveAllowed: (addonId) => (0, execution_mode_1.isLiveWriteAllowed)((id) => this.getStateAsync(id), addonId),
            config: this.config,
        });
        await this.writeAudit({
            result: outcome.result,
            reason: outcome.reason,
            intent,
            checks_passed: outcome.checks_passed,
            checks_failed: outcome.checks_failed,
            mapping_id: outcome.mapping_id,
            target_state: outcome.target_state,
            planned_value: outcome.planned_value,
            addon_mode: outcome.addon_mode,
        });
        await this.setStateAsync(states_1.STATE.command.lastResult, {
            val: JSON.stringify(outcome),
            ack: true,
        });
        if (intent.addon_id) {
            await (0, dryrun_mirror_1.writeDryrunMirror)(this, intent.addon_id, intent, outcome);
        }
        const cfg = this.config && typeof this.config === "object"
            ? this.config
            : {};
        (0, failsafe_1.recordWallboxPipelineResult)(cfg, intent, outcome);
        this.log.debug(`command.inbox done: ${outcome.result}` +
            (outcome.target_state ? ` → ${outcome.target_state}` : ""));
    }
    async writeAudit(payload) {
        const event = {
            timestamp: new Date().toISOString(),
            ...payload,
        };
        await this.setStateAsync(states_1.STATE.audit.lastEvent, {
            val: JSON.stringify(event),
            ack: true,
        });
        const addonId = payload.intent?.addon_id;
        if (addonId) {
            await this.setObjectNotExistsAsync(`audit.${addonId}.last_event`, {
                type: "state",
                common: {
                    name: `Last audit (${addonId})`,
                    type: "string",
                    role: "json",
                    read: true,
                    write: false,
                },
                native: {},
            });
            await this.setStateAsync(`audit.${addonId}.last_event`, {
                val: JSON.stringify(event),
                ack: true,
            });
        }
    }
}
if (module !== undefined && module.parent) {
    module.exports = (options) => new Ems(options);
}
else {
    new Ems();
}
