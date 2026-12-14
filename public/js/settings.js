const ALERT_SETTINGS_STORAGE_KEY = 'ksh-quake-alert-settings-v1';
const alertSettings = { soundEnabled: false };

try {
    const stored = JSON.parse(localStorage.getItem(ALERT_SETTINGS_STORAGE_KEY));
    if (typeof stored?.soundEnabled === 'boolean') {
        alertSettings.soundEnabled = stored.soundEnabled;
    }
} catch (error) {
    console.warn('저장된 알림음 설정을 읽지 못했습니다.', error);
}

isSoundEnabled = alertSettings.soundEnabled;

function saveAlertSettings() {
    try {
        localStorage.setItem(ALERT_SETTINGS_STORAGE_KEY, JSON.stringify(alertSettings));
    } catch (error) {
        console.warn('알림음 설정을 브라우저에 저장하지 못했습니다.', error);
    }
}

// 알림(토스트+소리)은 알림이 켜져 있고, 선택한 필터에 맞고, 방금 발생했으며, 아직 알린 적 없는 지진만 보낸다.
const NOTIFY_MAX_AGE_MS = 30 * 60 * 1000;
const notifiedReportIds = new Set();

function shouldNotifyEarthquake(eq) {
    if (!eq) return false;
    const time = eq.time instanceof Date ? eq.time.getTime() : Number(eq.time);
    if (!Number.isFinite(time) || Date.now() - time > NOTIFY_MAX_AGE_MS) return false;
    // 알림이 꺼져 있거나 필터에 걸려도 "본 지진"으로 기록해, 나중에 켰을 때 옛 지진이 한꺼번에 울리지 않게 한다.
    const ids = [eq.id, ...(Array.isArray(eq.reports) ? eq.reports.map(report => report.id) : [])].filter(Boolean);
    const alreadyNotified = ids.some(id => notifiedReportIds.has(id));
    ids.forEach(id => notifiedReportIds.add(id));
    if (notifiedReportIds.size > 500) notifiedReportIds.delete(notifiedReportIds.values().next().value);
    if (alreadyNotified || !isSoundEnabled) return false;
    return typeof matchesSelectedFilters !== 'function' || matchesSelectedFilters(eq);
}
