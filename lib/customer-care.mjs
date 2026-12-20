// 고객관리센터(customer.db) 읽기 전용 연동
//   · 김성빈 님의 고객관리센터 데스크톱 프로그램이 쓰는 SQLite 파일을 '읽기만' 한다.
//   · 쓰기·수정·CREATE 를 절대 하지 않는다. Node.js 내장 node:sqlite 의 readOnly 연결만 쓴다.
//   · DB 가 없는 PC(집 PC·경로 미설정)에서도 던지지 않고 안내 문구를 담은 결과를 돌려준다.
//
//   경로 정하기(위에서부터 먼저 맞는 것)
//     1) 환경변수 RARATALK_CUSTOMER_DB
//     2) 데이터 폴더의 customer-db.json  { "path": "D:\\...\\customer.db" }
//     3) 데이터 폴더의 customer-db-path  (파일 안 첫 줄에 경로)
//     4) 기본 경로 DEFAULT_DB_PATH
//
//   화면(📋 안부 · 고객 탭)이 부르는 두 가지
//     · today({ days })      오늘부터 N일 안의 안부 계획 + 추천 고객 + 개인별 문구
//     · searchCustomers({ q })  이름·전화번호·차종 빠른 검색

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_DB_PATH = 'D:\\성빈프로그램폴더\\고객관리센터_데이터\\customer.db';
export const DB_MISSING_MESSAGE = '고객관리센터 DB가 이 PC에 없습니다 (경로 확인)';
export const DEFAULT_MANAGER = '김성빈';
export const MAX_SEARCH = 50;
export const DEFAULT_RECIPIENT_LIMIT = 400;
/** 기본 안부 대상: 이 날 이후 출고 고객만 포함한다(그 전 고객은 토글로 볼 수 있다). */
export const CARE_SINCE = '2017-01-01';

/**
 * 안부 문구 프리셋 — 딱딱한 '출고 N년차' 문구 대신 계절·자연스러운 안부 톤을 기본으로 쓴다.
 * {고객명} 자리에는 저장된 문자용 이름(없으면 한 토막 이름), {담당자} 자리에는 담당자 이름이 들어간다.
 */
export const CARE_TONES = [
  {
    id: 'daily',
    label: '일상·계절 안부',
    note: '계절 인사로 자연스럽게 안부를 전합니다 (기본 문구)',
    template: '안녕하세요 {고객명} 고객님, 날씨가 많이 춥네요. 잘 지내고 계시지요? 저랑 함께하신 시간이 벌써 많이 흐르셨네요. 현대자동차 {담당자}입니다.',
  },
  {
    id: 'seollal',
    label: '설날',
    note: '새해 인사·설 명절 안부',
    template: '새해 복 많이 받으세요, {고객명} 고객님. 따뜻한 설 명절 보내시고 온 가족이 건강하시길 바랍니다. 새해에도 현대자동차 {담당자}가 함께하겠습니다.',
  },
  {
    id: 'spring',
    label: '봄맞이',
    note: '봄꽃·환절기 안부',
    template: '꽃피는 봄이 찾아왔습니다, {고객명} 고객님. 환절기 감기 조심하시고 좋은 일만 가득하시길 바랍니다. 현대자동차 {담당자}입니다.',
  },
  {
    id: 'monsoon',
    label: '장마철',
    note: '장마철 빗길 안전 안부',
    template: '장마철 비소식이 이어지네요, {고객명} 고객님. 빗길 운전 조심하시고 늘 안전운전하세요. 현대자동차 {담당자}입니다.',
  },
  {
    id: 'chuseok',
    label: '추석',
    note: '한가위 명절 안부',
    template: '풍성한 한가위 보내세요, {고객명} 고객님. 가족과 함께하는 명절이 더 따뜻하시길 바랍니다. 현대자동차 {담당자}입니다.',
  },
  {
    id: 'winter',
    label: '한파·연말',
    note: '한파·연말 안부',
    template: '찬바람이 부쩍 차가워졌네요, {고객명} 고객님. 한파엔 따뜻하게 입으시고 건강하게 연말 보내세요. 현대자동차 {담당자}입니다.',
  },
];

export function careTone(id) {
  return CARE_TONES.find((t) => t.id === id) || CARE_TONES[0];
}

/** 안부 톤 문구에 이름·담당자를 채운다. 이름이 없으면 '고객님'만 남긴다. */
export function renderTone(template, { alias = '', manager = '' } = {}) {
  let text = String(template == null ? '' : template);
  const name = String(alias || '').trim();
  if (name) {
    text = text.replace(/\{고객명\}\s*고객님/g, name + ' 고객님').replace(/\{고객명\}/g, name);
  } else {
    text = text.replace(/\{고객명\}\s*고객님/g, '고객님').replace(/\{고객명\}\s*/g, '');
  }
  text = text.replace(/\{담당자\}/g, String(manager || '').trim() || '담당자');
  return text.replace(/\s{2,}/g, ' ').trim();
}

// care_rules 표를 읽을 수 없을 때만 쓰는 이름(고객관리센터 기본값과 같다).
const RULE_NAMES = {
  m1: '출고 후 1개월',
  m3: '출고 후 3개월',
  m6: '출고 후 6개월',
  year: '출고 기념일',
  anniversary: '고객 기념일',
  monthly: '매월 전체 안부',
  season: '계절 안부',
  seollal: '설 안부',
  chuseok: '추석 안부',
  end: '연말 안부',
  new: '새해 안부',
};
const DATED_RULES = new Set(['m1', 'm3', 'm6', 'year']);

/* ── 작은 날짜 계산 — 시간대·서머타임에 흔들리지 않게 UTC 로만 센다 ───────── */

const pad2 = (n) => String(n).padStart(2, '0');

function parseDay(value) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(value == null ? '' : value).trim());
  if (!m) return null;
  const p = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (!p.y || p.m < 1 || p.m > 12 || p.d < 1 || p.d > 31) return null;
  return p;
}

function dayString(p) {
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}

function toUtc(p) {
  return new Date(Date.UTC(p.y, p.m - 1, p.d));
}

function fromUtc(date) {
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function lastDayOfMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** .NET DateTime.AddMonths 와 같게, 그 달에 없는 날짜는 그 달 마지막 날로 당긴다. */
function addMonths(p, n) {
  const total = p.y * 12 + (p.m - 1) + n;
  const y = Math.floor(total / 12);
  const m = (total % 12) + 1;
  return { y, m, d: Math.min(p.d, lastDayOfMonth(y, m)) };
}

function addYears(p, n) {
  return addMonths(p, n * 12);
}

function addDays(p, n) {
  const date = toUtc(p);
  date.setUTCDate(date.getUTCDate() + n);
  return fromUtc(date);
}

function cmpDay(a, b) {
  if (a.y !== b.y) return a.y - b.y;
  if (a.m !== b.m) return a.m - b.m;
  return a.d - b.d;
}

function sameDay(a, b) {
  return !!a && !!b && cmpDay(a, b) === 0;
}

/** 오늘(이 PC 의 지역 날짜)을 {y,m,d} 로. */
export function localToday(now = new Date()) {
  return { y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() };
}

export function completedYears(delivery, day) {
  if (!delivery || !day) return null;
  if (cmpDay(delivery, day) > 0) return null;
  let years = day.y - delivery.y;
  if (cmpDay(addYears(delivery, years), day) > 0) years -= 1;
  return years;
}

/* ── 전화번호·문자용 이름 ─────────────────────────────────────────────── */

/** 숫자만 남기고 +82/82 국가번호를 0 으로 되돌린다(GoogleContactsSync.Normalize 호환). */
export function normalizePhone(raw) {
  let digits = String(raw == null ? '' : raw).replace(/[^0-9]/g, '');
  if (digits.startsWith('0082')) digits = digits.slice(4);
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('82')) digits = '0' + digits.slice(2);
  if (digits.length === 10 && digits.startsWith('10')) digits = '0' + digits;
  return digits;
}

const NAME_TOKENS_DROP = new Set(['현대자동차', '코나', '매장당직', '부부', '사고', '말리부']);

/** MessageNameStore.Suggest 와 같은 규칙 — 이름에서 부르기 좋은 한 토막만 고른다. */
export function suggestMessageName(full) {
  const clean = String(full == null ? '' : full).replace(/고객님|고객|형님|님/g, ' ');
  const tokens = (clean.match(/[가-힣]+/g) || [])
    .filter((t) => !NAME_TOKENS_DROP.has(t))
    .filter((t) => t.length >= 2 && t.length <= 4);
  return tokens.length === 1 ? tokens[0] : '';
}

/* ── 경로 정하기 ─────────────────────────────────────────────────────── */

function cleanPathValue(value) {
  const text = String(value == null ? '' : value).trim().replace(/^["']|["']$/g, '').trim();
  return text;
}

export function resolveDbPath({ env = process.env, home = null } = {}) {
  const fromEnv = cleanPathValue(env && env.RARATALK_CUSTOMER_DB);
  if (fromEnv) return { path: fromEnv, source: 'env' };

  if (home) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(home, 'customer-db.json'), 'utf8'));
      const value = [raw && raw.path, raw && raw.dbPath, raw && raw['customer-db-path'], raw && raw.customerDb]
        .map(cleanPathValue)
        .find(Boolean);
      if (value) return { path: value, source: 'settings' };
    } catch {}
    try {
      const value = cleanPathValue(fs.readFileSync(path.join(home, 'customer-db-path'), 'utf8').split(/\r?\n/)[0]);
      if (value) return { path: value, source: 'settings' };
    } catch {}
  }

  return { path: DEFAULT_DB_PATH, source: 'default' };
}

/* ── 열기(읽기 전용) ─────────────────────────────────────────────────── */

let sqliteModule = null;

/**
 * node:sqlite 는 Node 22.13+ 에 들어 있습니다. 오래된 Node 에서도 서버 전체가 죽지 않도록
 * 정적 import 대신 필요할 때 불러온다(실패하면 그 사실만 결과로 돌려준다).
 */
async function loadSqlite() {
  if (!sqliteModule) sqliteModule = await import('node:sqlite');
  return sqliteModule;
}

function careError(code, message, extra = {}) {
  const e = new Error(message);
  e.code = code;
  e.extra = extra;
  return e;
}

/**
 * customer.db 를 읽기 전용으로 연다.
 * WAL 파일이 잠겨(read-only 로는 -shm 을 만들 수 없어) 열리지 않으면,
 * 원본은 그대로 두고 임시 폴더에 복사본을 떠서 그것을 읽는다(원본에는 아무것도 쓰지 않는다).
 */
export async function openCustomerDb(dbPath) {
  if (!dbPath) throw careError('db_missing', DB_MISSING_MESSAGE, { dbPath: '' });
  let stat = null;
  try {
    stat = fs.statSync(dbPath);
  } catch (e) {
    if (e && e.code === 'ENOENT') throw careError('db_missing', DB_MISSING_MESSAGE, { dbPath });
    throw careError('db_unreadable', '고객관리센터 DB를 읽을 수 없습니다 (경로·권한 확인)', { dbPath });
  }
  if (!stat.isFile()) {
    throw careError('db_missing', '고객관리센터 DB 파일이 아닙니다 (경로 확인)', { dbPath });
  }
  if (stat.size === 0) {
    throw careError('db_empty', '고객관리센터 DB 파일이 비어 있습니다 (경로 확인)', { dbPath });
  }

  const { DatabaseSync } = await loadSqlite().catch(() => {
    throw careError('sqlite_unavailable', '이 PC 의 Node.js 에서 고객관리센터 DB를 열 수 없습니다 (Node 22.13 이상 필요)');
  });

  let db = null;
  let tempDir = null;
  const openAt = (file) => new DatabaseSync(file, { readOnly: true });

  try {
    db = openAt(dbPath);
  } catch {
    // 원본이 잠겨 있으면(다른 프로그램이 쓰는 중) 복사본을 읽는다.
    try {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk-care-'));
      const copy = path.join(tempDir, 'customer.db');
      fs.copyFileSync(dbPath, copy);
      for (const suffix of ['-wal', '-shm']) {
        const side = dbPath + suffix;
        try {
          if (fs.existsSync(side)) fs.copyFileSync(side, copy + suffix);
        } catch {}
      }
      db = openAt(copy);
    } catch {
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch {}
      }
      throw careError('db_locked', '고객관리센터 DB를 열지 못했습니다 (프로그램이 쓰는 중인지 확인)', { dbPath });
    }
  }

  const close = () => {
    try {
      if (db) db.close();
    } catch {}
    db = null;
    if (tempDir) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true });
      } catch {}
      tempDir = null;
    }
  };

  try {
    if (!tableExists(db, 'customers')) {
      throw careError('not_care_db', '고객관리센터 DB가 아닙니다 (customers 표 없음)', { dbPath });
    }
  } catch (e) {
    close();
    throw e;
  }

  return { db, dbPath, tempDir, close, readOnly: true };
}

function withDb(dbPath, fn) {
  return openCustomerDb(dbPath).then(
    (conn) => {
      try {
        return fn(conn.db);
      } finally {
        conn.close();
      }
    },
  );
}

/* ── 표 읽기 도우미 ──────────────────────────────────────────────────── */

function tableExists(db, name) {
  try {
    return !!db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?").get(name);
  } catch {
    return false;
  }
}

function hasColumn(db, table, column) {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all();
    return rows.some((r) => String(r.name || '').toLowerCase() === column.toLowerCase());
  } catch {
    return false;
  }
}

function readManagerName(db) {
  if (!tableExists(db, 'user_profile')) return DEFAULT_MANAGER;
  for (const column of ['name', 'display_name', 'manager_name', 'nickname']) {
    if (!hasColumn(db, 'user_profile', column)) continue;
    try {
      const row = db.prepare(`SELECT ${column} AS v FROM user_profile ORDER BY rowid LIMIT 1`).get();
      const value = String((row && row.v) || '').trim();
      if (value) return value;
    } catch {}
  }
  return DEFAULT_MANAGER;
}

function readCooldownDays(db) {
  if (!tableExists(db, 'care_planner_settings')) return 7;
  try {
    const row = db.prepare('SELECT json FROM care_planner_settings WHERE id=1').get();
    if (!row || !row.json) return 7;
    const json = JSON.parse(row.json);
    const value = Number(json && (json.CooldownDays != null ? json.CooldownDays : json.cooldownDays));
    if (Number.isFinite(value) && value >= 1) return Math.min(365, Math.round(value));
  } catch {}
  return 7;
}

function readRules(db) {
  const rules = new Map();
  if (!tableExists(db, 'care_rules')) return rules;
  try {
    for (const row of db.prepare('SELECT key,name,enabled FROM care_rules').all()) {
      rules.set(String(row.key), { name: String(row.name || ''), enabled: Number(row.enabled) === 1 || row.enabled === true });
    }
  } catch {}
  return rules;
}

function readCustomers(db) {
  const list = [];
  const rows = db
    .prepare(
      "SELECT id,name,phone,vehicle_model,delivery_date,message_consent,last_message_date FROM customers WHERE deleted_at IS NULL",
    )
    .all();
  for (const row of rows) {
    list.push({
      id: Number(row.id),
      name: String(row.name == null ? '' : row.name),
      phoneRaw: String(row.phone == null ? '' : row.phone),
      phone: normalizePhone(row.phone),
      vehicleModel: String(row.vehicle_model == null ? '' : row.vehicle_model),
      deliveryDate: String(row.delivery_date == null ? '' : row.delivery_date),
      delivery: parseDay(row.delivery_date),
      messageConsent: String(row.message_consent == null ? '' : row.message_consent),
      lastMessage: parseDay(row.last_message_date),
    });
  }
  return list;
}

function readMessageNames(db) {
  const map = new Map();
  if (!tableExists(db, 'customer_message_names')) return map;
  try {
    for (const row of db.prepare('SELECT customer_id,name FROM customer_message_names').all()) {
      const name = String(row.name == null ? '' : row.name).trim();
      if (name) map.set(Number(row.customer_id), name);
    }
  } catch {}
  return map;
}

function readAnniversaries(db) {
  const list = [];
  if (!tableExists(db, 'customer_anniversaries')) return list;
  try {
    const rows = db
      .prepare(
        `SELECT a.id,a.customer_id,a.name,a.day,a.yearly
           FROM customer_anniversaries a JOIN customers c ON c.id=a.customer_id
          WHERE a.deleted_at IS NULL AND c.deleted_at IS NULL
          ORDER BY a.day,a.id`,
      )
      .all();
    for (const row of rows) {
      list.push({
        customerId: Number(row.customer_id),
        name: String(row.name == null ? '' : row.name),
        day: parseDay(row.day),
        yearly: Number(row.yearly) === 1 || row.yearly === true,
      });
    }
  } catch {}
  return list;
}

function readSentMap(db, planKey) {
  const map = new Map();
  if (!tableExists(db, 'care_plan_sends')) return map;
  try {
    for (const row of db.prepare('SELECT phone,state FROM care_plan_sends WHERE plan=?').all(planKey)) {
      map.set(String(row.phone), String(row.state == null ? '' : row.state));
    }
  } catch {}
  return map;
}

/** 최근 문자를 보낸 번호(문자 발송 기록 표가 있으면 함께 본다). */
function readRecentPhones(db, now, cooldownDays) {
  const set = new Set();
  if (!tableExists(db, 'aligo_requests')) return set;
  const cutoff = now.getTime() - cooldownDays * 86400000;
  try {
    const rows = db.prepare("SELECT receiver,created FROM aligo_requests WHERE state IN ('pending','accepted','unknown')").all();
    for (const row of rows) {
      const at = Date.parse(String(row.created || ''));
      if (Number.isFinite(at) && at > cutoff) set.add(normalizePhone(row.receiver));
    }
  } catch {}
  return set;
}

/* ── 계획 매칭 ───────────────────────────────────────────────────────── */

function anniversaryDue(a, planDay) {
  if (!a.day) return false;
  if (a.yearly) return planDay.y >= a.day.y && sameDay(addYears(a.day, planDay.y - a.day.y), planDay);
  return sameDay(a.day, planDay);
}

function dueAnniversaryNames(anniversaries, planDay) {
  const map = new Map();
  for (const a of anniversaries) {
    if (!anniversaryDue(a, planDay)) continue;
    const prev = map.get(a.customerId);
    map.set(a.customerId, prev ? prev + ' · ' + a.name : a.name);
  }
  return map;
}

/** CarePlanner.Matches 와 같은 규칙. */
function matches(customer, rule, planDay, dueMap) {
  if (rule === 'anniversary') return dueMap.has(customer.id);
  if (!DATED_RULES.has(rule)) return true;
  const d = customer.delivery;
  if (!d || cmpDay(d, planDay) >= 0) return false;
  if (rule === 'm1') return sameDay(addMonths(d, 1), planDay);
  if (rule === 'm3') return sameDay(addMonths(d, 3), planDay);
  if (rule === 'm6') return sameDay(addMonths(d, 6), planDay);
  return planDay.y > d.y && sameDay(addYears(d, planDay.y - d.y), planDay);
}

function renderBody(template, { alias, manager, years, anniversary }) {
  let body = String(template == null ? '' : template);
  body = body.split('{기념일}').join(anniversary);
  body = body.split('{고객명}').join(alias || '[이름 확인]');
  body = body.split('{담당자}').join(manager);
  body = body.split('{경과년}').join(years == null ? '[출고일 확인]' : String(years));
  return body.replace(/\s+$/, '');
}

/* ── 오늘/다가오는 안부 ──────────────────────────────────────────────── */

/**
 * 오늘부터 N일 안의 활성 안부 계획과, 계획마다 추천 고객·개인별 문구·발송 가능 여부를 돌려준다.
 * 아무것도 보내지 않는다 — 화면에서 복사/폰 문자로 쓰기 좋게 정리만 한다.
 */
export async function today({
  days = 3,
  today: todayInput = null,
  dbPath = null,
  env = process.env,
  home = null,
  limit = DEFAULT_RECIPIENT_LIMIT,
  now = new Date(),
  includeBefore2017 = false,
} = {}) {
  const baseDay = todayInput
    ? (todayInput instanceof Date ? localToday(todayInput) : parseDay(todayInput))
    : localToday(now);
  const startDay = baseDay || localToday(now);
  const span = Math.max(0, Math.min(90, Number.isFinite(Number(days)) ? Number(days) : 3));
  const endDay = addDays(startDay, span);
  const resolved = dbPath ? { path: String(dbPath), source: 'explicit' } : resolveDbPath({ env, home });
  const pathInfo = { dbPath: resolved.path, dbPathSource: resolved.source };
  const startText = dayString(startDay);
  const endText = dayString(endDay);

  try {
    const data = await withDb(resolved.path, (db) => {
      const manager = readManagerName(db);
      const cooldownDays = readCooldownDays(db);
      const rules = readRules(db);
      const allCustomers = readCustomers(db);
      const sinceDay = parseDay(CARE_SINCE);
      const isBefore2017 = (c) => !!(c.delivery && sinceDay && cmpDay(c.delivery, sinceDay) < 0);
      let excludedBefore2017Count = 0;
      const customers = allCustomers.filter((c) => {
        if (includeBefore2017 || !isBefore2017(c)) return true;
        excludedBefore2017Count += 1;
        return false;
      });
      const dailyTone = careTone('daily');
      const aliases = readMessageNames(db);
      const anniversaries = readAnniversaries(db);
      const recent = readRecentPhones(db, now, cooldownDays);
      const cooldownStart = addDays(startDay, -cooldownDays);

      const planRows = tableExists(db, 'care_plans')
        ? db
            .prepare(
              `SELECT key,rule,name,day,template,state FROM care_plans
                WHERE day >= ? AND day <= ? AND state NOT IN ('건너뜀','대상·설정 변경')
                ORDER BY day,rule`,
            )
            .all(startText, endText)
        : [];

      const plans = [];
      const todayCustomers = new Set();
      const todayReadyCustomers = new Set();
      for (const row of planRows) {
        const rule = String(row.rule || '');
        const ruleInfo = rules.get(rule);
        // care_rules 가 있는데 그 규칙이 꺼져 있으면 계획을 보여 주지 않는다(CarePlanner.Plans 와 같다).
        if (ruleInfo && !ruleInfo.enabled) continue;
        const planDay = parseDay(row.day);
        if (!planDay) continue;
        const planKey = String(row.key || '');
        const template = String(row.template == null ? '' : row.template);
        const dueMap = rule === 'anniversary' ? dueAnniversaryNames(anniversaries, planDay) : new Map();
        const sent = readSentMap(db, planKey);

        const picked = customers.filter((c) => matches(c, rule, planDay, dueMap));
        const seenPhones = new Map();
        for (const c of picked) {
          const key = c.phone || ('#' + c.id);
          seenPhones.set(key, (seenPhones.get(key) || 0) + 1);
        }

        const recipients = [];
        for (const c of picked) {
          let alias = aliases.get(c.id) || '';
          if (!alias) alias = suggestMessageName(c.name);
          const anniversary = dueMap.get(c.id) || '';
          const years = completedYears(c.delivery, planDay);
          const body = renderBody(template, { alias, manager, years, anniversary });
          const toneBody = renderTone(dailyTone.template, { alias, manager });

          let reason = '';
          const sentState = sent.get(c.phone);
          if (sentState !== undefined) {
            reason = sentState === 'accepted' ? '문자 접수 완료' : '처리 기록 있음 · 재발송 차단';
          } else if (c.messageConsent !== '동의') {
            reason = '수신 동의 확인';
          } else if (!(c.phone.length >= 9 && c.phone.length <= 11)) {
            reason = '전화번호 확인';
          } else if ((seenPhones.get(c.phone) || 0) > 1) {
            reason = '같은 번호의 고객 중복';
          } else if (template.includes('{고객명}') && !alias) {
            reason = '문자용 이름 확인';
          } else if (template.includes('{담당자}') && !manager) {
            reason = '프로필 이름 확인';
          } else if (template.includes('{기념일}') && !anniversary) {
            reason = '기념일 확인';
          } else if (template.includes('{경과년}') && years == null) {
            reason = '출고일 확인';
          } else if (recent.has(c.phone) || (c.lastMessage && cmpDay(c.lastMessage, cooldownStart) > 0)) {
            reason = '최근 문자 · 최소 간격 적용';
          }

          recipients.push({
            id: c.id,
            name: c.name,
            alias,
            phone: c.phone,
            vehicleModel: c.vehicleModel,
            deliveryDate: c.deliveryDate,
            before2017: isBefore2017(c),
            body,
            toneBody,
            ready: reason === '',
            reason,
          });
        }

        recipients.sort((a, b) => (a.ready === b.ready ? a.name.localeCompare(b.name, 'ko') : a.ready ? -1 : 1));
        const readyCount = recipients.filter((r) => r.ready).length;
        const totalCount = recipients.length;
        const cap = Math.max(1, Math.min(2000, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : DEFAULT_RECIPIENT_LIMIT));
        const shown = recipients.slice(0, cap);
        if (dayString(planDay) === startText) {
          for (const recipient of recipients) {
            todayCustomers.add(recipient.id);
            if (recipient.ready) todayReadyCustomers.add(recipient.id);
          }
        }
        plans.push({
          key: planKey,
          rule,
          ruleName: (ruleInfo && ruleInfo.name) || RULE_NAMES[rule] || rule,
          name: String(row.name || (ruleInfo && ruleInfo.name) || RULE_NAMES[rule] || rule),
          day: dayString(planDay),
          state: String(row.state == null ? '' : row.state),
          template,
          readyCount,
          totalCount,
          recipientCount: shown.length,
          truncated: shown.length < totalCount,
          recipients: shown,
        });
      }

      return {
        manager,
        cooldownDays,
        totalCustomers: allCustomers.length,
        eligibleCustomers: customers.length,
        excludedBefore2017Count,
        includeBefore2017: !!includeBefore2017,
        careSince: CARE_SINCE,
        tones: CARE_TONES,
        todayCustomerCount: todayCustomers.size,
        todayReadyCustomerCount: todayReadyCustomers.size,
        plans,
      };
    });

    return {
      ok: true,
      readOnly: true,
      ...pathInfo,
      today: startText,
      days: span,
      end: endText,
      generatedAt: new Date().toISOString(),
      ...data,
    };
  } catch (e) {
    return {
      ok: false,
      readOnly: true,
      ...pathInfo,
      today: startText,
      days: span,
      end: endText,
      code: (e && e.code) || 'db_error',
      error: (e && e.message) || '고객관리센터 DB를 읽지 못했습니다',
      totalCustomers: 0,
      plans: [],
    };
  }
}

/* ── 고객 빠른 검색 ──────────────────────────────────────────────────── */

function escapeLike(text) {
  return String(text).replace(/[\\%_]/g, (m) => '\\' + m);
}

/** 이름·전화번호·차종으로 최대 50명. deleted_at 이 있는 고객은 뺀다. */
export async function searchCustomers({
  q = '',
  limit = MAX_SEARCH,
  dbPath = null,
  env = process.env,
  home = null,
} = {}) {
  const query = String(q == null ? '' : q).trim().slice(0, 40);
  const resolved = dbPath ? { path: String(dbPath), source: 'explicit' } : resolveDbPath({ env, home });
  const pathInfo = { dbPath: resolved.path, dbPathSource: resolved.source };
  const cap = Math.max(1, Math.min(MAX_SEARCH, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : MAX_SEARCH));

  if (!query) return { ok: true, readOnly: true, ...pathInfo, q: '', total: 0, customers: [] };

  try {
    const data = await withDb(resolved.path, (db) => {
      const like = '%' + escapeLike(query) + '%';
      const digits = normalizePhone(query);
      const phoneLike = digits ? '%' + escapeLike(digits) + '%' : like;
      const where =
        "deleted_at IS NULL AND (name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\' OR vehicle_model LIKE ? ESCAPE '\\'" +
        (digits ? " OR replace(replace(phone,'-',''),' ','') LIKE ? ESCAPE '\\'" : '') +
        ')';
      const params = digits ? [like, like, like, phoneLike] : [like, like, like];
      const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM customers WHERE ${where}`).get(...params);
      const rows = db
        .prepare(
          `SELECT id,name,phone,vehicle_model,delivery_date,message_consent,last_message_date
             FROM customers WHERE ${where} ORDER BY name LIMIT ?`,
        )
        .all(...params, cap);
      return {
        total: Number((totalRow && totalRow.n) || 0),
        customers: rows.map((row) => ({
          id: Number(row.id),
          name: String(row.name == null ? '' : row.name),
          phone: normalizePhone(row.phone),
          phoneRaw: String(row.phone == null ? '' : row.phone),
          vehicleModel: String(row.vehicle_model == null ? '' : row.vehicle_model),
          deliveryDate: String(row.delivery_date == null ? '' : row.delivery_date),
          messageConsent: String(row.message_consent == null ? '' : row.message_consent),
          lastMessageDate: String(row.last_message_date == null ? '' : row.last_message_date),
        })),
      };
    });
    return { ok: true, readOnly: true, ...pathInfo, q: query, ...data };
  } catch (e) {
    return {
      ok: false,
      readOnly: true,
      ...pathInfo,
      q: query,
      code: (e && e.code) || 'db_error',
      error: (e && e.message) || '고객관리센터 DB를 읽지 못했습니다',
      total: 0,
      customers: [],
    };
  }
}
