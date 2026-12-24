const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const shown = /window\.KSH_VERSION = '([^']+)'/.exec(fs.readFileSync('public/js/constants.js', 'utf8'))[1];

test('서비스 워커 캐시 버전이 앱 버전과 같다', () => {
  assert.equal(/const VERSION = '([^']+)'/.exec(fs.readFileSync('sw.js', 'utf8'))[1], shown);
});

test('서비스 워커가 미리 받는 파일과 manifest 아이콘이 모두 존재한다', () => {
  const sw = fs.readFileSync('sw.js', 'utf8');
  const shell = eval(/const SHELL_URLS = (\[[^\]]*\])/.exec(sw)[1]);
  shell.filter(file => file !== './').forEach(file => assert.ok(fs.existsSync(file), `${file} 없음`));
  const manifest = JSON.parse(fs.readFileSync('manifest.webmanifest', 'utf8'));
  manifest.icons.forEach(icon => assert.ok(fs.existsSync(icon.src), `${icon.src} 없음`));
  assert.equal(manifest.display, 'standalone');
});

test('EEW·실시간 지진계·지도 타일 호스트는 오프라인 캐시 허용 목록에 없다', () => {
  const sw = fs.readFileSync('sw.js', 'utf8');
  const feeds = eval(/const FEED_HOSTS = (\[[^\]]*\])/.exec(sw)[1]);
  ['api.wolfx.jp', 'seisjs.wolfx.jp', 'api.lb.exptech.dev', 'jpkreq.com', 'server.arcgisonline.com', 'tile.openstreetmap.org'].forEach(host => assert.ok(!feeds.includes(host), host));
});
