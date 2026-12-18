# KSH QUAKE Cloudflare 백엔드

기존 KSH QUAKE 전용 수집 서버입니다. NYJ/NYJquake와는 관계없습니다.

이 백엔드는 하나의 Cloudflare Durable Object가 다음을 담당합니다.

1. 공개 지진 데이터 소스를 수집·중복 병합합니다.
2. 각 기관별 최신 지진을 최대 100건씩 수집하고, 시간순 병합 결과는 최대 600건까지 보냅니다.
3. WebSocket 연결 시 모든 기관의 수집이 끝난 병합 스냅샷을 한 번 보내고, 이후 새 지진만 WebSocket/SSE로 보냅니다.
4. 한국 `KS`/`OR` 및 일본 `BO` 지진계 데이터는 브라우저가 `jpkreq` WebSocket에서 직접 수신합니다.

## API 계약

| 경로 | 용도 |
| --- | --- |
| `GET /api/earthquakes?limit=600` | 기관별 최근 100건 이내를 시간순·기관 균형으로 병합한 최대 600건, `cursor`, 기관별 `sourceStatus` |
| `GET /api/earthquakes?limit=600&sources=USP,SCEDC` | 선택한 기관이 포함된 지진만 최대 600건 반환 |
| `GET /api/live` | WebSocket 업그레이드 후 전체 기관 수집 완료 스냅샷을 한 번 받고, 이후 새 지진을 실시간 수신 |
| `GET /api/stream?after={cursor}` | WebSocket 연결이 안 될 때 사용하는 SSE 대체 스트림 |
| `GET /api/stations/latest` | 현재 한국·일본 지진계 상태 |
| `GET /api/stations/history?from={ISO 시간}` | 사용 중단된 재생 API (`410`); 지진계는 브라우저에서 실시간 수신 |
| `GET /api/sources` | 이번 Durable Object 실행 중의 소스 상태 |
| `GET /health` | 동작 점검 |

수집 기관은 KMA, JMA, CWA(ExpTech 공개 API), CENC(Wolfx 공개 API), EMSC, USGS, INGV, IPGP, USP, GEONET, GFZ, NCEDC, SCEDC, NOA, GA, BGS, PHIVOLCS, BMKG, AFAD(튀르키예), NRCAN(캐나다), SSN(멕시코), IPMA(포르투갈), IGP(페루), CSN(칠레, api.xor.cl 중계), SGC(콜롬비아)입니다. IGP·CSN·SGC는 공개 주소를 확인하기 전에 넣어 둔 기관이라, 수신 상태 패널에서 실패로 나오면 주소를 확인해야 합니다.

## 배포 순서

1. Node.js 22 이상과 Cloudflare 계정을 준비합니다.

2. 이 폴더에서 의존성을 설치하고 타입 검사·테스트를 합니다. 저장소에 `pnpm-lock.yaml`이 있으므로 pnpm을 사용합니다(Node.js 22 이상에서 `corepack enable`로 활성화).

   ```bash
   cd cloudflare-backend
   corepack enable
   pnpm install --frozen-lockfile
   pnpm run check   # 타입 검사
   pnpm test        # 병합·제한 로직 단위 테스트
   ```

3. 처음에는 `ALLOWED_ORIGINS = "*"`로 설정되어 있어 로컬 파일과 배포된 페이지 모두 연결됩니다. 사이트 주소가 확정된 뒤에는 `wrangler.toml`의 값을 실제 KSH QUAKE 웹사이트 주소로 제한할 수 있습니다. 여러 주소는 쉼표로 구분합니다. 예:

   ```toml
   ALLOWED_ORIGINS = "https://quake.example.com,http://localhost:8787"
   ```

4. Cloudflare에 로그인하고 로컬에서 실행합니다.

   ```bash
   pnpm exec wrangler login
   pnpm run dev
   ```

   다른 터미널에서 아래처럼 확인합니다.

   ```bash
   curl http://localhost:8787/health
   curl "http://localhost:8787/api/earthquakes?limit=600"
   ```

5. 실제 배포를 합니다.

   ```bash
   pnpm run deploy
   ```

   출력되는 Worker 주소(예: `https://ksh-quake-api.<계정>.workers.dev`)를 복사합니다. Durable Object의 SQLite 데이터는 이 Worker와 함께 생성됩니다.

6. 프론트엔드에 Worker 주소를 한 번만 설정합니다. 아래 설정 파일의 빈 문자열을 배포 주소로 바꾸고 KSH QUAKE 정적 파일도 다시 배포합니다.

   ```js
   // public/js/cloudflare-config.js
   window.KSH_API_BASE_URL = 'https://ksh-quake-api.<계정>.workers.dev';
   ```

   `ALLOWED_ORIGINS`를 `*`로 두면 누구나 이 Worker를 자기 사이트에서 호출해 무료 한도를 소모시킬 수 있습니다. 운영 도메인이 정해지면 반드시 해당 주소로 제한하세요.

   이 설정이 비어 있으면 기존 브라우저 직접 수신 방식이 유지됩니다. 따라서 Worker 배포 전 기존 페이지가 깨지지 않습니다.

### 일본 관측점 진도 중계 (`/api/jp/quake`)

일본 지진을 선택했을 때 지도에 관측점별 진도를 그리려면 KR_EQK API(`https://api.earthquake.kr/jp/quake?code=551&limit=60`)의 관측점 좌표가 필요합니다. 이 Worker 경로가 그 응답을 그대로 전달하고 60초간 엣지 캐시에 둡니다. 저장소(Durable Object)를 쓰지 않아서 저장소 한도와 무관하게 동작합니다.

### 지역별 진도 중계 (`/api/kma/intensity`, `/api/cwa/report`)

지진 카드를 펼치면 보이는 "지역별 최대진도"에 쓰입니다. 두 경로 모두 저장소(Durable Object)를 거치지 않는 무상태 중계이고 결과를 5분간 캐시합니다.

- `GET /api/kma/intensity?t=<발생시각 KST 14자리>`: 기상청 진도 상세 페이지를 대신 받아 줍니다. 기상청이 클라우드 IP를 막기 때문에 브라우저 직접 수신과 같은 프록시 경로로 가져옵니다.
- `GET /api/cwa/report?id=<보고서 ID>`: ExpTech 지진 보고서 상세(`list`: 현·시별 진도)를 중계합니다.

두 경로가 응답하지 않으면 브라우저가 같은 주소로 직접 받습니다. 일본(JMA)은 기존 `/api/jp/quake`, 중국(CENC)은 최대진도만 발표하므로 지역 목록이 없습니다.

### 멕시코 SSN

SSN(UNAM)은 공식 REST/JSON API를 공개하지 않습니다. 대신 카탈로그 페이지(`http://www2.ssn.unam.mx:8080/catalogo/`)가 열릴 때마다 서버가 `json/<날짜시각+무작위>_rows.json` 파일을 만들고, 그 이름이 페이지 스크립트에 들어 있습니다(실제 페이지로 확인). 기본 조회는 이번 달 1일부터 현재까지이며 오래된 순입니다. 그래서 **별도 설정 없이** 다음 순서로 받습니다.

1. 카탈로그 페이지(ISO-8859-1)를 받아 `json/…_rows.json` 이름을 찾습니다.
2. 그 파일(JSON)을 받아 UTC 시각, 규모, 위도·경도, 깊이, 위치를 읽습니다. 규모가 "no calculable"이면 규모 없음, `depth.options.sortValue`는 정렬용이라 쓰지 않습니다.
3. 페이지 구조가 바뀌어 이름을 못 찾으면 오류를 내고 SSN만 건너뜁니다(다른 기관에는 영향 없음).

주소를 바꿔야 하면 `wrangler.toml`의 `SSN_PAGE_URL`(브라우저는 `window.KSH_SSN_PAGE_URL`)에 페이지 주소를 넣습니다. 비워 두면 위 공식 주소를 씁니다. 한 번에 약 700 kB를 받으므로 5분 주기로만 갱신합니다.

SSN 보고는 `source: 'SSN'`으로만 만들어지고 다른 기관 자료와 섞이지 않습니다. 같은 지진(3분·1.5° 이내)은 기존 규칙대로 묶이되 SSN 보고는 별도 보고로 남습니다. 카탈로그는 검토를 거친 자료 중심이라 최신 지진 반영이 늦을 수 있고, 규모가 "no calculable"이면 규모 없음으로 표시합니다.

### 이력 보관 기간

지진 이력은 기관별로 보관 기간이 다릅니다: KMA 14일, BGS 30일, 그 외 7일. 브라우저 직접 수신과 같은 값이며 `test/parity.test.ts`가 두 방식의 갱신 주기·기관별 상한(100건)·병합·정렬 결과가 같은지 확인합니다.

### 자동 배포 (GitHub Actions)

`main`에 `cloudflare-backend/` 변경이 올라가면 `.github/workflows/deploy-worker.yml`이 타입 검사와 테스트를 거쳐 `wrangler deploy`를 실행합니다. 처음 한 번만 아래를 설정하세요.

1. Cloudflare 대시보드 > My Profile > API Tokens > Create Token > **Edit Cloudflare Workers** 템플릿으로 토큰을 만듭니다.
2. GitHub 저장소 > Settings > Secrets and variables > Actions에 `CLOUDFLARE_API_TOKEN`(위 토큰)과 `CLOUDFLARE_ACCOUNT_ID`(Workers & Pages 개요 화면의 Account ID)를 추가합니다.
3. Actions 탭 > Deploy Worker > Run workflow로 바로 실행할 수 있습니다. 시크릿이 없으면 경고만 남기고 배포는 건너뜁니다.

배포 뒤에는 `/health`의 `failingSources`와 `sourceStatus.<기관>.lastSuccessAt`으로 기관별 수집 상태를 확인할 수 있습니다.

## 프론트엔드 수신 흐름

지진 목록은 반드시 아래 순서로 연결해야 중복 알림이 없습니다.

```js
const first = await fetch(`${base}/api/earthquakes?limit=600`).then(r => r.json());
renderListAndMap(first.events);

const socketUrl = new URL(`${base}/api/live`);
socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
const live = new WebSocket(socketUrl);
live.addEventListener('message', message => {
  const payload = JSON.parse(message.data);
  if (payload.type === 'snapshot') {
    renderListAndMap(payload.events);
  } else if (payload.type === 'earthquake') {
    // 스냅샷 이후 새로 생성된 지진만 수신한다.
    renderEarthquake(payload.event);
  }
});
```

포함된 `public/js/cloudflare-earthquakes.js`는 위 흐름을 기존 KSH QUAKE UI에 연결합니다. `cloudflare-config.js`에 주소를 설정하면 HTTP 초기 목록을 표시한 뒤, WebSocket이 모든 기관의 첫 수집을 완료해 전달하는 통합 스냅샷으로 목록을 맞춥니다. 그 뒤에는 새로운 지진만 WebSocket으로 받습니다. WebSocket을 사용할 수 없는 환경에서는 SSE 대체 스트림으로 자동 전환합니다. Durable Object 쓰기 한도 초과 등으로 API가 `degraded` 응답을 보내거나 API 조회가 실패하면 브라우저가 기존 기관별 공개 피드를 직접 수집하며 20초 간격으로 갱신합니다. 직접 수신은 각 기관의 CORS 허용 여부와 브라우저 네트워크에 따라 일부 기관에서 실패할 수 있습니다. 단, 공개 기관이 HTTP 피드만 제공하는 경우 Worker 또는 브라우저는 주기적으로 피드를 조회하므로, 실제 지진 발생부터 기관 피드 게시 및 수집까지 지연이 생길 수 있습니다. 페이지를 열면 전체 기관의 최근 지진 목록이 기본 선택되고, 초기 목록의 최신 지진 하나가 자동 선택됩니다. 새 지진이 실시간 스트림으로 들어오면 선택은 새 지진 하나로 이동합니다. 목록은 처음 200건을 표시하고 `더 보기`를 누를 때마다 이미 받은 목록에서 200건씩 추가합니다. 상세 정보는 목록 안에서 펼치거나 목록 오른쪽 팝업으로 표시하도록 선택할 수 있습니다. 지도 마커는 표시 페이지와 관계없이 수신된 목록 전체에 표시되며, 마커를 누르면 해당 목록 페이지가 자동으로 열립니다.

## 운영 메모

- 첫 수집은 모든 소스의 최근 기록을 데이터베이스에 모은 뒤 WebSocket 초기 스냅샷으로 한 번 전달하며, 새 지진만 announcements에 기록해 실시간으로 전송합니다.
- JMA 지진 시각은 지진 발생 시각을 JST로 해석합니다. Worker는 JMA를 15초, 주요 소스를 약 30초, 지역 소스를 5분 목표 주기로 확인합니다.
- 각 기관의 데이터는 최근 100건으로 제한한 뒤 전체를 발생 시각 내림차순으로 병합하며 API 응답은 최대 600건입니다. 사이트는 최신 200건을 먼저 표시하고 `더 보기`로 200건씩 추가 표시합니다.
- KMA 기록은 14일, BGS 기록은 기관 피드가 더 오래된 최근 이벤트를 제공할 수 있어 30일, 나머지 기관은 7일을 표시합니다.
- PHIVOLCS 지진 목록은 공식 공개 페이지에서 수집하고, Philippine Standard Time(UTC+8)을 UTC로 변환해 최근 7일의 이벤트를 표시합니다.
- 지진 이벤트는 발생 시각 3분, 위·경도 거리 1.5도 이내이면 같은 물리 지진으로 병합합니다. 이 값은 `src/quake-hub.ts` 상단에서 조정할 수 있습니다.
- 지진계 프레임은 30분과 직전 스냅샷만 남습니다. 장기 보관이 필요하면 R2/D1 등 별도 저장소를 추가해야 합니다.
- Durable Object는 활성 `jpkreq` 외부 WebSocket과 15초 알람으로 연결을 복구합니다. 비용·호출량은 Cloudflare 대시보드에서 관찰하세요.
- Durable Object 저장소를 쓸 수 없는 `degraded` 상태에서는 `/api/earthquakes` 결과를 엣지 캐시에 30초간 공유해, 요청마다 전 기관을 다시 호출하지 않습니다.
- 공개 데이터 제공처와 `jpkreq`의 사용 조건·가용성은 별도로 확인해야 합니다.

## 일본 쓰나미·장주기지진동 (`/api/jma-alerts`)

Durable Object 없이 Worker가 직접 받아 30초 동안 엣지에 캐시합니다. 쓰나미는 P2P지진정보(코드 552), 장주기지진동은 기상청 `eqvol_l.xml` 피드의 "長周期地震動に関する観測情報"를 읽습니다. 한쪽이 실패해도 다른 쪽은 응답하며, 실패한 쪽의 이유는 응답의 `errors`에 들어 있습니다.
