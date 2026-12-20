// 🚀 RaraTalk 2차 대개편 — 견적 혜택/특장 자유편집 로직과 뒤로가기 history 단위 검증
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(new URL('../tools/estimate-base.html', import.meta.url), 'utf8');

function sliceBetween(startMark, endMark) {
  const a = SRC.indexOf(startMark);
  const b = SRC.indexOf(endMark, a);
  assert.ok(a >= 0 && b > a, startMark + ' 구간을 찾지 못했습니다');
  return SRC.slice(a, b);
}

function estimateContext() {
  const service = sliceBetween('const SERVICE_LABELS = [', 'let mode =');
  const core = sliceBetween('let _estSeq = 0;', '/* ── 뒤로가기');
  const editors = sliceBetween('function addBenefitPreset(id) {', 'function deleteActiveCar() {');
  const render = sliceBetween('function previewRows(c) {', 'function renderPreview() {');
  const ctx = vm.createContext({
    console, Date, Math, Number, String, Array, Object, JSON,
    setTimeout,
    document: { getElementById() { return { textContent: '', classList: { add() {}, remove() {} } }; } },
    cars: [],
    saveCars() {},
    renderAll() {},
    getActive() { return ctx.car; },
    refreshEstimateLive() {},
  });
  vm.runInContext(`${service}\n${core}\n${editors}\nfunction fmt(n){return Number(n||0).toLocaleString("ko-KR")+"원";}\nfunction escAttr(v){return String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}\n${render}`, ctx);
  return ctx;
}

test('지원혜택·특장 프리셋: 요청한 항목이 모두 있고 클릭 시 이름·조건·금액을 고칠 수 있다', () => {
  const ctx = estimateContext();
  const bNames = vm.runInContext('BENEFIT_PRESETS.map(p => p.label)', ctx);
  for (const need of ['연말 특별조건', '전시차 기본', '순수 전시차', '탁송료 할인', '다자녀/세제 감면', '노후차 지원']) {
    assert.ok(bNames.includes(need), '혜택 프리셋: ' + need);
  }
  const eNames = vm.runInContext('EXTRA_PRESETS.map(p => p.label)', ctx);
  for (const need of ['썬팅', '블랙박스', '언더코팅', '유리막코팅', '전동 윙바디', '냉동탑/리프트', '탁송료']) {
    assert.ok(eNames.includes(need), '특장·용품 프리셋: ' + need);
  }
  assert.ok(SRC.includes('data-benefit-preset="custom"') || SRC.includes('+ 직접 추가'));
  assert.ok(SRC.includes('addBenefitPreset(id)') && SRC.includes('addExtraPreset(id)'));
  // 프리셋을 누르면 행이 추가되고, 이름·조건·금액을 그 자리에서 고친다.
  ctx.car = { id: 'c1', title: '포터2', option: '기본', carPrice: 25000000, discount: 0, deliveryFee: 300000, deliveryRegion: '광주', regFee: 1000000, mandatoryIns: 2800, scheduleNote: '바로 출고', benefits: [], extras: [] };
  ctx.cars = [ctx.car];
  vm.runInContext("addBenefitPreset('yearEnd')", ctx);
  assert.equal(ctx.car.benefits.length, 1);
  assert.equal(ctx.car.benefits[0].name, '연말 특별조건');
  assert.equal(ctx.car.benefits[0].amount, 500000);
  vm.runInContext("updateBenefit(0, 'name', '연말 특별조건 수정'); updateBenefit(0, 'note', '재고 한정'); updateBenefit(0, 'amount', '550000')", ctx);
  assert.deepEqual({ name: ctx.car.benefits[0].name, note: ctx.car.benefits[0].note, amount: ctx.car.benefits[0].amount }, { name: '연말 특별조건 수정', note: '재고 한정', amount: 550000 });
  const baseBefore = 25000000 + 300000 + 1000000 + 2800;
  assert.equal(vm.runInContext('fullTotalOf(car)', ctx), baseBefore - 550000);
  vm.runInContext("addExtraPreset('tinting')", ctx);
  assert.equal(ctx.car.extras.length, 1);
  vm.runInContext("updateExtra(0, 'name', '썬팅 - 레인보우 V90'); updateExtra(0, 'note', '앞면 35% / 뒷면 15%'); updateExtra(0, 'amount', '450000')", ctx);
  assert.deepEqual({ name: ctx.car.extras[0].name, note: ctx.car.extras[0].note, amount: ctx.car.extras[0].amount }, { name: '썬팅 - 레인보우 V90', note: '앞면 35% / 뒷면 15%', amount: 450000 });
  assert.equal(vm.runInContext('fullTotalOf(car)', ctx), baseBefore - 550000 + 450000);
  const msg = vm.runInContext('buildSingleMessage(car)', ctx);
  assert.ok(msg.includes('연말 특별조건 수정') && msg.includes('재고 한정') && msg.includes('-550,000원'));
  assert.ok(msg.includes('썬팅 - 레인보우 V90') && msg.includes('앞면 35% / 뒷면 15%') && msg.includes('450,000원'));
  assert.ok(!msg.includes('**'), '카톡 멘트에는 마크다운 별표가 없어야 한다');
  vm.runInContext('removeBenefit(0); removeExtra(0)', ctx);
  assert.equal(ctx.car.benefits.length, 0);
  assert.equal(ctx.car.extras.length, 0);
});

test('예전 저장 차종: 기존 견적 총액을 유지한 채 혜택·용품 목록으로 한 번만 옮긴다', () => {
  const ctx = estimateContext();
  const old = {
    id: 'old', title: '포터2 윙바디', option: '옵션', carPrice: 33440000, discount: 300000,
    deliveryFee: 508000, deliveryRegion: '안산', regFee: 1690540, mandatoryIns: 2800,
    scheduleNote: '2주', corpPromo: true, deliverySupport: 200000, regSupport: 87000,
    extras: [{ name: '윙바디', amount: 1000000, note: '' }],
    services: { dashcam: true, tinting: true, ppf: false },
  };
  const oldFull = old.carPrice - old.discount + old.deliveryFee + 1000000 + old.regFee + old.mandatoryIns;
  ctx.car = old;
  const changed = vm.runInContext('normalizeCar(car)', ctx);
  assert.equal(changed, true);
  assert.equal(old.discount, 0, '기본 할인은 혜택 목록으로 옮겨진다');
  assert.ok(old.benefits.some((b) => b.name === '차량 할인' && b.amount === 300000 && b.apply === 'deduct'));
  assert.ok(old.benefits.some((b) => b.name === '현장관리법인 할인' && b.apply === 'support'), '조건부 법인 할인은 예전처럼 총액 차감 안내로 남는다');
  assert.ok(old.benefits.some((b) => b.name === '탁송비 지원' && b.apply === 'support'));
  assert.ok(old.benefits.some((b) => b.name === '등록대행 수수료 지원' && b.apply === 'support'));
  assert.ok(old.extras.some((x) => x.name === 'FHD 2채널 블랙박스' && x.amount === 0));
  assert.ok(old.extras.some((x) => x.name === '프리미엄 썬팅(반사필름)' && x.amount === 0));
  assert.equal(vm.runInContext('fullTotalOf(car)', ctx), oldFull, '예전 견적 총액과 같아야 한다');
  assert.equal(vm.runInContext('normalizeCar(car)', ctx), false, '두 번째에는 다시 옮기지 않는다');
});

test('뒤로가기: history.pushState/popstate 와 상단 뒤로 단추가 홈·이전 화면으로 이동한다', () => {
  const nav = sliceBetween('/* ── 뒤로가기(브라우저 history + 상단 ← 뒤로 단추)', 'function setMode(m)');
  const stack = [];
  const listeners = {};
  const backCalls = [];
  let state = null;
  let currentView = 'single';
  const history = {
    get state() { return state; },
    replaceState(s) { state = s; if (!stack.length) stack.push(s); else stack[stack.length - 1] = s; },
    pushState(s) { stack.push(s); state = s; },
    back() { backCalls.push(true); stack.pop(); state = stack[stack.length - 1] || null; if (typeof listeners.popstate === 'function') listeners.popstate({ state }); },
  };
  const setViewCalls = [];
  const ctx = vm.createContext({
    console, history,
    setView(v, opts) { setViewCalls.push({ v, opts }); currentView = v; ctx.currentView = v; },
    window: { addEventListener(type, fn) { listeners[type] = fn; }, scrollTo() {} },
    document: { getElementById(id) { return id === 'navBackBtn' ? { classList: { toggle() {} }, setAttribute() {} } : null; } },
    currentView, sessionStorage: { setItem() {} },
  });
  vm.runInContext(nav, ctx);
  vm.runInContext('rtInitHistory()', ctx);
  assert.deepEqual({ view: history.state.view, depth: history.state.depth }, { view: 'single', depth: 1 }, '하위 화면으로 바로 열어도 홈 기준 항목 위에 올린다');
  assert.equal(stack[0].view, 'home', '뒤로 갈 홈 항목이 아래에 있다');
  // 직접 연 하위 화면에서도 상단 ← 뒤로 단추 → history.back() → 지휘소 홈
  vm.runInContext('navBack()', ctx);
  assert.equal(backCalls.length, 1);
  assert.equal(setViewCalls.at(-1).v, 'home');
  assert.equal(setViewCalls.at(-1).opts.fromPop, true);
  // 홈(기준) → 단일 → 비교
  stack.length = 1;
  stack[0] = { raratalkEstimate: true, view: 'home', depth: 0 };
  state = stack[0];
  vm.runInContext('currentView = "home"', ctx);
  vm.runInContext('currentView = "single"; rtNavPush("single")', ctx);
  assert.deepEqual({ view: state.view, depth: state.depth }, { view: 'single', depth: 1 });
  vm.runInContext('currentView = "compare"; rtNavPush("compare")', ctx);
  assert.deepEqual({ view: state.view, depth: state.depth }, { view: 'compare', depth: 2 });
  // 브라우저 뒤로 → popstate 로 단일, 다시 뒤로 → 홈
  history.back();
  assert.equal(setViewCalls.at(-1).v, 'single');
  assert.equal(setViewCalls.at(-1).opts.fromPop, true);
  history.back();
  assert.equal(setViewCalls.at(-1).v, 'home');
  assert.equal(setViewCalls.at(-1).opts.fromPop, true);
  // 상단 ← 뒤로 단추: depth>0 이면 history.back() 을 부른다
  state = { raratalkEstimate: true, view: 'single', depth: 1 };
  stack.push({ raratalkEstimate: true, view: 'home', depth: 0 }, state);
  const before = backCalls.length;
  vm.runInContext('navBack()', ctx);
  assert.equal(backCalls.length, before + 1);
  assert.equal(setViewCalls.at(-1).v, 'home');
});
