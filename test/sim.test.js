const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(__dirname + '/../sim.html', 'utf8');
const engineSource = html.match(/<script id="sim-engine">([\s\S]*?)<\/script>/)[1];
const sandbox = { Math, Float32Array, Float64Array, Number, Infinity, Array };
vm.createContext(sandbox);
vm.runInContext(engineSource, sandbox);
const S = sandbox.SIM;

const jp = JSON.parse(fs.readFileSync(__dirname + '/../public/data/jp-stations-kmoni.json', 'utf8')).stations.map(([code, name, region, lat, lng]) => ({ country: 'JP', code, name, region, lat, lng }));
const tw = JSON.parse(fs.readFileSync(__dirname + '/../public/data/tw-palert-stations.json', 'utf8')).stations.map(([code, lat, lng, area]) => ({ country: 'TW', code, name: code, region: area, lat, lng }));
const kr = [{ country: 'KR', code: 'KR0', name: '서울', region: '서울', lat: 37.566, lng: 126.978 }, { country: 'KR', code: 'KR1', name: '부산', region: '부산', lat: 35.18, lng: 129.075 }];
const stations = [...jp, ...tw, ...kr]; stations.forEach((s, i) => { s.index = i; });

test('sim.html mentions no forbidden wording on the page', () => {
  const body = html.replace(/<script id="sim-engine">[\s\S]*?<\/script>/, '');
  assert.ok(!/EEW/.test(body));
  assert.ok(html.includes('모든 건 시뮬레이션입니다.'));
});

test('distance and wave geometry', () => {
  assert.ok(Math.abs(S.haversineKm(35, 139, 35, 140) - 91.1) < 1);
  assert.equal(S.surfaceRadiusKm(3.5, 2, 30), 0); // 깊이에 닿기 전
  assert.ok(S.surfaceRadiusKm(3.5, 20, 30) > 60);
  assert.ok(S.VP > S.VS);
});

test('P arrives before S, with weaker amplitude, and S weakens with distance', () => {
  const q = S.createQuake({ id: 'a', lat: 37.5, lng: 137.2, mag: 6.8, depth: 12, t0: 0 }, stations);
  let checked = 0;
  for (let i = 0; i < stations.length; i += 20) {
    assert.ok(q.tP[i] < q.tS[i]);
    assert.ok(q.pgvP[i] < q.pgvS[i]);
    checked += 1;
  }
  assert.ok(checked > 50);
  // 같은 규모에서 가까운 관측점이 더 센 진도
  const near = jp.findIndex(s => Math.abs(s.lat - 37.5) < 0.3 && Math.abs(s.lng - 137.2) < 0.5);
  const far = jp.findIndex(s => s.region === '鹿児島県');
  assert.ok(S.intensityFromPgv(q.pgvS[near]) > S.intensityFromPgv(q.pgvS[far]) + 2);
});

test('intensity grows with magnitude and with proximity; depth matters', () => {
  const at = (m, d, r) => S.intensityFromPgv(S.stationPgvS(m, d, S.hypocentralKm(r, d)));
  assert.ok(at(7, 10, 30) > at(6, 10, 30));
  assert.ok(at(6.5, 10, 20) > at(6.5, 10, 200));
  assert.ok(at(6.5, 10, 20) > at(6.5, 300, 20));
  assert.ok(at(6.5, 10, 20) > 5 && at(6.5, 10, 20) < 6.8);
  assert.ok(at(7.8, 30, 400) > 2 && at(7.8, 30, 400) < 4.6);
});

test('pgv/intensity conversion round trips', () => {
  [-3, -1.5, 0, 2, 4.5, 6.5].forEach(i => assert.ok(Math.abs(S.intensityFromPgv(S.pgvFromIntensity(i)) - i) < 1e-4));
});

test('time series rises with P, jumps with S, then decays gradually', () => {
  const q = S.createQuake({ id: 'b', lat: 35.7, lng: 139.7, mag: 6.5, depth: 20, t0: 0 }, stations);
  const i = jp.findIndex(s => s.region === '東京都');
  const series = [];
  for (let t = 0; t < 400; t += 0.5) series.push([t, S.pgvAt(q, i, t)]);
  const tp = q.tP[i]; const ts = q.tS[i];
  assert.equal(S.pgvAt(q, i, tp - 0.1), 0);
  const peakP = Math.max(...series.filter(([t]) => t >= tp && t < ts).map(x => x[1]));
  const peakS = Math.max(...series.filter(([t]) => t >= ts).map(x => x[1]));
  assert.ok(peakP > 0 && peakS > peakP * 2);
  const peakT = series.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const late = S.pgvAt(q, i, peakT + 120);
  assert.ok(late < peakS * 0.1);
  // 감소는 매끄럽다(갑자기 0으로 떨어지지 않음)
  const afterPeak = series.filter(([t]) => t > peakT + q.dur[i] + 2);
  for (let k = 1; k < afterPeak.length; k += 1) assert.ok(afterPeak[k][1] < afterPeak[k - 1][1] * 1.25 + 1e-9);
});

test('noise ranges per region and display never negative', () => {
  assert.equal(JSON.stringify(S.noiseRange(jp.find(s => s.region === '北海道'))), JSON.stringify([-3, -1]));
  assert.equal(JSON.stringify(S.noiseRange(tw[0])), JSON.stringify([-3, -1]));
  assert.equal(JSON.stringify(S.noiseRange(jp.find(s => s.region === '東京都'))), JSON.stringify([-2, 0.3]));
  assert.equal(JSON.stringify(S.noiseRange(kr[0])), JSON.stringify([0.95, 1.4]), 'MMI stations get slight noise too');
  assert.ok(S.mmiFromPgv(S.pgvFromNoise('KR', 1.4)) < 1.5 && S.mmiFromPgv(S.pgvFromNoise('KR', 1.4)) > 1.3);
  const rng = S.mulberry32(5);
  const state = { value: -2, target: S.rollNoiseTarget(jp[0], rng) };
  for (let k = 0; k < 500; k += 1) { const v = S.stepNoise(state, [-3, -1], rng, 0.5); assert.ok(v >= -3 && v <= -1); }
  assert.equal(S.displayIntensity(-2), 0);
  assert.equal(S.displayIntensity(3.2), 3.2);
});

test('stations differ from each other for one quake', () => {
  const q = S.createQuake({ id: 'c', lat: 37.5, lng: 137.2, mag: 6.8, depth: 12, t0: 0 }, stations);
  const values = new Set(); for (let i = 0; i < 300; i += 1) values.add(Math.round(S.intensityFromPgv(q.pgvS[i]) * 100));
  assert.ok(values.size > 200);
});

test('eew estimate converges to true values by the final report', () => {
  const q = S.createQuake({ id: 'd', lat: 37.5, lng: 137.2, mag: 6.8, depth: 12, t0: 0 }, stations);
  const final = S.eewEstimate(q, S.ALERT_FINAL_REPORT);
  assert.equal(final.mag, 6.8); assert.equal(final.depth, 12);
  const first = S.eewEstimate(q, 1);
  assert.ok(Math.abs(first.mag - 6.8) <= 0.91);
});

test('information order: sokuho, then shingen, then zenkoku, never together', () => {
  const q = S.createQuake({ id: 'e', lat: 37.5, lng: 137.2, mag: 6.8, depth: 12, t0: 0 }, stations);
  q.info = S.newInfoState(); q.jpPeak = -9; q.endAt = Infinity;
  q.info.jpDoneAt = 150;
  const at = {};
  for (let t = 0; t <= 600; t += 0.5) {
    if (t >= 5) q.jpPeak = 5.2; // 일본 관측점에 진도 5강이 기록됨
    S.advanceInfo(q, t);
    ['sokuhoAt', 'shingenAt', 'zenkokuAt'].forEach(k => { if (q.info[k] !== null && at[k] === undefined) at[k] = t; });
  }
  assert.ok(at.sokuhoAt >= S.INFO.sokuhoMin);
  assert.ok(at.shingenAt >= at.sokuhoAt + S.INFO.shingenAfterSokuho);
  assert.ok(at.zenkokuAt >= at.shingenAt + S.INFO.zenkokuAfterShingen);
  assert.ok(at.sokuhoAt < at.shingenAt && at.shingenAt < at.zenkokuAt);
});

test('no Japanese intensity 3: sokuho is skipped, other info still comes', () => {
  const q = S.createQuake({ id: 'f', lat: 24, lng: 121.6, mag: 5.5, depth: 15, t0: 0 }, stations);
  q.info = S.newInfoState(); q.jpPeak = 0.8; q.info.jpDoneAt = 0;
  for (let t = 0; t <= 600; t += 0.5) S.advanceInfo(q, t);
  assert.equal(q.info.sokuhoAt, null); assert.equal(q.info.sokuhoSkipped, true);
  assert.ok(q.info.shingenAt >= S.INFO.shingenFallback);
  assert.ok(q.info.zenkokuAt > q.info.shingenAt);
});

test('stage states progress', () => {
  const q = S.createQuake({ id: 'g', lat: 37.5, lng: 137.2, mag: 6.8, depth: 12, t0: 0 }, stations);
  q.info = S.newInfoState(); q.jpPeak = -9; q.endAt = 500;
  const early = S.stageStates(q, 1);
  assert.equal(early[0], 'done'); assert.equal(early[1], 'active'); assert.equal(early[7], 'pending');
  q.info.sokuhoAt = 80; q.info.shingenAt = 170; q.info.zenkokuAt = 290;
  const late = S.stageStates(q, 600);
  assert.ok(late.every(s => s === 'done'));
});

test('Korea uses MMI: baseline MMI 1, lower color value than Japan for the same PGV', () => {
  assert.equal(S.mmiFromPgv(1e-6), 1);
  assert.equal(S.stationValue('KR', 0).value, 0);
  const pgv = 10;
  const jpValue = S.stationValue('JP', pgv).value; const kr = S.stationValue('KR', pgv);
  assert.ok(kr.mmi > 5 && kr.mmi < 6.5);
  assert.ok(kr.value < jpValue);
  assert.ok(Math.abs(kr.value - (kr.mmi - 1) * 0.72) < 1e-9);
  // 기본값(진도 0)의 한국 색은 어두운 남색 계열(일본 노이즈 없는 0 색인 초록과 다름)
  assert.equal(S.colorFor('KR', 0), 'rgb(42, 54, 78)');
  assert.notEqual(S.colorFor('KR', 0), S.colorFor('JP', 0));
});

test('prediction for Korean stations uses MMI scale', () => {
  const q = S.createQuake({ id: 'k', lat: 35.8, lng: 129.2, mag: 7, depth: 12, t0: 0 }, stations);
  const kr = S.predictMaxIntensity(q, stations, { mag: 7, depth: 12 }, s => s.country === 'KR');
  assert.equal(stations[kr.station].country, 'KR');
  assert.ok(kr.intensity > 1);
});

test('noise stays inside the middle half of the configured range', () => {
  const rng = S.mulberry32(9);
  const range = S.effectiveNoiseRange(jp.find(s => s.region === '北海道'));
  assert.ok(range[0] >= -2.5 - 1e-9 && range[1] <= -1.5 + 1e-9);
  for (let k = 0; k < 200; k += 1) { const v = S.rollNoiseTarget(jp[0], rng); assert.ok(v >= range[0] && v <= range[1]); }
  const tokyo = S.effectiveNoiseRange(jp.find(s => s.region === '東京都'));
  assert.ok(tokyo[0] >= -2 && tokyo[1] <= 0.3);
});

test('deeper quakes are never stronger at the same epicentre distance', () => {
  [10, 30, 80, 200, 600].forEach(r => {
    let previous = Infinity;
    [5, 20, 50, 100, 300].forEach(depth => {
      const value = S.intensityFromPgv(S.stationPgvS(7, depth, S.hypocentralKm(r, depth)));
      assert.ok(value <= previous + 1e-9, `r=${r} depth=${depth}`);
      previous = value;
    });
  });
});

test('combined quakes: moment-summed magnitude, weighted depth, span', () => {
  const two = S.combineQuakes([{ mag: 6, depth: 10, lat: 35, lng: 135 }, { mag: 6, depth: 30, lat: 35, lng: 136 }]);
  assert.equal(two.mag, 6.2);
  assert.equal(two.depth, 20);
  assert.ok(two.spanKm > 85 && two.spanKm < 95);
  const big = S.combineQuakes([{ mag: 7, depth: 10, lat: 35, lng: 135 }, { mag: 5, depth: 10, lat: 35, lng: 135 }]);
  assert.equal(big.mag, 7);
  assert.equal(S.combineQuakes([{ mag: 5.4, depth: 12, lat: 1, lng: 1 }]).mag, 5.4);
});

test('fault geometry: start point splits the line, rupture speed is capped at MAX_RUPTURE_SPEED', () => {
  const mid = S.faultGeometry(35, 135, 7, { strike: 90, length: 100, pos: 50, speed: 2.8 });
  assert.ok(Math.abs(mid.back - 50) < 1e-9 && Math.abs(mid.fwd - 50) < 1e-9);
  assert.ok(mid.b[1] > 135 && mid.a[1] < 135 && Math.abs(mid.a[0] - 35) < 1e-6);
  const end = S.faultGeometry(35, 135, 7, { strike: 0, length: 80, pos: 0, speed: 99 });
  assert.equal(end.back, 0); assert.equal(end.fwd, 80); assert.equal(end.vr, S.MAX_RUPTURE_SPEED);
  assert.ok(Math.abs(S.faultGeometry(35, 135, 7, { strike: 0 }).length - S.faultLengthKm(7)) < 1e-9);
  assert.equal(S.faultGeometry(35, 135, 7, null), null);
});

test('fault rupture: forward directivity, later main shaking, point quakes unchanged', () => {
  const stations = [
    { index: 0, lat: 35, lng: 136.0, country: 'JP' }, // 동쪽(파열이 향하는 쪽)
    { index: 1, lat: 35, lng: 134.0, country: 'JP' }  // 서쪽(파열 반대편)
  ];
  const base = { id: 'x', lat: 35, lng: 135, mag: 7.5, depth: 10, t0: 0, seed: 7 };
  const point = S.createQuake(base, stations);
  const fault = S.createQuake({ ...base, fault: { strike: 90, length: 120, pos: 0, speed: 2.8 } }, stations);
  assert.equal(point.tMain, null);
  assert.ok(fault.tMain[0] >= fault.tS[0] && fault.tMain[1] >= fault.tS[1]);
  assert.ok(fault.pgvS[0] > fault.pgvS[1] * 1.5, 'forward side is stronger');
  // 시작점이 서쪽 끝이므로 동쪽 관측점은 단층이 가까워 점 근사보다 강하다
  assert.ok(fault.pgvS[0] > point.pgvS[0]);
  assert.ok(S.pgvAt(fault, 0, fault.tS[0] + 1) < S.pgvAt(fault, 0, fault.tMain[0] + 5), 'shaking builds up toward the main phase');
});

test('tsunami model: bigger, closer and shallower is higher; grades', () => {
  assert.ok(S.tsunamiHeightM(8, 20, 100) > S.tsunamiHeightM(7, 20, 100));
  assert.ok(S.tsunamiHeightM(8, 20, 100) > S.tsunamiHeightM(8, 20, 400));
  assert.ok(S.tsunamiHeightM(8, 20, 100) > S.tsunamiHeightM(8, 70, 100));
  assert.equal(S.tsunamiGrade(0.1), null); assert.equal(S.tsunamiGrade(0.5), 'Watch');
  assert.equal(S.tsunamiGrade(1.5), 'Warning'); assert.equal(S.tsunamiGrade(5), 'MajorWarning');
  assert.ok(S.canGenerateTsunami(7.2, 30)); assert.ok(!S.canGenerateTsunami(6.5, 10)); assert.ok(!S.canGenerateTsunami(8, 150));
});

test('stronger shaking lasts longer', () => {
  const stations = [{ index: 0, lat: 35, lng: 135.3, country: 'JP' }, { index: 1, lat: 35, lng: 135.7, country: 'JP' }];
  const q = S.createQuake({ id: 'x', lat: 35, lng: 135, mag: 7.5, depth: 10, t0: 0, seed: 3 }, stations);
  assert.ok(S.intensityFromPgv(q.pgvS[0]) > S.intensityFromPgv(q.pgvS[1]));
  assert.ok(q.tau[0] > q.tau[1], 'decay time grows with local intensity');
  const weak = S.createQuake({ id: 'y', lat: 35, lng: 135, mag: 5, depth: 10, t0: 0, seed: 3 }, [stations[0]]);
  assert.ok(q.dur[0] > weak.dur[0] && q.tau[0] > weak.tau[0]);
});

test('rise is smooth in log (intensity) domain', () => {
  const stations = [{ index: 0, lat: 35, lng: 135.3, country: 'JP' }];
  const q = S.createQuake({ id: 'x', lat: 35, lng: 135, mag: 7, depth: 10, t0: 0, seed: 3 }, stations);
  const peak = S.intensityFromPgv(S.pgvAt(q, 0, q.tS[0] + 6));
  const early = S.intensityFromPgv(S.pgvAt(q, 0, q.tS[0] + 0.3));
  assert.ok(early < peak && early > peak - 6, 'starts a few intensity units below the peak, not at the noise floor');
});

test('main shaking front: rhombus for slow rupture, tapering Mach wedge for supershear', () => {
  const widthAt = (f, u) => { let w = 0; f.pts.forEach(([x, y]) => { if (Math.abs(x - u) < 6) w = Math.max(w, Math.abs(y)); }); return w; };
  const slow = S.faultGeometry(35, 135, 8, { strike: 90, length: 200, pos: 50, speed: 2.0 });
  const a = S.faultMainFrontKm(slow, 10, S.VS, 60);
  assert.ok(widthAt(a, 0) > widthAt(a, 90), 'subshear: widest near the middle');
  const fast = S.faultGeometry(35, 135, 8, { strike: 90, length: 400, pos: 0, speed: 6.5 });
  const cone = S.faultMainFrontKm(fast, 10, S.VS, 40);
  assert.ok(widthAt(cone, 20) > widthAt(cone, 200) * 2, 'supershear: wedge narrowing toward the rupture tip');
  assert.ok(Math.max(...cone.pts.map(p => p[0])) > 200, 'extends along the fault');
  assert.equal(S.faultMainFrontKm(slow, 10, S.VS, 0.2).pts.length, 0);
});

test('supershear rupture: shaking is observed before the hypocentral S wave arrives', () => {
  const stations = [{ index: 0, lat: 35, lng: 136.5, country: 'JP' }];
  const base = { id: 'x', lat: 35, lng: 135, mag: 8, depth: 10, t0: 0, seed: 5 };
  const q = S.createQuake({ ...base, fault: { strike: 90, length: 300, pos: 0, speed: 25 } }, stations);
  assert.ok(q.tOnS[0] < q.tS[0], 'onset is earlier than the plain S arrival');
  assert.ok(S.pgvAt(q, 0, (q.tOnS[0] + q.tS[0]) / 2) > 0, 'already shaking between the two');
  const slow = S.createQuake({ ...base, fault: { strike: 90, length: 300, pos: 0, speed: 2.5 } }, stations);
  assert.equal(slow.tOnS[0], slow.tS[0]);
  assert.equal(S.faultGeometry(35, 135, 8, { speed: 99 }).vr, 30);
});

test('curved fault: spline passes through control points, nearest point and snap work', () => {
  const pts = [[35, 134.5], [35.2, 135], [35, 135.5]]; // 위로 볼록한 활 모양
  const fg = S.faultGeometry(35.2, 135, 7.5, { points: pts, speed: 2.8 });
  assert.ok(fg.length > 90 && fg.pts.length > 10);
  const top = fg.pts.reduce((best, p) => (p.y > best.y ? p : best), fg.pts[0]);
  assert.ok(Math.abs(top.x) < 3 && Math.abs(top.y) < 3, 'curve passes through the middle control point (the origin)');
  assert.ok(Math.abs(fg.s0 - fg.length / 2) < 3, 'start point is near the middle');
  const straight = Math.hypot(fg.pts[0].x - fg.pts[fg.pts.length - 1].x, fg.pts[0].y - fg.pts[fg.pts.length - 1].y);
  assert.ok(fg.length > straight * 1.01, 'curved is longer than the chord');
  const near = S.nearestOnFault(fg, 0, 30);
  assert.ok(near.d < 31 && near.d > 25);
  const snapped = S.faultSnap(pts, 35.5, 135.0);
  assert.ok(Math.abs(snapped[0] - 35.2) < 0.02, 'snap pulls the point onto the curve');
  assert.ok(S.faultRupturedLatLngs(fg, 35.2, 135, 5).length >= 2);
  assert.equal(S.defaultFaultPoints(35, 135, 7, 90, 50).length, 3);
});

test('curved fault: stations bending side vs outside get different distance and rupture time', () => {
  const pts = [[35, 134.5], [35.2, 135], [35, 135.5]];
  const stations = [{ index: 0, lat: 35.0, lng: 135.0, country: 'JP' }, { index: 1, lat: 35.5, lng: 135.0, country: 'JP' }];
  const q = S.createQuake({ id: 'c', lat: 35.2, lng: 135, mag: 7.5, depth: 10, t0: 0, seed: 3, fault: { points: pts, speed: 2.8 } }, stations);
  assert.ok(q.tMain[0] > 0 && q.tMain[1] > 0);
  assert.ok(S.faultDistanceKm(q, 35.0, 135.0) < S.haversineKm(35.2, 135, 35.0, 135.0), 'curve is closer than the hypocenter');
});

test('aftershocks: only for M5.5+, follow Bath law and Omori timing, deterministic', () => {
  assert.equal(S.generateAftershocks({ lat: 35, lng: 135, mag: 5.0, depth: 10, seed: 1 }).length, 0);
  const a = S.generateAftershocks({ lat: 35, lng: 135, mag: 7.4, depth: 15, seed: 7 });
  assert.ok(a.length >= 8 && a.length <= 14);
  assert.ok(Math.max(...a.map(x => x.mag)) <= 7.4 - 1.2 + 1e-9 && Math.max(...a.map(x => x.mag)) >= 7.4 - 1.3);
  assert.ok(a.every(x => x.mag >= 3.5 && x.dt >= 8 && x.depth >= 2));
  assert.ok(a.filter(x => x.dt < 200).length >= a.filter(x => x.dt >= 600).length, 'more early than late (Omori)');
  assert.equal(JSON.stringify(a), JSON.stringify(S.generateAftershocks({ lat: 35, lng: 135, mag: 7.4, depth: 15, seed: 7 })));
  const fg = S.faultGeometry(35, 135, 7.4, { strike: 90, length: 100, pos: 50, speed: 2.8 });
  const b = S.generateAftershocks({ lat: 35, lng: 135, mag: 7.4, depth: 15, seed: 7, fault: fg });
  assert.ok(b.every(x => Math.abs(x.lat - 35) < 1.2));
});

test('TopoJSON land decoding and point-in-land test', () => {
  // 1° 사각형 섬 (경도 10~11, 위도 20~21), 안쪽에 구멍(호수) 10.4~10.6
  const topo = { type: 'Topology', transform: { scale: [0.1, 0.1], translate: [0, 0] }, arcs: [[[100, 200], [10, 0], [0, 10], [-10, 0], [0, -10]], [[104, 204], [2, 0], [0, 2], [-2, 0], [0, -2]]], objects: { land: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', arcs: [[0], [1]] }] } } };
  const polys = S.topoToPolygons(topo, 'land');
  assert.equal(polys.length, 1); assert.equal(polys[0].length, 2);
  const mask = S.makeLandMask(polys);
  assert.ok(S.landAt(mask, 20.2, 10.2));
  assert.ok(!S.landAt(mask, 20.5, 10.5), 'hole is not land');
  assert.ok(!S.landAt(mask, 22, 10.5));
  assert.ok(S.landAt(mask, 20.2, 10.2 + 360), 'wraps around the date line copies');
});

test('lasso stations: density near 20 km spacing, land-only filter, sea option, cap', () => {
  const ring = [[35, 135], [35, 136], [36, 136], [36, 135]];
  const all = S.lassoStations(ring, { seed: 3 });
  assert.ok(all.stations.length > 15 && all.stations.length < 50, `got ${all.stations.length}`);
  assert.ok(all.stations.every(p => p.lat >= 35 && p.lat <= 36 && p.lng >= 135 && p.lng <= 136));
  const topo = { type: 'Topology', arcs: [[[135, 35], [135.5, 35], [135.5, 36], [135, 36], [135, 35]]], objects: { land: { type: 'Polygon', arcs: [[0]] } } };
  const mask = S.makeLandMask(S.topoToPolygons(topo, 'land'));
  const land = S.lassoStations(ring, { seed: 3, land: mask });
  assert.ok(land.stations.length > 5 && land.stations.length < all.stations.length * 0.7);
  assert.ok(land.stations.every(p => p.lng <= 135.5 + 1e-6));
  const capped = S.lassoStations([[0, 0], [0, 20], [20, 20], [20, 0]], { seed: 1, maxCount: 500 });
  assert.ok(capped.stations.length <= 500 && capped.stations.length > 100 && capped.spacingKm > 20);
  const shifted = S.lassoStations([[35, 135 + 360], [35, 136 + 360], [36, 136 + 360], [36, 135 + 360]], { seed: 3 });
  assert.ok(shifted.stations.every(p => p.lng >= 135 && p.lng <= 136), 'longitude is normalised');
  assert.ok(S.inLasso(ring, 35.5, 135.5 - 360) && !S.inLasso(ring, 37, 135.5));
  assert.equal(S.lassoStations([[0, 0], [1, 1]], {}).stations.length, 0);
});

test('extendQuake / remapQuake keep existing stations consistent', () => {
  const base = stations.slice(0, 200);
  const q = S.createQuake({ id: 'e', lat: 35.7, lng: 139.7, mag: 6.5, depth: 20, t0: 0, seed: 9 }, base);
  const before = Array.from(q.pgvS.slice(0, 200)); q.peak[5] = 3;
  const more = stations.slice(0, 260); 
  S.extendQuake(q, more);
  assert.equal(q.epi.length, 260);
  assert.equal(JSON.stringify(Array.from(q.pgvS.slice(0, 200))), JSON.stringify(before));
  assert.equal(q.peak[5], 3); assert.equal(q.peak[250], -9);
  assert.ok(q.pgvS[250] > 0 && q.tS[250] > 0);
  const keep = []; for (let i = 0; i < 260; i += 1) if (i % 2 === 0) keep.push(i);
  const tS10 = q.tS[10];
  S.remapQuake(q, keep);
  assert.equal(q.epi.length, 130); assert.equal(q.tS[5], tS10);
  assert.ok(q.relevant.every(i => i < 130));
});
