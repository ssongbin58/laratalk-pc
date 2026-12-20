// 고객관리센터(customer.db) 읽기 전용 연동 검증
//   node --test test/
//
//   · customer.db 에는 절대 쓰지 않는다(readOnly 연결만).
//   · 검증은 모두 임시 폴더에 만든 SQLite 파일로 한다 — 실제 고객 자료를 건드리지 않는다.

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import * as care from '../lib/customer-care.mjs';

/* ── 검증용 임시 DB ─────────────────────────────────────────────────── */

const TODAY = '2026-12-11';
const NOW = new Date('2026-12-11T10:00:00+09:00');

function makeDb(options = {}) {
  const { wal = false, withSends = true, withAnniversaries = true, withNames = true, withRules = true, withSettings = true, withProfile = false } = options;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'care-test-'));
  const file = path.join(dir, 'customer.db');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      vehicle_model TEXT NOT NULL DEFAULT '',
      delivery_date TEXT NULL,
      message_consent TEXT NOT NULL DEFAULT '미확인',
      last_message_date TEXT NULL,
      deleted_at TEXT NULL
    );
    CREATE TABLE care_plans (key TEXT PRIMARY KEY, rule TEXT NOT NULL, name TEXT NOT NULL, day TEXT NOT NULL, template TEXT NOT NULL, state TEXT NOT NULL DEFAULT '검토 대기', schedule_id INTEGER);
  `);
  if (withRules) db.exec('CREATE TABLE care_rules (key TEXT PRIMARY KEY, name TEXT NOT NULL, template TEXT NOT NULL, enabled INTEGER NOT NULL)');
  if (withSettings) db.exec('CREATE TABLE care_planner_settings (id INTEGER PRIMARY KEY, json TEXT NOT NULL)');
  if (withSends) db.exec("CREATE TABLE care_plan_sends (plan TEXT NOT NULL, phone TEXT NOT NULL, customer_id INTEGER NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL, mid TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, PRIMARY KEY(plan,phone))");
  if (withNames) db.exec('CREATE TABLE customer_message_names (customer_id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  if (withAnniversaries) db.exec('CREATE TABLE customer_anniversaries (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL, name TEXT NOT NULL, day TEXT NOT NULL, yearly INTEGER NOT NULL, deleted_at TEXT)');
  if (withProfile) db.exec("CREATE TABLE user_profile (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
  if (wal) db.exec('PRAGMA journal_mode=WAL');
  return { dir, file, db };
}

function addCustomer(db, { name, phone, vehicleModel = '', deliveryDate = null, consent = '동의', lastMessageDate = null, deletedAt = null }) {
  const row = db
    .prepare('INSERT INTO customers(name,phone,vehicle_model,delivery_date,message_consent,last_message_date,deleted_at) VALUES(?,?,?,?,?,?,?)')
    .run(name, phone, vehicleModel, deliveryDate, consent, lastMessageDate, deletedAt);
  return Number(row.lastInsertRowid);
}

function addPlan(db, { key, rule, name, day, template, state = '검토 대기' }) {
  db.prepare('INSERT INTO care_plans(key,rule,name,day,template,state) VALUES(?,?,?,?,?,?)').run(key, rule, name, day, template, state);
}

function addRule(db, { key, name, template, enabled = 1 }) {
  db.prepare('INSERT INTO care_rules(key,name,template,enabled) VALUES(?,?,?,?)').run(key, name, template, enabled);
}

function addSend(db, { plan, phone, customerId = 0, state = 'accepted' }) {
  db.prepare('INSERT INTO care_plan_sends(plan,phone,customer_id,body,state,created) VALUES(?,?,?,?,?,?)').run(plan, phone, customerId, '', state, new Date().toISOString());
}

function plan(result, key) {
  const found = result.plans.find((p) => p.key === key);
  assert.ok(found, `${key} 계획이 결과에 있어야 한다: ${JSON.stringify(result.plans.map((p) => p.key))}`);
  return found;
}

function phones(p) {
  return p.recipients.map((r) => r.phone).sort();
}

const T = {
  m1: '{고객명} 고객님, 차량과 함께한 첫 한 달은 어떠셨나요? {담당자} 드림',
  m3: '{고객명} 고객님, 3개월 되었습니다. {담당자} 드림',
  m6: '{고객명} 고객님, 반년 되었습니다. {담당자} 드림',
  year: '{고객명} 고객님, 출고 {경과년}주년을 맞았습니다. {담당자} 드림',
  monthly: '{고객명} 고객님, 이번 달도 건강하시길. {담당자} 드림',
  anniversary: '{고객명} 고객님, {기념일}을 축하드립니다. {담당자} 드림',
};

/* ── 경로·전화번호·이름 도우미 ──────────────────────────────────────── */

test('경로: 환경변수 → 설정 파일 → 기본 경로 순서로 고른다', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'care-home-'));
  try {
    assert.equal(care.resolveDbPath({ env: {}, home }).path, care.DEFAULT_DB_PATH);
    assert.match(care.DEFAULT_DB_PATH, /고객관리센터_데이터[\\/]customer\.db$/);

    fs.writeFileSync(path.join(home, 'customer-db-path'), 'D:\\다른곳\\customer.db\n', 'utf8');
    assert.deepEqual(care.resolveDbPath({ env: {}, home }), { path: 'D:\\다른곳\\customer.db', source: 'settings' });

    fs.writeFileSync(path.join(home, 'customer-db.json'), JSON.stringify({ path: 'D:\\json\\customer.db' }), 'utf8');
    assert.deepEqual(care.resolveDbPath({ env: {}, home }), { path: 'D:\\json\\customer.db', source: 'settings' });

    assert.deepEqual(care.resolveDbPath({ env: { RARATALK_CUSTOMER_DB: 'E:\\env\\customer.db' }, home }), {
      path: 'E:\\env\\customer.db',
      source: 'env',
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('전화번호: 하이픈·+82 를 숫자 010 으로 맞춘다', () => {
  assert.equal(care.normalizePhone('010-1111-2222'), '01011112222');
  assert.equal(care.normalizePhone('+82 10-1111-2222'), '01011112222');
  assert.equal(care.normalizePhone('821011112222'), '01011112222');
  assert.equal(care.normalizePhone('0101111222'), '0101111222');
  assert.equal(care.normalizePhone(''), '');
});

test('문자용 이름: 한 토막일 때만 고르고, 애매하면 비운다', () => {
  assert.equal(care.suggestMessageName('홍길동'), '홍길동');
  assert.equal(care.suggestMessageName('홍길동 고객님'), '홍길동');
  assert.equal(care.suggestMessageName('홍길동 고객'), '홍길동');
  assert.equal(care.suggestMessageName('현대자동차 홍길동 고객님'), '홍길동');
  assert.equal(care.suggestMessageName('김 씨 부부 고객님'), '');
  assert.equal(care.suggestMessageName('010-1111-2222'), '');
});

/* ── DB 가 없을 때 ──────────────────────────────────────────────────── */

test('DB 가 없는 PC: 던지지 않고 "고객관리센터 DB가 이 PC에 없습니다 (경로 확인)" 만 돌려준다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'care-missing-'));
  const missing = path.join(dir, '없는폴더', 'customer.db');
  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: missing });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'db_missing');
    assert.match(out.error, /고객관리센터 DB가 이 PC에 없습니다/);
    assert.deepEqual(out.plans, []);
    assert.equal(out.dbPath, missing);
    assert.equal(fs.existsSync(missing), false, 'DB 파일을 새로 만들지 않는다');

    const search = await care.searchCustomers({ q: '홍', dbPath: missing });
    assert.equal(search.ok, false);
    assert.equal(search.code, 'db_missing');
    assert.deepEqual(search.customers, []);

    // 빈 파일·다른 프로그램 DB 도 서버를 죽이지 않는다
    const empty = path.join(dir, 'empty', 'customer.db');
    fs.mkdirSync(path.dirname(empty), { recursive: true });
    fs.writeFileSync(empty, '');
    const out2 = await care.today({ today: TODAY, dbPath: empty });
    assert.equal(out2.ok, false);
    assert.equal(out2.code, 'db_empty');

    const other = path.join(dir, 'other.db');
    const foreign = new DatabaseSync(other);
    foreign.exec('CREATE TABLE memo (id INTEGER PRIMARY KEY, text TEXT)');
    foreign.close();
    const out3 = await care.today({ today: TODAY, dbPath: other });
    assert.equal(out3.ok, false);
    assert.equal(out3.code, 'not_care_db');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ── 읽기 전용 ──────────────────────────────────────────────────────── */

test('읽기 전용: customer.db 에 쓰려 하면 막히고, 읽어도 파일이 그대로다', async () => {
  const { dir, file, db } = makeDb();
  addCustomer(db, { name: '홍길동', phone: '010-1111-2222', deliveryDate: '2026-11-14' });
  addPlan(db, { key: 'm1:2026-12-14', rule: 'm1', name: '출고 후 1개월', day: '2026-12-14', template: T.m1 });
  db.close();
  const before = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const beforeStat = fs.statSync(file);

  try {
    const conn = await care.openCustomerDb(file);
    try {
      assert.equal(conn.readOnly, true);
      assert.throws(() => conn.db.prepare("INSERT INTO customers(name,phone) VALUES('x','01000000000')").run(), /readonly|read-only|SQLITE_READONLY/i);
      assert.throws(() => conn.db.exec('CREATE TABLE should_not_exist (id INTEGER)'), /readonly|read-only|SQLITE_READONLY/i);
      assert.throws(() => conn.db.prepare('DELETE FROM customers').run(), /readonly|read-only|SQLITE_READONLY/i);
    } finally {
      conn.close();
    }

    const out = await care.today({ today: TODAY, days: 3, dbPath: file });
    assert.equal(out.ok, true);
    assert.equal(out.readOnly, true);
    assert.equal(out.totalCustomers, 1);
    assert.equal(plan(out, 'm1:2026-12-14').readyCount, 1);

    const after = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(after, before, '읽기만 했으니 파일 내용이 같아야 한다');
    assert.equal(fs.statSync(file).mtimeMs, beforeStat.mtimeMs, '읽기만 했으니 수정 시각도 그대로다');
    assert.equal(fs.existsSync(file + '-journal'), false, '저널 파일을 만들지 않는다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('WAL 로 쓰는 중인 DB 도 읽을 수 있다(원본은 그대로)', async () => {
  const { dir, file, db } = makeDb({ wal: true });
  db.exec('PRAGMA wal_autocheckpoint=0');
  const id = addCustomer(db, { name: '김철수', phone: '010-2222-3333', deliveryDate: '2026-09-14' });
  addPlan(db, { key: 'm3:2026-12-14', rule: 'm3', name: '출고 후 3개월', day: '2026-12-14', template: T.m3 });
  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file });
    assert.equal(out.ok, true, JSON.stringify(out));
    const p = plan(out, 'm3:2026-12-14');
    assert.deepEqual(phones(p), ['01022223333']);
    assert.match(p.recipients[0].body, /김철수 고객님, 3개월 되었습니다\./);
    assert.equal(p.recipients[0].id, id);

    const search = await care.searchCustomers({ q: '김철', dbPath: file });
    assert.equal(search.ok, true);
    assert.equal(search.customers.length, 1);
    assert.equal(search.customers[0].phone, '01022223333');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ── 계획 매칭 ──────────────────────────────────────────────────────── */

test('계획 매칭: m1·m3·m6·연도 기념일 + 기간 밖·건너뜀·꺼진 규칙 제외', async () => {
  const { dir, file, db } = makeDb();
  addRule(db, { key: 'm1', name: '출고 후 1개월', template: T.m1 });
  addRule(db, { key: 'm3', name: '출고 후 3개월', template: T.m3 });
  addRule(db, { key: 'm6', name: '출고 후 6개월', template: T.m6 });
  addRule(db, { key: 'year', name: '출고 기념일', template: T.year });
  addRule(db, { key: 'monthly', name: '매월 전체 안부', template: T.monthly, enabled: 0 });

  addCustomer(db, { name: '홍길동', phone: '010-1111-2222', vehicleModel: '그랜저', deliveryDate: '2026-11-14' });
  addCustomer(db, { name: '김철수', phone: '010-2222-3333', vehicleModel: '투싼', deliveryDate: '2026-09-14' });
  addCustomer(db, { name: '이영희', phone: '010-3333-4444', vehicleModel: '코나', deliveryDate: '2026-06-14' });
  addCustomer(db, { name: '박민수', phone: '010-4444-5555', vehicleModel: '아반떼', deliveryDate: '2025-12-14' });
  addCustomer(db, { name: '최지우', phone: '010-5555-6666', vehicleModel: '쏘나타', deliveryDate: '2026-12-30' });

  addPlan(db, { key: 'm1:2026-12-14', rule: 'm1', name: '출고 후 1개월', day: '2026-12-14', template: T.m1 });
  addPlan(db, { key: 'm3:2026-12-14', rule: 'm3', name: '출고 후 3개월', day: '2026-12-14', template: T.m3 });
  addPlan(db, { key: 'm6:2026-12-14', rule: 'm6', name: '출고 후 6개월', day: '2026-12-14', template: T.m6 });
  addPlan(db, { key: 'year:2026-12-14', rule: 'year', name: '출고 기념일', day: '2026-12-14', template: T.year });
  // 기간 밖(오늘+10일) · 건너뜀 · 꺼진 규칙
  addPlan(db, { key: 'm1:2026-12-21', rule: 'm1', name: '출고 후 1개월', day: '2026-12-21', template: T.m1 });
  addPlan(db, { key: 'm3:2026-12-15', rule: 'm3', name: '출고 후 3개월', day: '2026-12-15', template: T.m3, state: '건너뜀' });
  addPlan(db, { key: 'monthly:2026-12-11', rule: 'monthly', name: '매월 전체 안부', day: '2026-12-11', template: T.monthly });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.today, '2026-12-11');
    assert.equal(out.end, '2026-12-14');
    assert.equal(out.totalCustomers, 5);
    assert.deepEqual(
      out.plans.map((p) => p.key).sort(),
      ['m1:2026-12-14', 'm3:2026-12-14', 'm6:2026-12-14', 'year:2026-12-14'],
      '기간 밖·건너뜀·꺼진 규칙 계획은 빠진다',
    );

    assert.deepEqual(phones(plan(out, 'm1:2026-12-14')), ['01011112222']);
    assert.deepEqual(phones(plan(out, 'm3:2026-12-14')), ['01022223333']);
    assert.deepEqual(phones(plan(out, 'm6:2026-12-14')), ['01033334444']);

    const yearPlan = plan(out, 'year:2026-12-14');
    assert.deepEqual(phones(yearPlan), ['01044445555']);
    assert.equal(yearPlan.ruleName, '출고 기념일');
    assert.equal(yearPlan.day, '2026-12-14');
    assert.equal(yearPlan.readyCount, 1);
    assert.equal(yearPlan.totalCount, 1);
    assert.match(yearPlan.recipients[0].body, /박민수 고객님, 출고 1주년을 맞았습니다\. 김성빈 드림/);

    // 오늘(days=0)에는 12.14 계획이 안 보인다
    const onlyToday = await care.today({ today: TODAY, days: 0, dbPath: file, now: NOW });
    assert.deepEqual(onlyToday.plans, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('월 단위 안부: 삭제된 고객만 빼고 전체가 대상이다', async () => {
  const { dir, file, db } = makeDb();
  addRule(db, { key: 'monthly', name: '매월 전체 안부', template: T.monthly });
  addCustomer(db, { name: '홍길동', phone: '010-1111-2222' });
  addCustomer(db, { name: '김철수', phone: '010-2222-3333' });
  addCustomer(db, { name: '지운고객', phone: '010-9999-0000', deletedAt: '2026-01-01T00:00:00' });
  addPlan(db, { key: 'monthly:2026-12-11', rule: 'monthly', name: '매월 전체 안부', day: '2026-12-11', template: T.monthly });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    assert.equal(out.ok, true);
    assert.equal(out.totalCustomers, 2, '삭제된 고객은 전체 수에서도 뺀다');
    const p = plan(out, 'monthly:2026-12-11');
    assert.deepEqual(phones(p), ['01011112222', '01022223333']);
    assert.equal(p.totalCount, 2);
    assert.equal(p.readyCount, 2);
    assert.equal(p.truncated, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ── 발송 가능 여부 ─────────────────────────────────────────────────── */

test('지휘소 오늘 집계: 계획 중복·명단 잘림·미동의를 고려해 고객별로 센다', async () => {
  const {dir,file,db}=makeDb();
  addCustomer(db,{name:'고객가',phone:'01011112222'});
  addCustomer(db,{name:'고객나',phone:'01022223333',consent:'미확인'});
  for(const rule of ['monthly','season']) addPlan(db,{key:rule+':'+TODAY,rule,name:rule,day:TODAY,template:'안녕하세요'});
  db.close();
  try {
    const out=await care.today({today:TODAY,days:0,dbPath:file,now:NOW,limit:1});
    assert.equal(out.ok,true);
    assert.equal(out.plans.length,2);
    assert.ok(out.plans.every(p=>p.truncated));
    assert.equal(out.todayCustomerCount,2);
    assert.equal(out.todayReadyCustomerCount,1);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('발송 가능 판정: 동의·번호·중복·기발송·최근 문자를 사유로 막는다', async () => {
  const { dir, file, db } = makeDb();
  addRule(db, { key: 'monthly', name: '매월 전체 안부', template: T.monthly });
  addCustomer(db, { name: '준비된고객', phone: '010-1111-2222' });
  addCustomer(db, { name: '미동의고객', phone: '010-2222-3333', consent: '미확인' });
  addCustomer(db, { name: '번호이상고객', phone: '1234' });
  addCustomer(db, { name: '중복하나', phone: '010-4444-5555' });
  addCustomer(db, { name: '중복둘', phone: '010-4444-5555' });
  addCustomer(db, { name: '기발송고객', phone: '010-6666-7777' });
  addCustomer(db, { name: '최근문자고객', phone: '010-8888-9999', lastMessageDate: '2026-12-09' });
  addCustomer(db, { name: '오래전고객', phone: '010-1010-2020', lastMessageDate: '2026-12-01' });
  addPlan(db, { key: 'monthly:2026-12-11', rule: 'monthly', name: '매월 전체 안부', day: '2026-12-11', template: T.monthly });
  addSend(db, { plan: 'monthly:2026-12-11', phone: '01066667777', state: 'accepted' });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    const p = plan(out, 'monthly:2026-12-11');
    const byName = Object.fromEntries(p.recipients.map((r) => [r.name, r]));
    const reason = (name) => byName[name] && byName[name].reason;

    assert.equal(byName['준비된고객'].ready, true, '준비된 고객은 보낼 수 있다');
    assert.equal(reason('준비된고객'), '');
    assert.equal(reason('미동의고객'), '수신 동의 확인');
    assert.equal(reason('번호이상고객'), '전화번호 확인');
    assert.equal(reason('중복하나'), '같은 번호의 고객 중복');
    assert.equal(reason('중복둘'), '같은 번호의 고객 중복');
    assert.equal(reason('기발송고객'), '문자 접수 완료');
    assert.equal(reason('최근문자고객'), '최근 문자 · 최소 간격 적용');
    assert.equal(byName['오래전고객'].ready, true, '7일이 지난 문자는 다시 보낼 수 있다');
    assert.equal(p.totalCount, 8);
    assert.equal(p.readyCount, 2, '준비된고객 + 오래전고객');
    assert.equal(p.recipients[0].ready, true, '발송 가능한 고객이 먼저 온다');
    assert.equal(
      p.recipients.findIndex((r) => !r.ready),
      2,
      '발송 가능한 고객 다음에 사유가 있는 고객이 온다',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('문구 치환: {고객명}은 저장된 문자용 이름 → 없으면 한 토막 이름, {담당자}는 프로필 이름', async () => {
  const { dir, file, db } = makeDb({ withProfile: true });
  db.prepare("INSERT INTO user_profile(id,name) VALUES(1,'김성빈')").run();
  addCustomer(db, { name: '홍길동 고객님', phone: '010-1111-2222' });
  const id = addCustomer(db, { name: '김철수 고객님', phone: '010-2222-3333' });
  db.prepare("INSERT INTO customer_message_names(customer_id,name) VALUES(?,'철수')").run(id);
  addCustomer(db, { name: '박 부부 고객님', phone: '010-4444-5555' });
  addPlan(db, { key: 'monthly:2026-12-11', rule: 'monthly', name: '매월 전체 안부', day: '2026-12-11', template: T.monthly });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    assert.equal(out.manager, '김성빈');
    const p = plan(out, 'monthly:2026-12-11');
    const byName = Object.fromEntries(p.recipients.map((r) => [r.name, r]));
    assert.equal(byName['홍길동 고객님'].body, '홍길동 고객님, 이번 달도 건강하시길. 김성빈 드림');
    assert.equal(byName['김철수 고객님'].body, '철수 고객님, 이번 달도 건강하시길. 김성빈 드림');
    assert.equal(byName['박 부부 고객님'].ready, false);
    assert.equal(byName['박 부부 고객님'].reason, '문자용 이름 확인');
    assert.match(byName['박 부부 고객님'].body, /\[이름 확인\] 고객님/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('고객 기념일: 그날이 되는 기념일만, {기념일} 이름이 문구에 들어간다', async () => {
  const { dir, file, db } = makeDb();
  addCustomer(db, { name: '홍길동', phone: '010-1111-2222' });
  addCustomer(db, { name: '김철수', phone: '010-2222-3333' });
  db.prepare("INSERT INTO customer_anniversaries(customer_id,name,day,yearly) VALUES(1,'생신','1980-12-14',1)").run();
  db.prepare("INSERT INTO customer_anniversaries(customer_id,name,day,yearly) VALUES(2,'결혼기념일','2015-12-14',1)").run();
  db.prepare("INSERT INTO customer_anniversaries(customer_id,name,day,yearly) VALUES(2,'집들이','2020-03-02',0)").run();
  addPlan(db, { key: 'anniversary:2026-12-14', rule: 'anniversary', name: '고객 기념일', day: '2026-12-14', template: T.anniversary });
  db.prepare("INSERT INTO customer_message_names(customer_id,name) VALUES(1,'길동')").run();
  db.prepare("INSERT INTO customer_message_names(customer_id,name) VALUES(2,'철수')").run();
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    const p = plan(out, 'anniversary:2026-12-14');
    assert.deepEqual(phones(p), ['01011112222', '01022223333']);
    const byPhone = Object.fromEntries(p.recipients.map((r) => [r.phone, r]));
    assert.equal(byPhone['01011112222'].body, '길동 고객님, 생신을 축하드립니다. 김성빈 드림');
    assert.equal(byPhone['01022223333'].body, '철수 고객님, 결혼기념일을 축하드립니다. 김성빈 드림');
    assert.equal(p.readyCount, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('선택 표가 없는 예전 DB: 이름·기념일 표가 없어도 동작한다(기본 이름 사용)', async () => {
  const { dir, file, db } = makeDb({ withNames: false, withAnniversaries: false, withRules: false, withSettings: false, withSends: false });
  addCustomer(db, { name: '홍길동', phone: '010-1111-2222', deliveryDate: '2026-11-14' });
  addPlan(db, { key: 'm1:2026-12-14', rule: 'm1', name: '출고 후 1개월', day: '2026-12-14', template: T.m1 });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.manager, '김성빈');
    const p = plan(out, 'm1:2026-12-14');
    assert.equal(p.ruleName, '출고 후 1개월');
    assert.equal(p.recipients[0].body, '홍길동 고객님, 차량과 함께한 첫 한 달은 어떠셨나요? 김성빈 드림');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('많은 고객: 응답은 앞에서 자르되 전체·발송가능 수는 정확히 센다', async () => {
  const { dir, file, db } = makeDb();
  const insert = db.prepare('INSERT INTO customers(name,phone,message_consent) VALUES(?,?,?)');
  for (let i = 0; i < 30; i++) insert.run('테스트' + String.fromCharCode(0xac00 + i), '010' + String(10000000 + i), '동의');
  addPlan(db, { key: 'monthly:2026-12-11', rule: 'monthly', name: '매월 전체 안부', day: '2026-12-11', template: T.monthly });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, limit: 10, now: NOW });
    const p = plan(out, 'monthly:2026-12-11');
    assert.equal(p.totalCount, 30);
    assert.equal(p.readyCount, 30);
    assert.equal(p.recipientCount, 10);
    assert.equal(p.truncated, true);
    assert.equal(p.recipients.length, 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ── 고객 검색 ──────────────────────────────────────────────────────── */

test('고객 검색: 이름·전화번호·차종으로 찾고, 삭제 고객은 빼고, 최대 50명', async () => {
  const { dir, file, db } = makeDb();
  addCustomer(db, { name: '홍길동', phone: '010-1111-2222', vehicleModel: '그랜저' });
  addCustomer(db, { name: '홍길순', phone: '010-6279-1680', vehicleModel: '투싼' });
  addCustomer(db, { name: '김철수', phone: '010-3333-4444', vehicleModel: '그랜저 하이브리드' });
  addCustomer(db, { name: '지운홍길동', phone: '010-9999-0000', vehicleModel: '그랜저', deletedAt: '2026-01-01T00:00:00' });
  const insert = db.prepare('INSERT INTO customers(name,phone,vehicle_model) VALUES(?,?,?)');
  for (let i = 0; i < 60; i++) insert.run('검색고객' + i, '010' + String(20000000 + i), '아반떼');
  db.close();

  try {
    const byName = await care.searchCustomers({ q: '홍길', dbPath: file });
    assert.equal(byName.ok, true);
    assert.deepEqual(byName.customers.map((c) => c.name).sort(), ['홍길동', '홍길순']);

    const byPhone = await care.searchCustomers({ q: '6279', dbPath: file });
    assert.deepEqual(byPhone.customers.map((c) => c.name), ['홍길순']);
    assert.equal(byPhone.customers[0].phone, '01062791680');

    const byPhoneHyphen = await care.searchCustomers({ q: '010-6279', dbPath: file });
    assert.deepEqual(byPhoneHyphen.customers.map((c) => c.name), ['홍길순']);

    const byCar = await care.searchCustomers({ q: '그랜저', dbPath: file });
    assert.deepEqual(byCar.customers.map((c) => c.name).sort(), ['김철수', '홍길동'], '삭제된 고객은 빠진다');

    const many = await care.searchCustomers({ q: '검색고객', dbPath: file });
    assert.equal(many.total, 60);
    assert.equal(many.customers.length, care.MAX_SEARCH);

    const empty = await care.searchCustomers({ q: '   ', dbPath: file });
    assert.equal(empty.ok, true);
    assert.deepEqual(empty.customers, []);

    const wildcard = await care.searchCustomers({ q: '%', dbPath: file });
    assert.equal(wildcard.ok, true);
    assert.equal(wildcard.customers.length, 0, 'LIKE 와일드카드는 글자 그대로 찾는다');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ── 2017년 이후 출고 필터 · 계절 안부 톤 ─────────────────────────────── */

test('안부 대상: 2017-01-01 이후 출고 고객만 기본 포함, 이전 고객은 토글로 포함한다', async () => {
  const { dir, file, db } = makeDb();
  addCustomer(db, { name: '옛고객', phone: '010-1111-0001', deliveryDate: '2016-12-31' });
  addCustomer(db, { name: '경계고객', phone: '010-1111-0002', deliveryDate: '2017-01-01' });
  addCustomer(db, { name: '최근고객', phone: '010-1111-0003', deliveryDate: '2024-05-10' });
  addCustomer(db, { name: '날짜없음', phone: '010-1111-0004', deliveryDate: null });
  addPlan(db, { key: 'monthly:2026-12-11', rule: 'monthly', name: '매월 전체 안부', day: '2026-12-11', template: T.monthly });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    assert.equal(out.careSince, '2017-01-01');
    assert.equal(out.includeBefore2017, false);
    assert.equal(out.excludedBefore2017Count, 1, '2016-12-31 출고 1명만 기본 제외');
    assert.equal(out.totalCustomers, 4);
    assert.equal(out.eligibleCustomers, 3);
    const p = plan(out, 'monthly:2026-12-11');
    assert.deepEqual(phones(p), ['01011110002', '01011110003', '01011110004']);
    assert.equal(p.recipients.find((r) => r.name === '경계고객').before2017, false);
    assert.equal(p.recipients.find((r) => r.name === '날짜없음').before2017, false, '출고일이 없으면 제외하지 않는다');

    const all = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW, includeBefore2017: true });
    assert.equal(all.includeBefore2017, true);
    assert.equal(all.excludedBefore2017Count, 0);
    const allPlan = plan(all, 'monthly:2026-12-11');
    assert.deepEqual(phones(allPlan), ['01011110001', '01011110002', '01011110003', '01011110004']);
    assert.equal(allPlan.recipients.find((r) => r.name === '옛고객').before2017, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('안부 톤: 계절·자연스러운 기본 문구와 5개 시즌 프리셋을 주고, N년차 문구를 쓰지 않는다', async () => {
  const { dir, file, db } = makeDb();
  addCustomer(db, { name: '홍길동', phone: '010-1111-2222', deliveryDate: '2023-03-02' });
  addPlan(db, { key: 'monthly:2026-12-11', rule: 'monthly', name: '매월 전체 안부', day: '2026-12-11', template: '{고객명} 고객님, 출고하신지 {경과년}년차 되셨습니다. {담당자} 드림' });
  db.close();

  try {
    const out = await care.today({ today: TODAY, days: 3, dbPath: file, now: NOW });
    assert.deepEqual(out.tones.map((t) => t.id), ['daily', 'seollal', 'spring', 'monsoon', 'chuseok', 'winter']);
    assert.ok(out.tones.every((t) => t.label && t.template));
    const byId = Object.fromEntries(out.tones.map((t) => [t.id, t]));
    assert.match(byId.daily.template, /날씨가 많이 춥네요/);
    assert.match(byId.daily.template, /함께하신 시간이 벌써 많이 흐르셨네요/);
    assert.ok(!/\{경과년\}|년차/.test(byId.daily.template), 'N년차 문구를 쓰지 않는다');

    const r = plan(out, 'monthly:2026-12-11').recipients[0];
    assert.equal(r.alias, '홍길동');
    assert.equal(
      r.toneBody,
      '안녕하세요 홍길동 고객님, 날씨가 많이 춥네요. 잘 지내고 계시지요? 저랑 함께하신 시간이 벌써 많이 흐르셨네요. 현대자동차 김성빈입니다.',
    );
    // 계획 원문(고객관리센터 문구)은 body 로 그대로 남는다
    assert.match(r.body, /출고하신지 3년차/);

    // 이름이 없으면 '고객님'만 남긴다
    assert.equal(
      care.renderTone(byId.spring.template, { alias: '', manager: '김성빈' }),
      '꽃피는 봄이 찾아왔습니다, 고객님. 환절기 감기 조심하시고 좋은 일만 가득하시길 바랍니다. 현대자동차 김성빈입니다.',
    );
    assert.match(care.renderTone(byId.seollal.template, { alias: '철수', manager: '김성빈' }), /^새해 복 많이 받으세요, 철수 고객님\./);
    assert.match(care.renderTone(byId.monsoon.template, { alias: '철수', manager: '김성빈' }), /장마철 비소식/);
    assert.match(care.renderTone(byId.chuseok.template, { alias: '철수', manager: '김성빈' }), /한가위/);
    assert.match(care.renderTone(byId.winter.template, { alias: '철수', manager: '김성빈' }), /한파엔/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
