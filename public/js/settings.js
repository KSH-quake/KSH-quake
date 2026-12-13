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

function shouldNotifyEarthquake() {
    return true;
}
