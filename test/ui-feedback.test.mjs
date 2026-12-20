import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function ui(file, api = async () => ({ ok: false })) {
  const nodes = new Map();
  for (const id of ['cxWorkStatus', 'cxTimer', 'dashNoteStatus', 'dashNoteSave']) {
    nodes.set(id, { textContent: '', dataset: {}, disabled: false });
  }
  const toasts = [];
  const timers = new Map();
  const intervals = new Map();
  let seq = 0;
  const ctx = vm.createContext({
    window: {},
    document: { getElementById: id => nodes.get(id) || null, addEventListener() {} },
    showToast: text => toasts.push(text),
    laraApi: api,
    setTimeout: fn => { const id = ++seq; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: fn => { const id = ++seq; intervals.set(id, fn); return id; },
    clearInterval: id => intervals.delete(id),
  });
  vm.runInContext(fs.readFileSync(new URL('../tools/' + file, import.meta.url), 'utf8'), ctx);
  return { run: code => vm.runInContext(code, ctx), nodes, toasts, timers, intervals };
}

test('코덱스 고정 배지: 경과 시간, 완료 1회 알림, 복원, 오류·중지', () => {
  const app = ui('partial-codex.js');
  const apply = job => app.run(`cxApplyJob(${JSON.stringify(job)}, { fromPoll: true })`);
  const job = { id: 'one', prompt: '', state: 'running', started_at: new Date(Date.now() - 5000).toISOString() };
  apply(job);
  const badge = app.nodes.get('cxWorkStatus');
  assert.match(badge.textContent, /🟡 코덱스 작업 중 \(5초\)/);
  app.run('cx.runningSince = Date.now() - 12000');
  for (const tick of app.intervals.values()) tick();
  assert.match(badge.textContent, /12초/);
  apply({ ...job, state: 'done', elapsed_ms: 15000 });
  assert.equal(badge.textContent, '✅ 작업 완료 (15초)');
  assert.equal(app.intervals.size, 0);
  apply({ ...job, state: 'done', elapsed_ms: 15000 });
  apply(job); // 늦게 도착한 실행 중 응답으로 완료 상태를 되돌리지 않는다.
  assert.equal(app.toasts.filter(text => text === '코덱스 작업이 완료되었어요!').length, 1);
  assert.equal(badge.dataset.state, 'done');
  for (const state of ['stopped', 'failed']) {
    apply({ ...job, id: state, state });
    assert.equal(badge.textContent, '⚠️ 오류·중지');
  }
  const restored = ui('partial-codex.js');
  restored.run(`cxApplyJob(${JSON.stringify({ ...job, state: 'done' })}, { fromPoll: true })`);
  assert.equal(restored.toasts.length, 0, '기존 완료 작업 복원은 새 완료 알림을 띄우지 않는다');
  app.run("cxTurnBegin('지시', '폴더', 'edit')");
  assert.equal(badge.dataset.state, 'running');
  app.run("cxShowTurnError('실행 실패')");
  assert.equal(badge.textContent, '⚠️ 오류·중지');
});

test('코덱스 조회 복구에서도 완료 알림은 한 번, 늦은 실행 응답은 무시', async () => {
  let fresh = { id: 'poll', state: 'done', elapsed_ms: 3000 };
  const app = ui('partial-codex.js', async () => ({ ok: true, data: { job: fresh } }));
  app.run("cxApplyJob({ id: 'poll', state: 'running' }, { fromPoll: true })");
  await app.run('cxCatchUpLog()');
  await app.run('cxCatchUpLog()');
  assert.equal(app.toasts.length, 1);
  fresh = { ...fresh, state: 'running' };
  await app.run('cxCatchUpLog()');
  assert.equal(app.nodes.get('cxWorkStatus').dataset.state, 'done');
});

function dashboard(api) {
  const app = ui('partial-dashboard.js', (path, opts) => opts ? api(opts.body) : Promise.resolve({ ok: false }));
  app.run("dash.doc = { events: [], tasks: [], leads: [], note: '' }; dashRenderNoteStatus()");
  return app;
}

const saved = note => ({ ok: true, data: { dashboard: { events: [], tasks: [], leads: [], note } } });

test('메모: debounce 유지, 수동 저장 즉시 실행, 성공 상태·토스트', async () => {
  const bodies = [];
  const app = dashboard(async body => { bodies.push(body); return saved(body.note); });
  const status = app.nodes.get('dashNoteStatus');
  assert.equal(status.textContent, '저장됨');
  app.run("dashNoteChanged('자동 저장')");
  assert.equal(status.textContent, '수정 중…');
  assert.equal(bodies.length, 0);
  await [...app.timers.values()][0]();
  assert.equal(bodies[0].note, '자동 저장');
  assert.equal(status.textContent, '저장됨');
  assert.equal(app.toasts.length, 0);
  app.run("dashNoteChanged('버튼 저장')");
  await app.run("dashAct('save-note')");
  assert.equal(app.timers.size, 0, '수동 저장은 대기 중 자동 저장을 취소한다');
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].note, '버튼 저장');
  assert.equal(status.textContent, '저장됨');
  assert.deepEqual(app.toasts, ['메모를 저장했어요']);
});

test('메모: 저장 중 입력·SSE에도 최신 입력 보존, 쓰기 순서 유지', async () => {
  const pending = [];
  const app = dashboard(body => new Promise(resolve => pending.push({ body, resolve })));
  app.run("dashNoteChanged('이전')");
  const first = app.run('dashSaveNote(true)');
  await Promise.resolve();
  app.run("dashNoteChanged('최신'); dashOnServer({ events: [], tasks: [], leads: [], note: '서버 이전값' })");
  assert.equal(app.run('dash.doc.note'), '최신');
  const second = app.run('dashSaveNote(true)');
  assert.equal(pending.length, 1, '이전 요청 완료 전 다음 요청을 보내지 않는다');
  pending[0].resolve(saved('이전'));
  await first;
  assert.equal(app.run('dash.doc.note'), '최신');
  assert.equal(app.nodes.get('dashNoteStatus').textContent, '수정 중…');
  assert.equal(app.toasts.length, 0, '새 입력이 있으면 이전 요청의 성공 토스트를 띄우지 않는다');
  await Promise.resolve();
  assert.equal(pending[1].body.note, '최신');
  pending[1].resolve(saved('최신'));
  await second;
  assert.equal(app.nodes.get('dashNoteStatus').textContent, '저장됨');
});

test('메모: 실패 표시와 재시도, 일정 저장 응답이 새 입력을 덮지 않는다', async () => {
  let fail = true;
  const app = dashboard(async body => fail ? { ok: false } : saved(body.note));
  app.run("dashNoteChanged('보존할 메모')");
  await app.run('dashSaveNote(true)');
  assert.equal(app.nodes.get('dashNoteStatus').dataset.state, 'error');
  assert.ok(!app.toasts.includes('메모를 저장했어요'));
  fail = false;
  await app.run('dashSaveNote(true)');
  assert.equal(app.nodes.get('dashNoteStatus').textContent, '저장됨');
  let resolveCommit;
  const race = dashboard(() => new Promise(resolve => { resolveCommit = resolve; }));
  const commit = race.run("dashCommit({ events: [], tasks: [{ text: '할 일' }], leads: [], note: '' })");
  await Promise.resolve();
  race.run("dashNoteChanged('새 메모')");
  resolveCommit(saved(''));
  await commit;
  assert.equal(race.run('dash.doc.note'), '새 메모');
  assert.equal(race.nodes.get('dashNoteStatus').textContent, '수정 중…');
});

test('메모 저장 응답은 그 사이 추가한 할 일을 덮지 않는다', async () => {
  const pending = [];
  const app = dashboard(body => new Promise(resolve => pending.push({ body, resolve })));
  app.run("dashNoteChanged('메모')");
  const note = app.run('dashSaveNote(true)');
  await Promise.resolve();
  const task = app.run("dashCommit({ ...dash.doc, tasks: [{ id: 'new', text: '새 할 일' }] })");
  pending[0].resolve(saved('메모'));
  await note;
  assert.equal(app.run('dash.doc.tasks[0].text'), '새 할 일');
  await Promise.resolve();
  pending[1].resolve({ ok: true, data: { dashboard: pending[1].body.dashboard } });
  await task;
  assert.equal(app.run('dash.doc.tasks[0].text'), '새 할 일');
});

test('체크리스트 저장 실패: 이전 목록을 복원하고 입력 중 메모는 보존한다', async()=>{
  const app=dashboard(async()=>({ok:false}));
  app.run("dashNoteChanged('보존할 메모')");
  const ok=await app.run("dashCommit({ ...dash.doc, tasks: [{id:'unsaved',text:'저장 실패'}] })");
  assert.equal(ok,false);
  assert.equal(app.run('dash.doc.tasks.length'),0);
  assert.equal(app.run('dash.doc.note'),'보존할 메모');
});
