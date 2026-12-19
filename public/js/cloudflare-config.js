// 기본은 직접 수신이다(Cloudflare를 쓰지 않는다). Worker 중계가 필요하면 주소 뒤에 ?cloudflare=1 을 붙이거나
// 콘솔에서 localStorage.setItem('ksh-use-cloudflare', '1') 를 실행한다. 끄려면 ?cloudflare=0.
(function () {
    let enabled = false;
    try {
        const param = new URLSearchParams(window.location.search).get('cloudflare');
        if (param === '1') localStorage.setItem('ksh-use-cloudflare', '1');
        if (param === '0') localStorage.removeItem('ksh-use-cloudflare');
        enabled = localStorage.getItem('ksh-use-cloudflare') === '1';
    } catch (error) {
        enabled = false;
    }
    window.KSH_API_BASE_URL = enabled
        ? (window.KSH_API_BASE_URL || 'https://ksh-quake-api.jaikon-kimi.workers.dev')
        : '';
    window.KSH_USE_CLOUDFLARE_EARTHQUAKES = enabled;
    // 멕시코 SSN 카탈로그 페이지 주소. 비워 두면 공식 기본 주소를 쓴다.
    window.KSH_SSN_PAGE_URL = window.KSH_SSN_PAGE_URL || '';
})();
