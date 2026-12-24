// 🧮 RaraTalk PC — 더블픽(월납지원) · 주행거리 초과 패널티 계산/멘트/이미지 생성 단위 검증
//   node --test test/generator.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const BASE = fs.readFileSync(new URL('../tools/estimate-base.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BUILT = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const COMMAND_JS = fs.readFileSync(new URL('../tools/partial-command.js', import.meta.url), 'utf8');
const CHAT_JS = fs.readFileSync(new URL('../tools/partial-chat.js', import.meta.url), 'utf8');
const COMMAND_HTML = fs.readFileSync(new URL('../tools/command-center.html', import.meta.url), 'utf8');

function sliceBetween(src, startMark, endMark) {
  const a = src.indexOf(startMark);
  const b = src.indexOf(endMark, a);
  assert.ok(a >= 0 && b > a, startMark + ' ~ ' + endMark + ' 구간을 찾지 못했습니다');
  return src.slice(a, b);
}

function genContext(localValues, withCard) {
  const store = new Map(Object.entries(localValues || {}));
  const snippet = sliceBetween(BASE, 'function genWon(n) {', '\nloadReplyState();');
  const ctx = vm.createContext({
    console, Date, Math, Number, String, Array, Object, JSON,
    setTimeout, clearTimeout,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: { getElementById() { return null; }, querySelectorAll() { return []; }, activeElement: null },
    window: { innerWidth: 1440 },
    navigator: {},
    showToast() {},
    escAttr(v) { return String(v == null ? '' : v); },
    wrapCanvas(ctx2, text) { return [String(text)]; },
    ...(withCard === false ? {} : { LaraCard: { footer: (base) => base + '  |  테스트번호' } }),
  });
  vm.runInContext(snippet, ctx);
  ctx.__store = store;
  return ctx;
}

test('더블픽 계산: 1회차 할인 1,679만원·월 174만원·24개월 → 전액 면제 9회차, 첫 부분 납입 10회차', () => {
  const ctx = genContext();
  const s = vm.runInContext('dpCalc({ monthly: 1740000, baseDiscount: 16790000, extra: 0, months: 24 })', ctx);
  assert.equal(s.totalSupport, 16790000);
  assert.equal(s.fullExempt, 9);
  assert.equal(s.partialMonth, 10);
  assert.equal(s.partialSupport, 1130000);
  assert.equal(s.partialAmount, 610000);
  assert.equal(s.normalStart, 11);
  assert.equal(s.totalPaid, 24 * 1740000 - 16790000);
  assert.equal(s.avgMonthly, Math.round((24 * 1740000 - 16790000) / 24));

  // GV80 예시(연 10,000km · 월 165.85만원 · 1회차 할인 11,817,800원)
  const g = vm.runInContext('dpCalc({ monthly: 1658500, baseDiscount: 11817800, extra: 0, months: 24 })', ctx);
  assert.equal(g.fullExempt, 7);
  assert.equal(g.partialMonth, 8);
  assert.equal(g.partialAmount, 1450200);
  assert.equal(g.normalStart, 9);
  assert.equal(g.totalPaid, 27986200);
  assert.equal(g.avgMonthly, 1166092);
});

test('더블픽 계산: 추가 지원금 합산·정확히 나눠떨어지는 경우·전액 면제·지원금 0원 경계', () => {
  const ctx = genContext();
  const a = vm.runInContext('dpCalc({ monthly: 1750000, baseDiscount: 16790000, extra: 210000, months: 24 })', ctx);
  assert.equal(a.totalSupport, 17000000);
  assert.equal(a.fullExempt, 9);
  assert.equal(a.partialMonth, 10);
  assert.equal(a.partialSupport, 1250000);
  assert.equal(a.partialAmount, 500000);
  assert.equal(a.normalStart, 11);
  assert.equal(a.totalPaid, 25000000);
  assert.equal(a.avgMonthly, Math.round(25000000 / 24));

  const b = vm.runInContext('dpCalc({ monthly: 1000000, baseDiscount: 5000000, extra: 0, months: 24 })', ctx);
  assert.equal(b.fullExempt, 5);
  assert.equal(b.partialMonth, 0);
  assert.equal(b.normalStart, 6);
  assert.equal(b.totalPaid, 19000000);

  const c = vm.runInContext('dpCalc({ monthly: 1000000, baseDiscount: 30000000, extra: 0, months: 24 })', ctx);
  assert.equal(c.fullExempt, 24);
  assert.equal(c.partialMonth, 0);
  assert.equal(c.normalStart, 0);
  assert.equal(c.totalPaid, 0);
  assert.equal(c.avgMonthly, 0);

  const d = vm.runInContext('dpCalc({ monthly: 1000000, baseDiscount: 0, extra: 0, months: 24 })', ctx);
  assert.equal(d.fullExempt, 0);
  assert.equal(d.normalStart, 1);
  assert.equal(d.totalPaid, 24000000);
});

test('더블픽 약정거리 비교: 기본 약정 + 최대 3개 약정거리를 같은 지원금으로 각각 계산한다', () => {
  const ctx = genContext();
  ctx.state = {
    model: 'GV70 2026 2.5T AWD', tone: 'genesis', monthly: 1658500, distanceLabel: '연 10,000km',
    baseDiscount: 11817800, extra: 0, months: 24,
    rows: [{ label: '연 15,000km', monthly: 1720000 }, { label: '연 20,000km', monthly: 1805000 }]
  };
  const out = vm.runInContext('dpCompareRows(state)', ctx);
  assert.equal(out.length, 3);
  assert.equal(out[0].label, '연 10,000km');
  assert.equal(out[0].monthly, 1658500);
  assert.equal(out[0].main, true);
  assert.equal(out[1].label, '연 15,000km');
  assert.equal(out[2].label, '연 20,000km');
  assert.ok(out[0].fullExempt >= out[2].fullExempt);
  assert.equal(out[1].avgMonthly, Math.round((24 * 1720000 - 11817800) / 24));
  const single = vm.runInContext('dpCompareRows(Object.assign({}, state, { rows: [] }))', ctx);
  assert.equal(single.length, 1);
  assert.equal(single[0].label, '연 10,000km');
});

test('더블픽 카톡 멘트: 별표(**) 없이 순수 텍스트 · 명함(LaraCard) 연락처가 붙는다', () => {
  const ctx = genContext();
  ctx.state = {
    model: 'GV70 2026 2.5T AWD', tone: 'genesis', monthly: 1750000, distanceLabel: '연 10,000km',
    baseDiscount: 16790000, extra: 0, months: 24,
    rows: [{ label: '연 15,000km', monthly: 1830000 }]
  };
  const msg = vm.runInContext('dpMessage(state)', ctx);
  assert.ok(!msg.includes('**'), '카톡 멘트에는 마크다운 별표가 없어야 한다');
  for (const need of [
    'GV70 2026 2.5T AWD', '24개월', '1,750,000원', '연 10,000km', '1회차 할인: 16,790,000원', '추가 지원금: 0원',
    '총 월납지원금: 16,790,000원', '전액 면제: 1~9회차 (9개월)', '첫 부분 납입: 10회차 710,000원',
    '정상 납입 시작: 11회차부터', '총 실납입액: 25,210,000원', '실질 월 평균 납입금: 1,050,417원',
    '약정거리별 비교', '연 15,000km: 월 1,830,000원', '현대자동차 어등대리점  |  김성빈 카마스터  |  테스트번호'
  ]) assert.ok(msg.includes(need), '멘트에 빠진 항목: ' + need);
  ctx.state.rows = [];
  assert.ok(!vm.runInContext('dpMessage(state)', ctx).includes('약정거리별 비교'));

  // 명함이 비어 있으면(LaraCard 없음) 기본 서명만 남는다 — 전화번호를 코드에 넣지 않는다.
  const bare = genContext(null, false);
  bare.state = ctx.state;
  const bareMsg = vm.runInContext('dpMessage(state)', bare);
  assert.ok(bareMsg.trimEnd().endsWith('현대자동차 어등대리점  |  김성빈 카마스터'), bareMsg.slice(-80));
  assert.ok(!/01\d-?\d{3,4}-?\d{4}/.test(bareMsg));
});

test('주행거리 초과 계산: 3년 82,000km → 기준 60,000km, 초과 22,000km, 10% 감가, 반납 불가 경고', () => {
  const ctx = genContext();
  const c = vm.runInContext('mlCalc({ msrp: 25000000, years: 3, expected: 82000 })', ctx);
  assert.equal(c.baseKm, 60000);
  assert.equal(c.noReturnLine, 75000);
  assert.equal(c.excess, 22000);
  assert.equal(c.steps, 5);
  assert.equal(c.rate, 10);
  assert.equal(c.amount, 2500000);
  assert.equal(c.bracketFrom, 20001);
  assert.equal(c.bracketTo, 25000);
  assert.equal(c.noReturn, true);
  assert.ok(Math.abs(c.avgYear - 27333.333) < 0.01);

  const within = vm.runInContext('mlCalc({ msrp: 25000000, years: 3, expected: 60000 })', ctx);
  assert.equal(within.excess, 0);
  assert.equal(within.rate, 0);
  assert.equal(within.amount, 0);
  assert.equal(within.noReturn, false);

  const one = vm.runInContext('mlCalc({ msrp: 25000000, years: 3, expected: 60001 })', ctx);
  assert.equal(one.steps, 1);
  assert.equal(one.rate, 2);
  assert.equal(one.amount, 500000);
  const over = vm.runInContext('mlCalc({ msrp: 25000000, years: 3, expected: 65001 })', ctx);
  assert.equal(over.steps, 2);
  assert.equal(over.rate, 4);
  assert.equal(over.amount, 1000000);

  assert.equal(vm.runInContext('mlCalc({ msrp: 25000000, years: 3, expected: 75000 }).noReturn', ctx), false);
  assert.equal(vm.runInContext('mlCalc({ msrp: 25000000, years: 3, expected: 75001 }).noReturn', ctx), true);

  const y2 = vm.runInContext('mlCalc({ msrp: 30000000, years: 2, expected: 52000 })', ctx);
  assert.equal(y2.baseKm, 40000);
  assert.equal(y2.noReturnLine, 50000);
  assert.equal(y2.excess, 12000);
  assert.equal(y2.rate, 6);
  assert.equal(y2.amount, 1800000);
  assert.equal(y2.noReturn, true);
  const y5 = vm.runInContext('mlCalc({ msrp: 30000000, years: 5, expected: 110000 })', ctx);
  assert.equal(y5.baseKm, 100000);
  assert.equal(y5.noReturnLine, 125000);
  assert.equal(y5.excess, 10000);
  assert.equal(y5.rate, 4);
  assert.equal(y5.noReturn, false);
});

test('주행거리 구간별 예시표: 기준 행 + 초과 5,000km 구간 5개, 반납 불가 구간 표시', () => {
  const ctx = genContext();
  const rows = vm.runInContext('mlBracketRows(mlCalc({ msrp: 25000000, years: 3, expected: 82000 }))', ctx);
  assert.equal(rows.length, 6);
  assert.equal(rows[0].step, 0);
  assert.equal(rows[0].toTotal, 60000);
  assert.deepEqual(Array.from(rows, r => r.rate), [0, 2, 4, 6, 8, 10]);
  assert.deepEqual(Array.from(rows, r => r.amount), [0, 500000, 1000000, 1500000, 2000000, 2500000]);
  assert.equal(rows[1].fromTotal, 60001);
  assert.equal(rows[1].toTotal, 65000);
  assert.equal(rows[5].fromTotal, 80001);
  assert.equal(rows[5].toTotal, 85000);
  assert.deepEqual(Array.from(rows, r => r.noReturn), [false, false, false, false, true, true]);
  assert.equal(rows[rows.length - 1].step, 5);
});

test('주행거리 카톡 멘트: 별표(**) 없이 초과 수치·감가율·감가금액·반납 불가 경고가 들어간다', () => {
  const ctx = genContext();
  ctx.state = { model: '디 올 뉴 아반떼 차량반납 유예형', msrp: 25000000, years: 3, expected: 82000 };
  const msg = vm.runInContext('mlMessage(state)', ctx);
  assert.ok(!msg.includes('**'));
  for (const need of [
    '디 올 뉴 아반떼 차량반납 유예형', '신차가격(MSRP): 25,000,000원', '3년 (기준 주행거리 연 20,000km → 60,000km)',
    '예상 총 주행거리: 82,000km', '초과 주행거리: 22,000km', '초과 구간: +20,001~25,000km',
    '감가율: 10%', '예상 감가금액: 2,500,000원', '연평균 예상 주행거리: 약 27,333km',
    '연평균 25,000km(총 75,000km)를 초과해 반납(가격보장)이 불가합니다', '현대자동차 어등대리점  |  김성빈 카마스터  |  테스트번호'
  ]) assert.ok(msg.includes(need), '멘트에 빠진 항목: ' + need);
  ctx.state = { model: '아반떼', msrp: 25000000, years: 3, expected: 50000 };
  const ok = vm.runInContext('mlMessage(state)', ctx);
  assert.ok(ok.includes('초과 주행거리: 없음 (기준 이내)'));
  assert.ok(ok.includes('감가율: 0%') && ok.includes('예상 감가금액: 0원'));
  assert.ok(ok.includes('반납(가격보장) 조건이 유지됩니다'));
});

test('화면·이미지 생성기 구성: 두 화면·사이드바 메뉴·캔버스 미리보기·저장/공유가 있고 PC판 코드에 전화번호가 없다', () => {
  for (const id of ['doublepickView', 'mileageView', 'dpModel', 'dpMonthly', 'dpBaseDiscount', 'dpExtra', 'dpMonths', 'dpDistanceLabel', 'dpToneChips', 'dpDistancePresets', 'dpDistanceList', 'dpSummary', 'dpCompareTable', 'dpPreviewCanvas', 'dpMsgPreview', 'mlModel', 'mlMsrp', 'mlYears', 'mlExpected', 'mlPresets', 'mlBanner', 'mlSummary', 'mlPreviewCanvas', 'mlMsgPreview']) {
    assert.ok(new RegExp('id="' + id + '"').test(BASE), '빠진 요소 #' + id);
    assert.ok(new RegExp('id="' + id + '"').test(BUILT), '빌드본에 빠진 요소 #' + id);
  }
  // 지휘소 사이드바 메뉴 · 화면 전환 등록
  assert.ok(/doublepick:\s*'더블픽 안내'/.test(COMMAND_JS) && /mileage:\s*'주행거리 패널티'/.test(COMMAND_JS));
  assert.ok(/LARA_DOC_VIEWS = \{[^}]*doublepick: 'doublepickView'[^}]*mileage: 'mileageView'/.test(CHAT_JS));
  assert.ok(COMMAND_JS.includes("'doublepick','mileage'"), 'docScroll 표시 목록에 추가돼야 한다');
  assert.ok(/onclick="setView\('doublepick'\)"[^>]*>더블픽 안내/.test(COMMAND_HTML) && /onclick="setView\('mileage'\)"[^>]*>주행거리 패널티/.test(COMMAND_HTML));
  assert.ok(COMMAND_JS.includes('coin:') && COMMAND_JS.includes('road:'));
  // 빌드본에 새 스크립트/함수 포함
  for (const fn of ['function dpCalc', 'function dpMessage', 'function drawDoublePickCanvas', 'function dpSaveImage', 'function dpShareImage', 'function mlCalc', 'function mlBracketRows', 'function mlMessage', 'function drawMileageCanvas', 'function mlSaveImage', 'function mlShareImage']) {
    assert.ok(BUILT.includes(fn), '빌드본에 빠진 함수: ' + fn);
  }
  assert.ok(BUILT.includes('navigator.share') && BUILT.includes('toDataURL("image/png")'));
  assert.ok(BUILT.includes('제네시스 차콜+골드') && BUILT.includes('현대 네이비+블루'));
  assert.ok(BUILT.includes('연 2.5만km') && BUILT.includes('연 4만km'));
  // 개인 연락처(전화번호)는 공개 저장소 코드에 넣지 않는다 — 안내 이미지·멘트는 명함(LaraCard)으로 채운다.
  const estJs = sliceBetween(BASE, 'const DEFAULT_CARS = [', '</script>');
  assert.ok(!/01\d-?\d{3,4}-?\d{4}/.test(estJs), 'estimate-base 코드에 전화번호가 남으면 안 된다');
  assert.ok(estJs.includes('LaraCard.footer'));
  assert.ok(BUILT.includes('LaraCard.footer'));
  // 마크다운 별표(**)가 멘트 빌더에 없다
  assert.ok(!/\*\*/.test(sliceBetween(BASE, 'function dpMessage(state)', '\n}\n')));
  assert.ok(!/\*\*/.test(sliceBetween(BASE, 'function mlMessage(state)', '\n}\n')));
});
