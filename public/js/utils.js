    // Shared HTML escaper. Every string that originates from an external
    // agency feed (place names, source codes, station names...) must pass
    // through this before being interpolated into innerHTML.
    function escapeHtml(value) {
        return String(value ?? '').replace(/[&<>'"]/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
        }[character]));
    }

    // 그 지진이 난 나라의 기관 발표를 제목(대표 발표)으로 쓴다. 해당 기관의 보고가 있을 때만 적용한다.
    // 위 칸부터 순서대로 보고, 진앙이 상자 안이고 그 기관 보고가 있으면 그 기관을 쓴다. [남, 북, 서, 동]
    const HOME_AGENCY_AREAS = [
        ['CWA', [21.5, 26.6, 118.0, 123.0]],
        ['KMA', [32.5, 39.5, 123.5, 132.0]],
        ['JMA', [20.0, 47.0, 122.0, 155.0]],
        ['CENC', [15.0, 54.0, 73.0, 135.5]],
        ['PHIVOLCS', [4.5, 21.5, 116.0, 127.0]],
        ['BMKG', [-11.5, 6.5, 95.0, 141.5]],
        ['GEONET', [-48.0, -33.0, 165.0, 179.5]],
        ['NOA', [34.0, 42.0, 19.0, 30.0]],
        ['IPMA', [30.0, 43.0, -32.0, -6.0]],
        ['IGP', [-18.5, 0.0, -81.5, -68.5]],
        ['CSN', [-56.0, -17.5, -76.0, -66.0]],
        ['SGC', [-4.5, 13.5, -79.5, -66.5]],
        ['CNRST', [27.0, 36.0, -13.5, -1.0]],
        ['CRAAG', [19.0, 37.5, -8.7, 12.0]],
        ['INMT', [30.0, 37.6, 7.5, 11.7]],
        ['NRIAG', [22.0, 31.8, 24.5, 36.9]],
        ['SASN', [-35.0, -22.0, 16.0, 33.0]],
        ['IOGA', [-26.0, -11.5, 43.0, 51.0]],
        ['DJI', [10.9, 12.8, 41.7, 43.5]],
        ['INGV', [35.5, 47.5, 6.5, 19.0]],
        ['AFAD', [35.5, 42.5, 25.5, 45.0]],
        ['NRCAN', [41.5, 83.0, -141.0, -52.0]],
        ['GA', [-44.0, -10.0, 112.0, 154.0]]
    ];

    function homeAgencyFor(event) {
        const sources = Array.isArray(event && event.sources) ? event.sources : [];
        const lat = Number(event && event.lat);
        const lng = Number(event && event.lng);
        if (!sources.length || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        const hit = HOME_AGENCY_AREAS.find(([code, [south, north, west, east]]) =>
            sources.includes(code) && lat >= south && lat <= north && lng >= west && lng <= east);
        return hit ? hit[0] : null;
    }

    // 목록·지도·알림에 보이는 대표 발표를 정한다. Cloudflare 모드와 직접 수신 모드가 같은 함수를 쓴다.
    // 1순위 그 나라 기관, 2순위 선택한 필터의 기관 중 가장 최근 발표, 그 외는 그대로.
    function presentEvent(event, selectedSources = []) {
        const reports = Array.isArray(event && event.reports) ? event.reports : [];
        const home = homeAgencyFor(event);
        let primary = home ? reports.find(report => report.source === home) : null;
        if (!primary && selectedSources.length) {
            primary = reports.filter(report => selectedSources.includes(report.source))
                .sort((left, right) => right.time - left.time)[0];
        }
        if (!primary) return event;
        return { ...event, ...primary, eventKey: event.eventKey, sources: event.sources, reports: event.reports, homeAgency: home };
    }

    function getHistoryLimitDateString(days = 7) {
        const d = new Date();
        d.setDate(d.getDate() - days);
        return d.toISOString().split('T')[0];
    }


    // 단어 경계를 지켜 바꾸는 외국어 지명·용어(스페인어·포르투갈어·튀르키예어·그리스/캐나다 영어 표기).
    // 아래 사전의 부분 일치 방식은 짧은 단어를 망가뜨릴 수 있어, 라틴 문자 용어는 이 표로 먼저 바꾼다.
    const MEXICO_STATES = {
        AGS: '아과스칼리엔테스', BC: '바하칼리포르니아', BCS: '바하칼리포르니아수르', CAMP: '캄페체', CHIS: '치아파스',
        CHIH: '치와와', COAH: '코아우일라', COL: '콜리마', DGO: '두랑고', GTO: '과나후아토', GRO: '게레로', HGO: '이달고',
        JAL: '할리스코', MEX: '멕시코주', MICH: '미초아칸', MOR: '모렐로스', NAY: '나야리트', NL: '누에보레온',
        OAX: '와하카', PUE: '푸에블라', QRO: '케레타로', QROO: '킨타나로오', SLP: '산루이스포토시', SIN: '시날로아',
        SON: '소노라', TAB: '타바스코', TAMPS: '타마울리파스', TLAX: '틀락스칼라', VER: '베라크루스', YUC: '유카탄',
        ZAC: '사카테카스', CDMX: '멕시코시티'
    };
    const SPANISH_DIRECTIONS = {
        NORTE: '북쪽', SUR: '남쪽', ESTE: '동쪽', OESTE: '서쪽', NORESTE: '북동쪽', NOROESTE: '북서쪽', SURESTE: '남동쪽', SUROESTE: '남서쪽',
        N: '북쪽', S: '남쪽', E: '동쪽', O: '서쪽', NE: '북동쪽', NO: '북서쪽', SE: '남동쪽', SO: '남서쪽'
    };
    const LATIN_TERMS = {
        // 멕시코·스페인어권
        'frente a las costas de': '앞바다', 'golfo de california': '캘리포니아만', 'golfo de méxico': '멕시코만', 'golfo de mexico': '멕시코만',
        'océano pacífico': '태평양', 'oceano pacifico': '태평양', 'trinchera mesoamericana': '중앙아메리카 해구', 'mar caribe': '카리브해',
        'baja california sur': '바하칼리포르니아수르', 'baja california': '바하칼리포르니아', 'ciudad de méxico': '멕시코시티',
        'perú': '페루', 'arequipa': '아레키파', 'lima': '리마', 'tacna': '타크나', 'moquegua': '모케과', 'ica': '이카', 'cusco': '쿠스코', 'ayacucho': '아야쿠초', 'valparaíso': '발파라이소', 'valparaiso': '발파라이소', 'antofagasta': '안토파가스타', 'coquimbo': '코킴보', 'atacama': '아타카마', 'tarapacá': '타라파카', 'santiago': '산티아고', 'bogotá': '보고타', 'santander': '산탄데르', 'nariño': '나리뇨', 'cauca': '카우카', 'chocó': '초코',
        'tehran': '테헤란', 'khorasan': '호라산', 'kerman': '케르만', 'kermanshah': '케르만샤', 'fars': '파르스', 'khuzestan': '쿠제스탄', 'bushehr': '부셰르', 'hormozgan': '호르모즈간',
        'sistan and baluchestan': '시스탄발루체스탄', 'sistan': '시스탄', 'azarbaijan': '아제르바이잔', 'golestan': '골레스탄', 'mazandaran': '마잔다란', 'semnan': '셈난',
        'yazd': '야즈드', 'isfahan': '이스파한', 'esfahan': '이스파한', 'tabriz': '타브리즈', 'mashhad': '마샤드', 'shiraz': '시라즈', 'persian gulf': '페르시아만',
        'gulf of oman': '오만만', 'caspian sea': '카스피해', 'iraq': '이라크', 'turkmenistan': '투르크메니스탄', 'pakistan': '파키스탄',
        'guatemala': '과테말라', 'el salvador': '엘살바도르', 'honduras': '온두라스', 'nicaragua': '니카라과', 'costa rica': '코스타리카', 'panamá': '파나마',
        'costa': '해안', 'golfo': '만', 'sierra': '산악',
        // 포르투갈(IPMA)
        'açores': '아조레스', 'acores': '아조레스', 'madeira': '마데이라', 'continente': '포르투갈 본토', 'algarve': '알가르브', 'lisboa': '리스본',
        'golfo de cadiz': '카디스만', 'golfo de cádiz': '카디스만', 'banco de gorringe': '고링게 해산', 'dorsal média-atlântica': '대서양 중앙해령',
        'oceano atlântico': '대서양', 'atlântico': '대서양', 'portugal': '포르투갈', 'espanha': '스페인', 'marrocos': '모로코', 'argélia': '알제리',
        // 그리스(NOA)
        'dodecanese islands': '도데카니사 제도', 'dodecanese': '도데카니사', 'ionian islands': '이오니아 제도', 'ionian sea': '이오니아해',
        'aegean sea': '에게해', 'crete': '크레타', 'cyclades': '키클라데스', 'peloponnese': '펠로폰네소스', 'athens': '아테네',
        'thessaly': '테살리아', 'macedonia': '마케도니아', 'epirus': '에피루스', 'albania': '알바니아', 'bulgaria': '불가리아', 'north macedonia': '북마케도니아',
        'central mediterranean sea': '지중해 중부', 'eastern mediterranean sea': '지중해 동부', 'greece': '그리스',
        // 캐나다(NRCan)
        'british columbia': '브리티시컬럼비아', 'alberta': '앨버타', 'saskatchewan': '서스캐처원', 'manitoba': '매니토바', 'ontario': '온타리오',
        'quebec': '퀘벡', 'québec': '퀘벡', 'new brunswick': '뉴브런즈윅', 'nova scotia': '노바스코샤', 'newfoundland and labrador': '뉴펀들랜드래브라도',
        'newfoundland': '뉴펀들랜드', 'yukon': '유콘', 'northwest territories': '노스웨스트 준주', 'nunavut': '누나부트', 'baffin island': '배핀섬',
        'vancouver island': '밴쿠버섬', 'haida gwaii': '하이다과이', 'queen charlotte islands': '퀸샬럿 제도', 'juan de fuca': '후안데푸카', 'canada': '캐나다',
        'offshore': '앞바다',
        // 미국 주(USGS 등)
        'oklahoma': '오클라호마', 'kansas': '캔자스', 'oregon': '오리건', 'washington': '워싱턴', 'utah': '유타', 'idaho': '아이다호', 'montana': '몬태나',
        'wyoming': '와이오밍', 'puerto rico': '푸에르토리코', 'new mexico': '뉴멕시코', 'arizona': '애리조나', 'colorado': '콜로라도', 'tennessee': '테네시',
        'missouri': '미주리', 'arkansas': '아칸소', 'virgin islands': '버진아일랜드',
        // 튀르키예(AFAD)
        'akdeniz': '지중해', 'ege denizi': '에게해', 'karadeniz': '흑해', 'marmara denizi': '마르마라해', 'türkiye': '튀르키예', 'turkiye': '튀르키예',
        'adana': '아다나', 'adıyaman': '아드야만', 'afyonkarahisar': '아피온카라히사르', 'ağrı': '아르', 'aksaray': '악사라이', 'amasya': '아마시아',
        'ankara': '앙카라', 'antalya': '안탈리아', 'ardahan': '아르다한', 'artvin': '아르트빈', 'aydın': '아이든', 'balıkesir': '발르케시르',
        'bartın': '바르튼', 'batman': '바트만', 'bayburt': '바이부르트', 'bilecik': '빌레지크', 'bingöl': '빙괼', 'bitlis': '비틀리스',
        'bolu': '볼루', 'burdur': '부르두르', 'bursa': '부르사', 'çanakkale': '차나칼레', 'çankırı': '찬크르', 'çorum': '초룸',
        'denizli': '데니즐리', 'diyarbakır': '디야르바크르', 'düzce': '뒤즈제', 'edirne': '에디르네', 'elazığ': '엘라즈', 'erzincan': '에르진잔',
        'erzurum': '에르주룸', 'eskişehir': '에스키셰히르', 'gaziantep': '가지안테프', 'giresun': '기레순', 'gümüşhane': '귀뮈스하네', 'hakkari': '하카리',
        'hatay': '하타이', 'iğdır': '으드르', 'isparta': '이스파르타', 'istanbul': '이스탄불', 'i̇stanbul': '이스탄불', 'izmir': '이즈미르', 'i̇zmir': '이즈미르',
        'kahramanmaraş': '카흐라만마라시', 'karabük': '카라뷔크', 'karaman': '카라만', 'kars': '카르스', 'kastamonu': '카스타모누', 'kayseri': '카이세리',
        'kırıkkale': '크르크칼레', 'kırklareli': '크르클라렐리', 'kırşehir': '크르셰히르', 'kilis': '킬리스', 'kocaeli': '코자엘리', 'konya': '코니아',
        'kütahya': '퀴타햐', 'malatya': '말라티아', 'manisa': '마니사', 'mardin': '마르딘', 'mersin': '메르신', 'muğla': '무을라', 'muş': '무슈',
        'nevşehir': '네브셰히르', 'niğde': '니으데', 'ordu': '오르두', 'osmaniye': '오스마니예', 'rize': '리제', 'sakarya': '사카리아', 'samsun': '삼순',
        'siirt': '시이르트', 'sinop': '시노프', 'sivas': '시바스', 'şanlıurfa': '샨르우르파', 'şırnak': '쉬르나크', 'tekirdağ': '테키르다으',
        'tokat': '토카트', 'trabzon': '트라브존', 'tunceli': '툰젤리', 'uşak': '우샤크', 'yalova': '얄로바', 'yozgat': '요즈가트', 'zonguldak': '존굴닥'
    };
    const LATIN_TERM_KEYS = Object.keys(LATIN_TERMS).sort((left, right) => right.length - left.length);
    const LATIN_TERM_PATTERN = LATIN_TERM_KEYS.length
        ? new RegExp(`(?<![\\p{L}\\p{N}])(${LATIN_TERM_KEYS.map(key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'giu')
        : null;

    function translateLatinTerms(text) {
        return text.replace(LATIN_TERM_PATTERN, match => LATIN_TERMS[match.toLowerCase()] || match);
    }

    // SSN 표기: "27 km al SUROESTE de PINOTEPA NACIONAL, OAX" -> "PINOTEPA NACIONAL(와하카) 기준 남서쪽 27km 지점"
    function translateSpanishDistance(text) {
        const match = /^(\d+(?:\.\d+)?)\s*km\s+al\s+([A-Za-zÁÉÍÓÚáéíóú]+)\s+de\s+(.+)$/i.exec(text);
        if (!match) return text;
        const direction = SPANISH_DIRECTIONS[match[2].toUpperCase()];
        if (!direction) return text;
        let place = match[3].trim();
        const state = /^(.*?),\s*([A-Za-z]{1,5})\.?$/.exec(place);
        if (state && MEXICO_STATES[state[2].toUpperCase()]) place = `${state[1].trim()}(${MEXICO_STATES[state[2].toUpperCase()]})`;
        return `${place} 기준 ${direction} ${match[1]}km 지점`;
    }

    // 100% 수동 번역 사전
    function translateRegion(text) {
        if (!text) return "";
        let koText = translateSpanishDistance(String(text).trim().replace(/[０-９]/g, digit => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0)));

        const dirMap = {
            "N": "북쪽", "S": "남쪽", "E": "동쪽", "W": "서쪽", "NE": "북동쪽", "NW": "북서쪽", "SE": "남동쪽", "SW": "남서쪽",
            "NNE": "북북동쪽", "NNW": "북북서쪽", "SSE": "남남동쪽", "SSW": "남남서쪽", "ENE": "동북동쪽", "WNW": "서북서쪽", "ESE": "동남동쪽", "WSW": "서남서쪽"
        };
        
        koText = koText.replace(/(\d+(?:\.\d+)?) km ([A-Z]{1,3}) of (.*)/i, (match, dist, dir, place) => {
            const koDir = dirMap[dir.toUpperCase()] || dir; return `${place} 기준 ${koDir} ${dist}km 해역/지점`;
        });

        koText = koText.replace(
            /^(\d+(?:\.\d+)?)\s*km\s+([NS])\s+(\d+)\s*°\s*([EW])\s+of\s+(.+)/i,
            (_, dist, latHemi, bearingDeg, lonHemi, place) => {
                const ns = latHemi.toUpperCase() === "N" ? "북" : "남";
                const ew = lonHemi.toUpperCase() === "E" ? "동" : "서";
                return `${place.trim()} 기준 ${ns}${bearingDeg}° ${ew}쪽 ${dist}km 해역/지점`;
            }
        );
        
        const dictionary = {
            "south korea": "대한민국", "north korea": "북한", "taiwan region": "대만", "taiwan": "대만", "japan": "일본", 
            "china": "중국", "russia": "러시아", "philippines": "필리핀", "indonesia": "인도네시아", "united states": "미국", 
            "alaska": "알래스카", "hawaii": "하와이", "california": "캘리포니아", "texas": "텍사스", "nevada": "네바다",
            "chile": "칠레", "mexico": "멕시코", "peru": "페루", "argentina": "아르헨티나", "colombia": "콜롬비아",
            "new zealand": "뉴질랜드", "australia": "호주", "papua new guinea": "파푸아뉴기니", "fiji": "피지", "vanuatu": "바누아투",
            "turkey": "튀르키예", "greece": "그리스", "italy": "이탈리아", "france": "프랑스", "spain": "스페인", "iran": "이란",
            "india": "인도", "pakistan": "파키스탄", "afghanistan": "아프가니스탄", "nepal": "네팔", "myanmar": "미얀마",
            
            "kermadec islands": "케르마데크 제도", "kermadec": "케르마데크", "kuril islands": "쿠릴 열도", "aleutian islands": "알류샨 열도",
            "marianas": "마리아나 제도", "mariana islands": "마리아나 제도", "solomon islands": "솔로몬 제도", "tonga": "통가",
            "pacific ocean": "태평양", "atlantic ocean": "대서양", "indian ocean": "인도양", "mediterranean sea": "지중해",
            "sea of japan": "동해", "philippine sea": "필리핀해", "caribbean sea": "카리브해", "bering sea": "베링해",
            "sea of okhotsk": "오호츠크해", "gulf of alaska": "알래스카만", "gulf of mexico": "멕시코만", "arabian sea": "아라비아해",
            
            "北海道":"홋카이도 ", "青森県":"아오모리현 ", "岩手県":"이와테현 ", "宮城県":"미야기현 ", "秋田県":"아키타현 ", "山形県":"야마가타현 ", "福島県":"후쿠시마현 ",
            "茨城県":"이바라키현 ", "栃木県":"도치기현 ", "群馬県":"군마현 ", "埼玉県":"사이타마현 ", "千葉県":"지바현 ", "東京都":"도쿄도 ", "神奈川県":"가나가와현 ",
            "新潟県":"니가타현 ", "富山県":"도야마현 ", "石川県":"이시카와현 ", "福井県":"후쿠이현 ", "山梨県":"야마나시현 ", "長野県":"나가노현 ", "岐阜県":"기후현 ",
            "静岡県":"시즈오카현 ", "愛知県":"아이치현 ", "三重県":"미에현 ", "滋賀県":"시가현 ", "京都府":"교토부 ", "大阪府":"오사카부 ", "兵庫県":"효고현 ",
            "奈良県":"나라현 ", "和歌山県":"와카야마현 ", "鳥取県":"돗토리현 ", "島根県":"시마네현 ", "岡山県":"오카야마현 ", "広島県":"히로시마현 ", "山口県":"야마구치현 ",
            "徳島県":"도쿠시마현 ", "香川県":"가가와현 ", "愛媛県":"에히메현 ", "高知県":"고치현 ", "福岡県":"후쿠오카현 ", "佐賀県":"사가현 ", "長崎県":"나가사키현 ",
            "熊本県":"구마모토현 ", "大分県":"오이타현 ", "宮崎県":"미야자키현 ", "鹿児島県":"가고시마현 ", "沖縄県":"오키나와현 ",
            
            "津軽": "쓰가루", "宗谷": "소야", "釧路": "구시로", "阿蘇": "아소", "三陸": "산리쿠", "三八上北": "산파치 카미키타", 
            "日向灘": "휴가나다", "与那国島": "요나구니섬", "沖縄本島": "오키나와 본섬", "縄本島": "오키나와 본섬",
            "網走": "아바시리", "根室": "네무로", "胆振": "이부리", "日高": "히다카", "十勝": "도카치", "留萌": "루모이", 
            "石狩": "이시카리", "空知": "소라치", "後志": "시리베시", "渡島": "오시마", "檜山": "히야마", "上川": "가미카와", 
            "下北": "시모키타", "伊豆大島": "이즈오시마", "伊豆半島": "이즈반도", "能登半島": "노토반도", "薩摩半島": "사쓰마반도", 
            "大隅半島": "오스미반도", "紀伊水道": "기이스이도", "豊後水道": "분고스이도", "奄美大島": "아마미오시마", 
            "トカラ列島": "도카라 열도", "千島列島": "쿠릴 열도", "小笠原諸島": "오가사와라 제도", "八丈島": "하치조지마", 
            "父島": "치치지마", "硫黄島": "이오지마", "瀬戸内海": "세토내해",
            
            "hokkaido": "홋카이도", "honshu": "혼슈", "kyushu": "규슈", "shikoku": "시코쿠", "ryukyu islands": "류큐 열도",
            
            "台湾": "대만", "臺灣": "대만", "台湾海峡": "대만 해협", "台湾以东海域": "대만 동부 해역", "台湾附近海域": "대만 부근 해역",
            
            "内陸北部": " 내륙 북부", "内陸南部": " 내륙 남부", "内陸東部": " 내륙 동부", "内陸西部": " 내륙 서부",
            "北西部": " 북서부", "南西部": " 남서부", "北東部": " 북동부", "南東部": " 남동부",
            "北部": " 북부", "南部": " 남부", "東部": " 동부", "西部": " 서부", "中部": " 중부", "内陸": " 내륙",
            "与那国島近海": "요나구니섬 근해", "沖縄本島近海": "오키나와 본섬 근해", "台湾付近": "대만 부근",
            
            "off the coast of": "앞바다", "near the coast of": "해안 인근", "coast of": "해안", "near east": "동부 근해", "near": "인근",
            "south of": "남부", "north of": "북부", "east of": "동부", "west of": "서부", "central": "중부", "region": "지역",
            "islands": "제도", "island": "섬", "peninsula": "반도", "strait": "해협", "bay": "만", "gulf": "만",
            "northern": "북부", "southern": "남부", "eastern": "동부", "western": "서부",
            
            "北京": "베이징", "天津": "톈진", "上海": "상하이", "重庆": "충칭", "河北": "허베이", "山西": "산시(山西)", "辽宁": "랴오닝",
            "吉林": "지린", "黑龙江": "헤이룽장", "江苏": "장쑤", "浙江": "저장", "安徽": "안후이", "福建": "푸젠", "江西": "장시",
            "山东": "산둥", "河南": "허난", "湖北": "후베이", "湖南": "후난", "广东": "광둥", "海南": "하이난", "四川": "쓰촨",
            "贵州": "구이저우", "云南": "윈난", "陕西": "산시(陕西)", "甘肃": "간쑤", "青海": "칭하이", "内蒙古": "네이멍구",
            "广西": "광시", "西藏": "시짱(티베트)", "宁夏": "닝샤", "新疆": "신장 ", "香港": "홍콩", "澳门": "마카오",
            "壮族自治区": "좡족자치구", "回族自治区": "후이족자치구", "维吾尔自治区": "위구르자치구", "自治区": "자치구", "自治州": "자치주",
            "臺北市": "타이베이시", "台北市": "타이베이시", "新北市": "신베이시", "桃園市": "타오위안시", "桃园市": "타오위안시", "臺中市": "타이중시", "台中市": "타이중시",
            "臺南市": "타이난시", "台南市": "타이난시", "高雄市": "가오슝시", "基隆市": "지룽시", "新竹市": "신주시", "嘉義市": "자이시", "新竹縣": "신주현",
            "苗栗縣": "먀오리현", "彰化縣": "장화현", "南投縣": "난터우현", "雲林縣": "윈린현", "嘉義縣": "자이현", "屏東縣": "핑둥현",
            "宜蘭縣": "이란현", "花蓮縣": "화롄현", "臺東縣": "타이둥현", "台東縣": "타이둥현", "澎湖縣": "펑후현", "金門縣": "진먼현", "連江縣": "롄장현",
            "奥尻島": "오쿠시리섬", "利尻礼文": "리시리·레분", "北見": "기타미", "紋別": "몬베쓰", "沿岸": "연안", "庄内": "쇼나이", "最上": "모가미", "村山": "무라야마", "置賜": "오키타마", "中通り": "나카도리", "浜通り": "하마도리", "会津": "아이즈", "秩父": "지치부", "多摩": "다마", "神津島": "고즈시마", "新島": "니이지마", "三宅島": "미야케지마", "小笠原": "오가사와라", "上越": "조에쓰", "中越": "주에쓰", "下越": "가에쓰", "佐渡": "사도", "能登": "노토", "加賀": "가가", "嶺北": "레이호쿠", "嶺南": "레이난", "富士五湖": "후지고코", "飛騨": "히다", "美濃": "미노", "伊豆": "이즈", "淡路島": "아와지섬", "隠岐": "오키", "東予": "도요", "中予": "주요", "南予": "난요", "福岡": "후쿠오카", "北九州": "기타큐슈", "筑豊": "지쿠호", "筑後": "지쿠고", "島原": "시마바라", "対馬": "쓰시마", "壱岐": "이키", "五島": "고토", "熊本": "구마모토", "球磨": "구마", "天草": "아마쿠사", "芦北": "아시키타", "平野部": "평야부", "山沿い": "산간", "薩摩": "사쓰마", "大隅": "오스미", "十島村": "도시마촌", "甑島": "고시키지마", "種子島": "다네가시마", "屋久島": "야쿠시마", "奄美": "아마미", "本島": "본섬", "久米島": "구메지마", "大東島": "다이토제도", "宮古島": "미야코지마", "石垣島": "이시가키섬", "西表島": "이리오모테섬", "色丹島": "시코탄섬", "国後島": "구나시리섬", "択捉島": "에토로후섬", "うるま": "우루마", "金武町境界部地先の埋立地": "긴초 경계부 매립지", "中南部": " 중남부", "中北部": " 중북부", "中東部": " 중동부", "中西部": " 중서부", "中・西部": " 중·서부", "東部・富士五湖": " 동부·후지고코", "・": "·", "南南東方": " 남남동쪽", "南南西方": " 남남서쪽", "北北東方": " 북북동쪽", "北北西方": " 북북서쪽", "東北東方": " 동북동쪽", "東南東方": " 동남동쪽", "西北西方": " 서북서쪽", "西南西方": " 서남서쪽", "東北方": " 북동쪽", "東南方": " 남동쪽", "西北方": " 북서쪽", "西南方": " 남서쪽", "北方": " 북쪽", "南方": " 남쪽", "東方": " 동쪽", "西方": " 서쪽", "政府": " 청", "鄉公所": "향사무소", "公里": "km", "位於": "", "花蓮": "화롄", "秀林": "슈린", "壽豐": "서우펑", "吉安": "지안", "新城": "신청", "萬榮": "완룽", "卓溪": "줘시", "富里": "푸리", "玉里": "위리", "瑞穗": "루이수이", "豐濱": "펑빈", "光復": "광푸", "鳳林": "펑린", "克孜勒苏": "키질수", "乌恰": "우차", "海西": "하이시", "直辖": "직할", "白银": "바이인", "会宁": "후이닝", "济宁": "지닝", "邹城": "쩌우청", "唐山": "탕산", "路北": "루베이", "淄博": "쯔보", "高青": "가오칭", "阿克苏": "아커쑤", "沙雅": "사야", "库车": "쿠처", "巴音郭楞": "바인궈룽", "若羌": "뤄창", "和静": "허징", "固原": "구위안", "西吉": "시지", "那曲": "나취", "巴青": "바칭", "地区": "지구 ", "州": "주 ",
            "成都": "청두 ", "绵阳": "몐양 ", "德阳": "더양 ", "雅安": "야안 ", "阿坝": "아바 ", "甘孜": "간쯔 ", "凉山": "량산 ", "乐山": "러산 ", "宜宾": "이빈 ", "泸州": "루저우 ", "自贡": "쯔궁 ", "攀枝花": "판즈화 ", "昆明": "쿤밍 ", "大理": "다리 ", "丽江": "리장 ", "昭通": "자오퉁 ", "曲靖": "취징 ", "楚雄": "추슝 ", "保山": "바오산 ", "红河": "훙허 ", "西安": "시안 ", "兰州": "란저우 ", "天水": "톈수이 ", "陇南": "룽난 ", "定西": "딩시 ", "庆阳": "칭양 ", "酒泉": "주취안 ", "张掖": "장예 ", "武威": "우웨이 ", "西宁": "시닝 ", "玉树": "위수 ", "果洛": "궈뤄 ", "海北": "하이베이 ", "拉萨": "라싸 ", "日喀则": "르카쩌 ", "昌都": "창두 ", "林芝": "린즈 ", "山南": "산난 ", "乌鲁木齐": "우루무치 ", "喀什": "카스 ", "和田": "허톈 ", "伊犁": "이리 ", "塔城": "타청 ", "阿勒泰": "알타이 ", "哈密": "하미 ", "吐鲁番": "투루판 ", "昌吉": "창지 ", "博尔塔拉": "보얼타라 ", "克拉玛依": "카라마이 ", "呼和浩特": "후허하오터 ", "包头": "바오터우 ", "银川": "인촨 ", "太原": "타이위안 ", "郑州": "정저우 ", "武汉": "우한 ", "长沙": "창사 ", "南京": "난징 ", "杭州": "항저우 ", "广州": "광저우 ", "深圳": "선전 ", "福州": "푸저우 ", "厦门": "샤먼 ", "济南": "지난 ", "青岛": "칭다오 ", "沈阳": "선양 ", "大连": "다롄 ", "长春": "창춘 ", "哈尔滨": "하얼빈 ", "石家庄": "스자좡 ", "合肥": "허페이 ", "南昌": "난창 ", "南宁": "난닝 ", "海口": "하이커우 ", "贵阳": "구이양 ",
            "省": "성 ", "县": "현 ", "縣": "현 ", "区": "구 ", "區": "구 ", "乡": "향 ", "鄉": "향 ", "镇": "진 ", "鎮": "진 ", "市": "시 ",
            "海域": " 해역", "境内": " 지역", "交界": " 접경",
            "近海": " 근해", "付近": " 부근", "周辺": " 주변",
            "沖": " 앞바다", "湾": " 만", "海峡": " 해협", "地方": " 지방", "半島": " 반도", "列島": " 열도"
        };

        koText = translateLatinTerms(koText);

        const sortedKeys = Object.keys(dictionary).sort((a, b) => b.length - a.length);
        
        for (let key of sortedKeys) {
            // 영문 용어는 단어 단위로만 바꾼다("ALTAMIRANO" 속의 "iran"이 이란으로 바뀌는 것을 막는다).
            const pattern = /^[a-z ]+$/i.test(key) ? `(?<![A-Za-z])${key}(?![A-Za-z])` : key;
            koText = koText.replace(new RegExp(pattern, "ig"), dictionary[key]);
        }
        
        return koText.replace(/\s+/g, ' ').trim();
    }

    function getUnifiedScale(mag, intensityVal, source) {
        let levelClass = 1; let color = "#33b5e5";
        const scaleRef = mag;

        if (scaleRef >= 7.0) { levelClass = 7; color = "#880000"; }
        else if (scaleRef >= 6.0) { levelClass = 6; color = "#CC0000"; }
        else if (scaleRef >= 5.0) { levelClass = 5; color = "#ff4444"; }
        else if (scaleRef >= 4.0) { levelClass = 4; color = "#ff8800"; }
        else if (scaleRef >= 3.0) { levelClass = 3; color = "#ffbb33"; }
        else if (scaleRef >= 2.0) { levelClass = 2; color = "#00C851"; }

        let intensityText = "-";
        if (source === 'JMA' && intensityVal) {
            if (intensityVal >= 70) intensityText = "7"; else if (intensityVal >= 60) intensityText = "6강";
            else if (intensityVal >= 50) intensityText = "5강"; else if (intensityVal >= 40) intensityText = "4";
            else if (intensityVal >= 30) intensityText = "3"; else if (intensityVal >= 20) intensityText = "2";
            else if (intensityVal >= 10) intensityText = "1"; else intensityText = "0";
        }
        return { class: levelClass, color: color, intensityText: intensityText };
    }

    function getJmaMarkerColor(scale) {
        if (scale >= 70) return "#880e4f"; if (scale >= 60) return "#b71c1c";
        if (scale >= 55) return "#ff3d00"; if (scale >= 50) return "#ff9800";
        if (scale >= 45) return "#ffeb3b"; if (scale >= 40) return "#ffe082";
        if (scale >= 30) return "#0000ff"; if (scale >= 20) return "#03a9f4";
        if (scale >= 10) return "#ffffff"; return "transparent";
    }

    function getJmaScaleText(scale) {
        if (scale >= 70) return "7"; if (scale >= 60) return "6강"; if (scale >= 55) return "6약";
        if (scale >= 50) return "5강"; if (scale >= 45) return "5약"; if (scale >= 40) return "4";
        if (scale >= 30) return "3"; if (scale >= 20) return "2"; if (scale >= 10) return "1";
        return "0";
    }

    // 목록이 한도를 넘으면 기관마다 같은 몫을 먼저 채우고 남는 자리를 최신순으로 채운다.
    // Worker의 limitEventsAcrossSources와 같은 규칙이라 두 수신 모드의 목록이 같다.
    function limitEventsFairly(sourceEvents, limit = 600) {
        const keyOf = event => event.eventKey || event.id;
        const ordered = [...sourceEvents].sort((left, right) => right.time - left.time);
        const sources = [...new Set(ordered.flatMap(event => event.sources.map(source => source.toUpperCase())))];
        if (sources.length === 0) return ordered.slice(0, limit);

        const quota = Math.max(1, Math.floor(limit / sources.length));
        const selected = new Map();
        sources.forEach(source => {
            ordered.filter(event => event.sources.some(value => value.toUpperCase() === source))
                .slice(0, quota)
                .forEach(event => selected.set(keyOf(event), event));
        });
        ordered.forEach(event => {
            if (selected.size < limit) selected.set(keyOf(event), event);
        });
        return [...selected.values()].sort((left, right) => right.time - left.time).slice(0, limit);
    }

    function mergeEarthquakes(data) {
        const merged = [];
        const TIME_THRESHOLD = 3 * 60 * 1000;
        const DIST_THRESHOLD = 1.5;

        // The unified entry retains each agency's own announcement so the
        // record card can compare rather than flatten conflicting values.
        const toAgencyReport = eq => ({
            id: eq.id,
            source: eq.source,
            time: eq.time,
            place: eq.place,
            mag: eq.mag,
            depth: eq.depth,
            rawIntensity: eq.rawIntensity,
            lat: eq.lat,
            lng: eq.lng
        });

        data.forEach(eq => {
            let isMerged = false;
            for (let i = 0; i < merged.length; i++) {
                const mEq = merged[i];
                const timeDiff = Math.abs(eq.time.getTime() - mEq.time.getTime());
                const latDiff = Math.abs(eq.lat - mEq.lat);
                const lngDiff = Math.abs(eq.lng - mEq.lng);

                if (timeDiff <= TIME_THRESHOLD && latDiff <= DIST_THRESHOLD && lngDiff <= DIST_THRESHOLD) {
                    const reportIndex = mEq.reports.findIndex(report => report.source === eq.source);
                    if (reportIndex === -1) {
                        mEq.reports.push(toAgencyReport(eq));
                        mEq.sources.push(eq.source);
                    }
                    isMerged = true;
                    break;
                }
            }
            if (!isMerged) {
                eq.sources = [eq.source];
                eq.reports = [toAgencyReport(eq)];
                merged.push(eq);
            }
        });
        return merged;
    }
