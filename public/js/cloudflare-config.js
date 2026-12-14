// Cloudflare Worker is the earthquake API. The station layer is intentionally
// separate and connects from the browser directly to jpkreq.
window.KSH_API_BASE_URL = window.KSH_API_BASE_URL || 'https://ksh-quake-api.jaikon-kimi.workers.dev';
window.KSH_USE_CLOUDFLARE_EARTHQUAKES = true;
// 멕시코 SSN 카탈로그 CSV 주소. 비워 두면 SSN을 받지 않는다. {start}, {end}(YYYY-MM-DD)를 쓸 수 있다.
window.KSH_SSN_CSV_URL = window.KSH_SSN_CSV_URL || '';
