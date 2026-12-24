import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function fixture() {
  const listeners = {}, copies = [], timers = [];
  const ctx = vm.createContext({
    window: {},
    document: { getElementById: () => null, addEventListener: (type, fn) => { listeners[type] = fn; } },
    setTimeout: fn => timers.push(fn),
    localStorage: { setItem() {} }, sessionStorage: { setItem() {} },
  });
  vm.runInContext(fs.readFileSync(new URL('../tools/partial-care.js', import.meta.url), 'utf8'), ctx);
  ctx.careCopyText = text => copies.push(text);
  vm.runInContext(`
    care.data = { ok:true, today:'2026-12-24', plans:[
      {day:'2026-12-24',recipients:[
        {id:1,name:'첫 고객',phone:'01011112222',ready:true},
        {id:2,name:'번호 없음',phone:'',ready:false},
        {id:3,name:'둘째 고객',phone:'01033334444',ready:false},
        {id:4,name:'마지막 고객',phone:'01055556666',ready:false}
      ]},
      {day:'2026-12-24',recipients:[{id:1,phone:'01011112222',ready:true}]},
      {day:'2026-12-25',recipients:[{id:5,phone:'01077778888',ready:true}]}
    ]};
    careSyncPopupDay();
  `, ctx);
  const run = code => vm.runInContext(code, ctx);
  const click = () => {
    const link = {};
    const event = { target: { closest: () => link }, preventDefault() { this.prevented = true; } };
    ctx.carePopupSmsClick(event);
    return { link, event };
  };
  return { ctx, run, click, listeners, copies };
}

test('전체 선택·해제와 개별 선택은 오늘의 중복 제거 명단에만 적용된다', () => {
  const { ctx, run, listeners } = fixture();
  assert.equal(run('careTodayTargets().length'), 4);
  assert.equal(run('carePopupQueue().checked.length'), 1);
  ctx.carePopupSelectAll(true);
  assert.equal(run('carePopupQueue().checked.length'), 4);
  assert.equal(run('care.checked[5]'), undefined);
  const box = { dataset: { careCheck: '3' }, checked: false };
  listeners.change({ target: { closest: () => box } });
  assert.equal(run('carePopupQueue().checked.length'), 3);
  ctx.carePopupSelectAll(false);
  assert.equal(run('carePopupQueue().checked.length'), 0);
  box.checked = true;
  listeners.change({ target: { closest: () => box } });
  assert.equal(run('carePopupQueue().checked.length'), 1);
});

test('한 명 선택은 수정 문구로 즉시 개인 sms 링크를 열고 순차 UI를 시작하지 않는다', () => {
  const { run, click, copies } = fixture();
  run("care.edits[1]='직접 수정한 문구 & 줄바꿈\\n안녕하세요';");
  const { link, event } = click();
  assert.equal(event.prevented, undefined);
  assert.equal(link.href, 'sms:01011112222?body=' + encodeURIComponent('직접 수정한 문구 & 줄바꿈\n안녕하세요'));
  assert.deepEqual(copies, ['직접 수정한 문구 & 줄바꿈\n안녕하세요']);
  assert.equal(run('care.sequenceActive'), false);
  assert.equal(run('care.clicked[1]'), true);
});

test('여러 명은 한 클릭에 한 명씩 열고 건너뛰기·완료·재선택을 공유한다', () => {
  const { ctx, run, click, copies } = fixture();
  ctx.carePopupSelectAll(true);
  assert.ok(click().link.href.startsWith('sms:01011112222?body='));
  assert.equal(run('care.sequenceActive'), true);
  assert.equal(run('carePopupQueue().next.id'), 3);
  assert.equal(run('carePopupQueue().sendable.length'), 3);
  ctx.carePopupSkip();
  assert.equal(run('carePopupQueue().next.id'), 4);
  assert.equal(run('care.clicked[3]'), undefined);
  assert.equal(copies.length, 1, '건너뛰기는 문자 링크를 열거나 복사하지 않는다');
  assert.ok(click().link.href.startsWith('sms:01055556666?body='));
  assert.equal(run('carePopupQueue().opened'), 2);
  assert.equal(run('carePopupQueue().skipped'), 1);
  assert.equal(click().event.prevented, true);
  ctx.carePopupFinish();
  assert.equal(run('care.sequenceActive'), false);
  assert.equal(run('care.clicked[1] && care.clicked[4]'), true);
  ctx.carePopupSelectAll(true);
  assert.equal(run('carePopupQueue().next.id'), 3, '다시 전체 선택하면 건너뛴 고객부터 재시도');
  assert.ok(click().link.href.startsWith('sms:01033334444?body='));
  assert.equal(run('care.clicked[2]'), undefined, '번호 없는 고객을 열었음으로 기록하지 않는다');
});

test('진행 도중 선택 해제·문구 수정·새로고침·다음 날 초기화가 반영된다', () => {
  const { ctx, run, click, listeners } = fixture();
  ctx.carePopupSelectAll(true);
  click();
  listeners.change({ target: { closest: () => ({ dataset: { careCheck: '3' }, checked: false }) } });
  run("care.edits[4]='마지막 고객 수정 문구';");
  ctx.careSyncPopupDay();
  assert.equal(run('care.clicked[1]'), true, '같은 날 새로고침은 진행 상태 보존');
  assert.equal(click().link.href, 'sms:01055556666?body=' + encodeURIComponent('마지막 고객 수정 문구'));
  ctx.carePopupSelectAll(false);
  assert.equal(click().event.prevented, true);
  assert.equal(run('care.sequenceActive'), false);
  run("care.data.today='2026-12-25'; careSyncPopupDay();");
  for (const key of ['checked', 'clicked', 'skipped']) assert.equal(run(`Object.keys(care.${key}).length`), 0);
  assert.equal(run('carePopupQueue().next.id'), 5);
});
