# KSH QUAKE 파형 중계 서버

이탈리아(INGV `IV`) 등 지진계의 **실시간 파형**을 SeedLink로 받아, 관측점별 최대 진동으로 **계기진도(MMI, 추정)** 를 계산하고 WebSocket으로 1초마다 내보냅니다. 앱의 설정 → "파형 중계 서버"에 이 서버 주소를 넣으면 지도에 표시됩니다.

> 상태: 실제 서버에서 시험하지 못했습니다(개발 환경에서 외부 접속이 막혀 있어, 해독기·계산·SeedLink 핸드셰이크는 모의 서버로만 시험). 처음 켜면 로그를 보고 확인하세요.

## 무엇을 계산하나
- 관측소마다 수직 채널 하나를 고릅니다(강진계 `HNZ`·`ENZ` 우선, 없으면 `HHZ`·`EHZ`·`BHZ`).
- 계수(count)를 감도(FDSN station의 `Scale`)로 나눠 가속도(cm/s²) 또는 속도(cm/s)로 바꿉니다.
- 느린 이동평균을 빼고, 최근 10초의 최대값을 구합니다. 시작 후 60초는 값을 내지 않습니다.
- Worden 등(2012)의 PGA/PGV–MMI 근사식으로 진도를 냅니다. **공식 진도가 아니며**, 수직 성분만 쓰므로 실제보다 작게 나올 수 있습니다.

## Oracle Cloud 무료 서버에 올리기
1. Oracle Cloud 계정을 만들고(신용카드 인증 필요) **Always Free** 의 `VM.Standard.A1.Flex`(Ubuntu, 1~2 OCPU면 충분) 인스턴스를 만듭니다. "Out of capacity"가 나오면 시간을 두고 다시 시도하거나 다른 가용 영역을 고르세요.
2. 인스턴스 보안 목록(Ingress)에서 TCP **80, 443** 을 엽니다. 서버 안의 방화벽도 엽니다.
   ```
   sudo iptables -I INPUT -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT -p tcp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
3. Node.js 18 이상을 설치하고 이 폴더를 올립니다.
   ```
   sudo apt update && sudo apt install -y nodejs npm git
   sudo useradd -r -m ksh
   sudo mkdir -p /opt/ksh-relay && sudo chown ksh /opt/ksh-relay
   git clone https://github.com/KSH-quake/KSH-quake.git /tmp/ksh && sudo cp -r /tmp/ksh/relay/. /opt/ksh-relay/
   cd /opt/ksh-relay && sudo -u ksh npm install --omit=dev
   ```
4. 시험 실행: `cd /opt/ksh-relay && node server.js`
   - `관측소 N곳 요청`, `수신 시작: M곳 승인` 이 나오면 연결된 것입니다. 승인이 0이면 서버 주소·관측소 코드가 맞지 않는 것이니 `config.json` 을 고쳐야 합니다.
5. 상시 실행: `sudo cp ksh-relay.service /etc/systemd/system/ && sudo systemctl enable --now ksh-relay` (로그: `journalctl -u ksh-relay -f`)
6. **HTTPS(wss)**: 앱이 https 로 열리므로 서버도 wss 여야 합니다. 무료 도메인(예: DuckDNS)을 이 서버 IP에 연결하고 Caddy를 씁니다.
   ```
   sudo apt install -y caddy
   sudo cp Caddyfile /etc/caddy/Caddyfile   # 도메인 이름을 고친 뒤
   sudo systemctl restart caddy
   ```
7. 앱 설정 → "파형 중계 서버" 칸에 `wss://내서버이름.duckdns.org` 를 넣고 켭니다.

집 PC나 라즈베리파이에서도 같은 방식으로 돌릴 수 있습니다(공개하려면 Cloudflare Tunnel 등이 필요).

## 설정(`config.json`)
- `sources[].host/port`: SeedLink 서버. 기본값은 ORFEUS 공개 서버(`eida.orfeus-eu.org:18000`)입니다. 이 서버에 IV 관측소가 있는지는 확인하지 못했습니다. 없으면 `INFO STATIONS` 로 확인하거나 다른 SeedLink 서버를 넣으세요.
- `sources[].stationUrl`: 관측소 목록·감도를 받는 FDSN station 주소(`level=channel&format=text`).
- `sources[].maxStations`: 한 번에 요청할 관측소 수.
- 여러 `sources` 를 넣으면 한 서버에서 여러 지역을 함께 중계합니다.

## 시험
`cd relay && npm test` (해독기·진도 계산·SeedLink 핸드셰이크 모의 시험)
