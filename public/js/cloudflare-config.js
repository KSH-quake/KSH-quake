// Cloudflare Worker is the earthquake API. The station layer is intentionally
// separate and connects from the browser directly to jpkreq.
window.KSH_API_BASE_URL = window.KSH_API_BASE_URL || 'https://ksh-quake-api.jaikon-kimi.workers.dev';
window.KSH_USE_CLOUDFLARE_EARTHQUAKES = true;
