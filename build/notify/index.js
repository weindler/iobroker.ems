"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TELEGRAM_MAX_CHARS = exports.PUSHOVER_MAX_CHARS = exports.NOTIFY_LAST_MESSAGE = exports.NOTIFY_STATE_JSON = void 0;
exports.notifyConfigFromAdapter = notifyConfigFromAdapter;
exports.readNotifySnapshot = readNotifySnapshot;
exports.pushPayload = pushPayload;
exports.sendPush = sendPush;
exports.tickNotify = tickNotify;
exports.sendNotifyTest = sendNotifyTest;
const rules_1 = require("./rules");
exports.NOTIFY_STATE_JSON = "notify.state_json";
exports.NOTIFY_LAST_MESSAGE = "notify.last_message_de";
function bool(v, def) {
    if (typeof v === "boolean")
        return v;
    if (v === "true")
        return true;
    if (v === "false")
        return false;
    return def;
}
function str(v, def) {
    return typeof v === "string" && v.trim() !== "" ? v.trim() : def;
}
function num(v, def, min, max) {
    const n = typeof v === "number" ? v : parseFloat(String(v ?? ""));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}
function notifyConfigFromAdapter(config) {
    const c = config && typeof config === "object" ? config : {};
    return {
        enabled: bool(c.notify_enabled, false),
        instance: str(c.notify_instance, "pushover.0"),
        timezone: str(c.intent_timezone, "Europe/Berlin"),
        quietEnabled: bool(c.notify_quiet_enabled, true),
        quietFrom: str(c.notify_quiet_from, "22:00"),
        quietTo: str(c.notify_quiet_to, "07:00"),
        dailyEnabled: bool(c.notify_daily_enabled, true),
        dailyTime: str(c.notify_daily_time, "07:30"),
        batteryLowEnabled: bool(c.notify_battery_low_enabled, true),
        batteryLowPct: num(c.notify_battery_low_pct, 20, 5, 60),
        carEnabled: bool(c.notify_car_enabled, true),
        alertsEnabled: bool(c.notify_alerts_enabled, true),
        carTipEnabled: bool(c.notify_car_tip_enabled, true),
        carTipTime: str(c.notify_car_tip_time, "18:00"),
    };
}
async function readVal(host, id) {
    try {
        return (await host.getStateAsync(id))?.val;
    }
    catch {
        return undefined;
    }
}
const asNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const asBool = (v) => (typeof v === "boolean" ? v : v === 1 ? true : v === 0 ? false : null);
async function readNotifySnapshot(host) {
    const [pvToday, pvTomorrow, soc, minSoc, price, plan, conn, chg, carSoc, lim, fault, faultReason, health, plain, advice, remaining, reportRaw, safetySummary] = await Promise.all([
        readVal(host, "learning.pv_bias.expected_today_kwh"),
        readVal(host, "learning.pv_bias.corrected_tomorrow_kwh"),
        readVal(host, "live.battery.soc_pct"),
        readVal(host, "addons.battery.limits.hardware_min_soc_pct"),
        readVal(host, "live.price.now_ct_per_kwh"),
        readVal(host, "operator.plan.battery_strategy_de"),
        readVal(host, "addons.wallbox.status.evcc.connected"),
        readVal(host, "addons.wallbox.status.evcc.charging"),
        readVal(host, "addons.wallbox.status.evcc.vehicle_soc_pct"),
        readVal(host, "addons.wallbox.status.evcc.effective_limit_soc_pct"),
        readVal(host, "addons.wallbox.runtime.fault_active"),
        readVal(host, "addons.wallbox.runtime.reason_de"),
        readVal(host, "system.health"),
        readVal(host, "operator.plain_text_de"),
        readVal(host, "operator.car_advice_json"),
        readVal(host, "addons.wallbox.status.evcc.charge_remaining_energy_kwh"),
        readVal(host, "statistics.report_json"),
        readVal(host, "execution.safety.summary_de"),
    ]);
    let report = null;
    if (typeof reportRaw === "string" && reportRaw.startsWith("{")) {
        try {
            const r = JSON.parse(reportRaw);
            report = r && typeof r.yesterdayKey === "string" && r.ev && r.home ? r : null;
        }
        catch {
            report = null;
        }
    }
    let carAdvice = null;
    if (typeof advice === "string" && advice.startsWith("{")) {
        try {
            const a = JSON.parse(advice);
            const fresh = typeof a.at === "string" && Date.now() - Date.parse(a.at) < 3 * 3_600_000;
            if (fresh) {
                carAdvice = {
                    recommend: a.recommend === true,
                    textDe: typeof a.textDe === "string" ? a.textDe : "",
                    windowStartIso: typeof a.windowStart === "string" ? a.windowStart : null,
                    windowEndIso: typeof a.windowEnd === "string" ? a.windowEnd : null,
                    windowAvgCt: typeof a.windowAvgCt === "number" ? a.windowAvgCt : null,
                };
            }
        }
        catch {
            carAdvice = null;
        }
    }
    return {
        pvTodayKwh: asNum(pvToday),
        pvTomorrowKwh: asNum(pvTomorrow),
        batterySocPct: asNum(soc),
        batteryMinSocPct: asNum(minSoc),
        priceNowCt: asNum(price),
        batteryPlanDe: typeof plan === "string" ? plan : "",
        carConnected: asBool(conn),
        carCharging: asBool(chg),
        carSocPct: asNum(carSoc),
        carLimitPct: asNum(lim),
        wallboxFaultActive: asBool(fault) === true,
        wallboxFaultReasonDe: typeof faultReason === "string" ? faultReason : "",
        health: typeof health === "string" ? health : "",
        healthDetailDe: (() => {
            const m = typeof safetySummary === "string" ? /Fehlend\/leer:[^]*$/.exec(safetySummary) : null;
            return m ? m[0].slice(0, 200) : "";
        })(),
        plainTextDe: typeof plain === "string" ? plain : "",
        carAdvice,
        carRemainingKwh: asNum(remaining),
        report,
    };
}
async function loadMemory(host) {
    const raw = await readVal(host, exports.NOTIFY_STATE_JSON);
    if (typeof raw !== "string" || raw === "" || raw === "{}")
        return (0, rules_1.emptyMemory)();
    try {
        const p = JSON.parse(raw);
        return {
            lastDailyDateKey: typeof p.lastDailyDateKey === "string" ? p.lastDailyDateKey : "",
            batteryLowArmed: p.batteryLowArmed !== false,
            prevCarCharging: typeof p.prevCarCharging === "boolean" ? p.prevCarCharging : null,
            lastAlertAtMs: p.lastAlertAtMs && typeof p.lastAlertAtMs === "object" ? p.lastAlertAtMs : {},
            lastCarTipDateKey: typeof p.lastCarTipDateKey === "string" ? p.lastCarTipDateKey : "",
            healthBadSinceMs: typeof p.healthBadSinceMs === "number" ? p.healthBadSinceMs : null,
        };
    }
    catch {
        return (0, rules_1.emptyMemory)();
    }
}
function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
/** Pushover erlaubt 1024 Zeichen je Nachricht. */
exports.PUSHOVER_MAX_CHARS = 1024;
/** Telegram erlaubt 4096 Zeichen je Nachricht. */
exports.TELEGRAM_MAX_CHARS = 4096;
/** Nachricht im Format der Ziel-Instanz: Telegram erwartet `text`, Pushover `message`/`title`. */
function pushPayload(instance, m) {
    if (/^telegram\./i.test(instance.trim())) {
        let text = `<b>${escapeHtml(m.title)}</b>\n${escapeHtml(m.message)}`;
        if (text.length > exports.TELEGRAM_MAX_CHARS)
            text = `${text.slice(0, exports.TELEGRAM_MAX_CHARS - 1)}…`;
        return { text, parse_mode: "HTML", disable_notification: m.priority < 0 };
    }
    const message = m.message.length > exports.PUSHOVER_MAX_CHARS ? `${m.message.slice(0, exports.PUSHOVER_MAX_CHARS - 1)}…` : m.message;
    return { message, title: m.title, priority: m.priority };
}
async function sendPush(host, instance, m) {
    if (!host.sendTo)
        throw new Error("sendTo nicht verfügbar");
    host.sendTo(instance, pushPayload(instance, m));
}
let lastSendErrorLogMs = 0;
/** Wird vom EMS-Tick (alle 60 s) aufgerufen. Sendet höchstens die fälligen Meldungen. */
async function tickNotify(host, nowMs = Date.now()) {
    const cfg = notifyConfigFromAdapter(host.config);
    if (!cfg.enabled)
        return;
    const [snap, mem] = await Promise.all([readNotifySnapshot(host), loadMemory(host)]);
    const result = (0, rules_1.evaluateNotifications)(snap, cfg, mem, nowMs);
    for (const m of result.messages) {
        try {
            await sendPush(host, cfg.instance, m);
            const hm = new Date(nowMs).toLocaleTimeString("de-DE", { timeZone: cfg.timezone, hour: "2-digit", minute: "2-digit" });
            await host.setStateAsync(exports.NOTIFY_LAST_MESSAGE, { val: `${hm} · ${m.title}: ${m.message.split("\n")[0]}`, ack: true });
        }
        catch (e) {
            if (nowMs - lastSendErrorLogMs > 3_600_000) {
                lastSendErrorLogMs = nowMs;
                host.log.warn(`Push-Nachricht an ${cfg.instance} fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
    }
    await host.setStateAsync(exports.NOTIFY_STATE_JSON, { val: JSON.stringify(result.memory), ack: true });
}
/** Testknopf im Admin. */
async function sendNotifyTest(host) {
    const cfg = notifyConfigFromAdapter(host.config);
    try {
        await sendPush(host, cfg.instance, {
            title: "EMS · Test",
            message: "Die Verbindung zu den Push-Nachrichten funktioniert.",
            priority: 0,
        });
        return { ok: true, text: `Testnachricht an ${cfg.instance} übergeben. Kommt nichts an, den Adapter (Pushover/Telegram) prüfen.` };
    }
    catch (e) {
        return { ok: false, text: `Senden an ${cfg.instance} fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}` };
    }
}
