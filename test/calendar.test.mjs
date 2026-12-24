// 📅 구글 캘린더 비공개 iCal(.ics) — 오늘(KST)·이번 주 일정 파싱과 /api/calendar 검증
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  isIcsUrl, sanitizeCalendar, calendarWindow, parseIcs, buildFeed, fetchCalendar,
} from '../lib/calendar.mjs';
import { sanitizeSettings, mergeSettings } from '../lib/command-center.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const NOW = new Date('2026-12-22T08:40:00+09:00');
const GOOGLE_PRIMARY = 'https://calendar.google.com/calendar/ical/seongbin%40gmail.com/private-aaa/basic.ics';
const GOOGLE_CUSTOMER = 'https://calendar.google.com/calendar/ical/customer%40gmail.com/private-bbb/basic.ics';

const SAMPLE_ICS = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
  'CALSCALE:GREGORIAN',
  'BEGIN:VEVENT',
  'UID:single-1@google.com',
  'DTSTART;TZID=Asia/Seoul:20261222T093000',
  'DTEND;TZID=Asia/Seoul:20261222T103000',
  'SUMMARY:정진석님 투싼 전시차 배정 잡기',
  'LOCATION:어등대리점',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:utc-2@google.com',
  'DTSTART:20261222T000000Z',
  'DTEND:20261222T010000Z',
  'SUMMARY:UTC 9시 일정\\, 쉼표 포함',
  'DESCRIPTION:첫 줄\\n둘째 줄',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:allday-3@google.com',
  'DTSTART;VALUE=DATE:20261223',
  'DTEND;VALUE=DATE:20261225',
  'SUMMARY:수목 종일 일정',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:weekly-4@google.com',
  'DTSTART;TZID=Asia/Seoul:20261201T120000',
  'DTEND;TZID=Asia/Seoul:20261201T130000',
  'RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=10',
  'EXDATE;TZID=Asia/Seoul:20261224T120000',
  'SUMMARY:화목 정기 소통',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:folded-5@google.com',
  'DTSTART;TZID=Asia/Seoul:20261222T140000',
  'DTEND;TZID=Asia/Seoul:20261222T150000',
  'SUMMARY:접힌 제목',
  ' 이어지는 줄',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:old-6@google.com',
  'DTSTART;TZID=Asia/Seoul:20261201T090000',
  'DTEND;TZID=Asia/Seoul:20261201T100000',
  'SUMMARY:지난 일정',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:far-7@google.com',
  'DTSTART;TZID=Asia/Seoul:20270105T090000',
  'DTEND;TZID=Asia/Seoul:20270105T100000',
  'SUMMARY:먼 일정',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

test('캘린더 주소: Google Calendar 비공개 iCal https 주소만 허용한다', () => {
  assert.equal(isIcsUrl(GOOGLE_PRIMARY), true);
  assert.equal(isIcsUrl(GOOGLE_CUSTOMER), true);
  for (const bad of ['', 'http://calendar.google.com/calendar/ical/a/private-b/basic.ics', 'https://example.com/basic.ics', 'https://calendar.google.com/evil', 'https://user:pass@calendar.google.com/calendar/ical/a/private-b/basic.ics', 'javascript:alert(1)']) {
    assert.equal(isIcsUrl(bad), false, bad);
  }
  assert.deepEqual(sanitizeCalendar({ primary: GOOGLE_PRIMARY, customer: 'https://evil.com/a.ics' }), { primary: GOOGLE_PRIMARY, customer: '' });
  // 지휘소 설정에 함께 저장되고, 부분 수정은 다른 값을 보존한다
  const first = mergeSettings({}, { calendar: { primary: GOOGLE_PRIMARY } });
  assert.equal(first.calendar.primary, GOOGLE_PRIMARY);
  const next = mergeSettings(first, { provider: 'gemini', calendar: { customer: GOOGLE_CUSTOMER } });
  assert.equal(next.calendar.primary, GOOGLE_PRIMARY);
  assert.equal(next.calendar.customer, GOOGLE_CUSTOMER);
  assert.equal(next.provider, 'gemini');
  assert.equal(sanitizeSettings({ calendar: { primary: 'bad' } }).calendar.primary, '');
});

test('KST 현재 달과 앞뒤 한 달: 12/22 → 11/1~1/31', () => {
  const w = calendarWindow(NOW);
  assert.equal(w.today, '2026-12-22');
  assert.equal(w.todayLabel, '12월 22일 화요일');
  assert.equal(w.month,'2026-12');
  assert.equal(w.firstDate,'2026-11-01');
  assert.equal(w.lastDate,'2027-01-31');
  assert.equal(w.days.length,92);
  assert.equal(w.endMs-w.startMs,92*86400000);
  // UTC 로는 12/21 23:40 이지만 KST 오늘은 12/22 다
  assert.equal(calendarWindow(new Date('2026-12-21T15:30:00Z')).today, '2026-12-22');
});

test('iCal 파싱: TZID·UTC·종일·줄 접기·RRULE/EXDATE 를 KST 일정으로 정리한다', () => {
  const evs = parseIcs(SAMPLE_ICS, { source: 'primary', sourceLabel: '기본 캘린더', now: NOW });
  const titles = evs.map((e) => e.summary);
  assert.ok(titles.includes('정진석님 투싼 전시차 배정 잡기'));
  assert.ok(titles.includes('UTC 9시 일정, 쉼표 포함'));
  assert.ok(titles.includes('수목 종일 일정'));
  assert.ok(titles.includes('화목 정기 소통'));
  assert.ok(titles.includes('접힌 제목이어지는 줄'));
  assert.ok(titles.includes('지난 일정'), '이번 달 초 일정도 포함한다');
  assert.ok(titles.includes('먼 일정'), '다음 달 일정도 포함한다');

  const normal = evs.find((e) => e.uid === 'single-1@google.com');
  assert.equal(normal.date, '2026-12-22');
  assert.equal(normal.startTime, '09:30');
  assert.equal(normal.endTime, '10:30');
  assert.equal(normal.location, '어등대리점');
  assert.equal(normal.allDay, false);

  const utc = evs.find((e) => e.uid === 'utc-2@google.com');
  assert.equal(utc.date, '2026-12-22', 'UTC 00:00 → KST 09:00');
  assert.equal(utc.startTime, '09:00');
  assert.ok(utc.description.includes('첫 줄') && utc.description.includes('둘째 줄'));

  const allDay = evs.find((e) => e.uid === 'allday-3@google.com');
  assert.equal(allDay.allDay, true);
  assert.equal(allDay.date, '2026-12-23');
  assert.equal(allDay.endDate, '2026-12-25');

  // 12/1(화)부터 화·목 반복: 12/22(화)·12/29(화)만 남고, 12/24(목)은 EXDATE 로 빠진다
  const weekly = evs.filter((e) => e.uid === 'weekly-4@google.com').map((e) => e.date).sort();
  assert.deepEqual(weekly, ['2026-12-01','2026-12-03','2026-12-08','2026-12-10','2026-12-15','2026-12-17','2026-12-22','2026-12-29','2026-12-31']);
  assert.equal(evs.filter((e) => e.uid === 'weekly-4@google.com')[0].startTime, '12:00');
});

test('iCal 반복: DAILY·MONTHLY 도 창 안의 날짜만 펼친다', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT', 'UID:d1', 'DTSTART;TZID=Asia/Seoul:20261210T080000', 'DTEND;TZID=Asia/Seoul:20261210T083000', 'RRULE:FREQ=DAILY;INTERVAL=2', 'SUMMARY:격일 일정', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:m1', 'DTSTART;TZID=Asia/Seoul:20260124T150000', 'DTEND;TZID=Asia/Seoul:20260124T160000', 'RRULE:FREQ=MONTHLY', 'SUMMARY:매월 24일', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const evs = parseIcs(ics, { now: NOW });
  // 12/10 + 2일 간격 → 12/22(짝수 오프셋 6→12/22), 12/24, 12/26, 12/28
  const expected=calendarWindow(NOW).days.filter(d=>d>='2026-12-10' && (Date.parse(d)-Date.parse('2026-12-10'))/86400000%2===0);
  assert.deepEqual(evs.filter((e) => e.uid === 'd1').map((e) => e.date).sort(), expected);
  assert.deepEqual(evs.filter((e) => e.uid === 'm1').map((e) => e.date).sort(), ['2026-11-24','2026-12-24','2027-01-24']);
});

test('월간 묶음: 오늘·내일 표시와 여러 날 일정·캘린더별 오류를 유지한다', () => {
  const feed = buildFeed({
    now: NOW,
    sources: [
      { key: 'primary', label: '기본 캘린더', ics: SAMPLE_ICS },
      { key: 'customer', label: '성빈 고객관리', error: 'HTTP 404' },
    ],
  });
  assert.equal(feed.ok, true);
  assert.equal(feed.configured, true);
  assert.equal(feed.today, '2026-12-22');
  assert.equal(feed.days.length, 92);
  const on=date=>feed.days.find(d=>d.date===date);
  assert.equal(on('2026-12-22').label, '오늘');
  assert.equal(on('2026-12-22').isToday, true);
  assert.equal(on('2026-12-23').label, '내일');
  assert.ok(feed.todayEvents.some((e) => e.summary === '정진석님 투싼 전시차 배정 잡기'));
  assert.ok(on('2026-12-23').events.some((e) => e.summary === '수목 종일 일정' && e.time === '종일'));
  assert.ok(on('2026-12-24').events.some((e) => e.summary === '수목 종일 일정'), '종일 일정은 둘째 날에도 보인다');
  assert.ok(on('2026-12-29').events.some((e) => e.summary === '화목 정기 소통'));
  const status = Object.fromEntries(feed.sources.map((s) => [s.key, s]));
  assert.equal(status.primary.ok, true);
  assert.equal(status.customer.ok, false);
  assert.equal(status.customer.error, 'HTTP 404');
  // 설정 전
  const empty = buildFeed({ now: NOW, sources: [], configured: false });
  assert.equal(empty.configured, false);
  assert.equal(empty.todayEvents.length, 0);
});

test('월 경계·윤년·밤샘·종료 없는 일정·반복 일정의 조회 범위를 보존한다', () => {
  const w=calendarWindow(NOW,'2028-02');
  assert.equal(w.days.length,91);
  assert.ok(w.days.includes('2028-02-29'));
  assert.equal(w.today,'2026-12-22','조회 월과 실제 오늘은 별개');
  const ics=[
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT','UID:overnight','DTSTART;TZID=Asia/Seoul:20261031T230000','DTEND;TZID=Asia/Seoul:20261101T010000','SUMMARY:밤샘','END:VEVENT',
    'BEGIN:VEVENT','UID:point','DTSTART;TZID=Asia/Seoul:20261101T000000','SUMMARY:시작만','END:VEVENT',
    'BEGIN:VEVENT','UID:end','DTSTART;TZID=Asia/Seoul:20270131T230000','DTEND;TZID=Asia/Seoul:20270201T000000','SUMMARY:마지막','END:VEVENT',
    'BEGIN:VEVENT','UID:outside','DTSTART;TZID=Asia/Seoul:20270201T000000','SUMMARY:범위 밖','END:VEVENT',
    'BEGIN:VEVENT','UID:long','DTSTART;VALUE=DATE:20261025','DURATION:P10D','RRULE:FREQ=MONTHLY','SUMMARY:월간 연속','END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const feed=buildFeed({now:NOW,sources:[{key:'primary',label:'기본',ics}]});
  const on=d=>feed.days.find(day=>day.date===d).events;
  assert.ok(on('2026-11-01').some(e=>e.uid==='overnight'));
  assert.ok(on('2026-11-01').some(e=>e.uid==='point'));
  assert.ok(on('2026-11-01').some(e=>e.uid==='long'));
  assert.ok(on('2027-01-31').some(e=>e.uid==='end'));
  assert.ok(!feed.days.some(d=>d.events.some(e=>e.uid==='outside')));
  const later=buildFeed({now:NOW,month:'2027-02',sources:[{key:'primary',label:'기본',ics}]});
  assert.ok(!later.days.find(d=>d.date==='2027-02-01').events.some(e=>e.uid==='end'),'자정 종료는 다음 날에서 제외');
});

test('fetchCalendar: 설정된 .ics 주소를 읽고 실패해도 다른 캘린더는 보여 준다', async () => {
  const seen = [];
  const okFetch = async (url) => {
    seen.push(url);
    return { ok: true, status: 200, text: async () => SAMPLE_ICS };
  };
  const feed = await fetchCalendar({ primary: GOOGLE_PRIMARY, customer: '' }, { now: NOW, fetchImpl: okFetch });
  assert.deepEqual(seen, [GOOGLE_PRIMARY]);
  assert.equal(feed.configured, true);
  assert.ok(feed.todayEvents.length >= 3);

  const partial = await fetchCalendar(
    { primary: GOOGLE_PRIMARY, customer: GOOGLE_CUSTOMER },
    { now: NOW, fetchImpl: async (url) => (url === GOOGLE_PRIMARY ? { ok: true, status: 200, text: async () => SAMPLE_ICS } : { ok: false, status: 404, text: async () => '' }) },
  );
  assert.equal(partial.sources.length, 2);
  assert.equal(partial.sources.find((s) => s.key === 'customer').error, 'HTTP 404');
  assert.ok(partial.todayEvents.length >= 3, '한쪽이 실패해도 다른 쪽 일정은 남는다');

  const failed = await fetchCalendar({ primary: GOOGLE_PRIMARY }, { now: NOW, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(failed.sources[0].ok, false);
  assert.equal(failed.sources[0].error, '캘린더에 연결하지 못했습니다');

  const unset = await fetchCalendar({}, { now: NOW, fetchImpl: okFetch });
  assert.equal(unset.configured, false);
  assert.equal(seen.length, 1, '주소가 없으면 밖으로 나가지 않는다');
});

async function startServer({ home, port }) {
  const child = spawn(process.execPath, [path.join(APP, 'server.mjs')], {
    cwd: APP,
    env: { ...process.env, LARATALK_HOME: home, LARATALK_PORT: String(port), LARATALK_NO_BROWSER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 120));
    for (let p = port; p < port + 5; p++) {
      try {
        const res = await fetch(`http://127.0.0.1:${p}/api/health`, { signal: AbortSignal.timeout(400) });
        if (res.ok) {
          const j = await res.json();
          if (j.app === 'raratalk-pc') return { port: p, base: `http://127.0.0.1:${p}`, child, log: () => log };
        }
      } catch {}
    }
  }
  child.kill('SIGKILL');
  throw new Error('서버 기동 실패: ' + log.slice(-500));
}

test('/api/calendar: 설정 전에는 configured:false, 잘못된 주소는 거부하고 올바른 주소는 저장한다', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'raratalk-calendar-'));
  const app = await startServer({ home, port: 49650 });
  const H = { 'x-raratalk': '1', 'content-type': 'application/json' };
  const getJson = async (p, init) => {
    const res = await fetch(app.base + p, init);
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  try {
    const before = await getJson('/api/calendar');
    assert.equal(before.status, 200);
    assert.equal(before.data.ok, true);
    assert.equal(before.data.configured, false);
    assert.equal(before.data.todayEvents.length, 0);
    assert.equal(before.data.month,calendarWindow().month);
    const feb=await getJson('/api/calendar?month=2028-02');
    assert.equal(feb.data.firstDate,'2028-01-01');
    assert.equal(feb.data.lastDate,'2028-03-31');
    assert.ok(feb.data.days.some(d=>d.date==='2028-02-29'));
    const jan=await getJson('/api/calendar?month=2027-01');
    assert.equal(jan.data.firstDate,'2026-12-01');
    assert.equal(jan.data.lastDate,'2027-02-28');
    for(const month of ['2026-13','2026-00','bad','2026-1','']) {
      assert.equal((await getJson('/api/calendar?month='+month)).status,400);
    }

    const bad = await getJson('/api/local/command-settings', { method: 'PUT', headers: H, body: JSON.stringify({ calendar: { primary: 'https://evil.com/a.ics' } }) });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /Google Calendar/);

    const saved = await getJson('/api/local/command-settings', { method: 'PUT', headers: H, body: JSON.stringify({ calendar: { primary: GOOGLE_PRIMARY, customer: GOOGLE_CUSTOMER } }) });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.data.settings.calendar, { primary: GOOGLE_PRIMARY, customer: GOOGLE_CUSTOMER });

    const reread = await getJson('/api/local/command-settings');
    assert.deepEqual(reread.data.settings.calendar, { primary: GOOGLE_PRIMARY, customer: GOOGLE_CUSTOMER });

    // 다른 설정을 고쳐도 캘린더 주소는 그대로 남는다
    const other = await getJson('/api/local/command-settings', { method: 'PUT', headers: H, body: JSON.stringify({ provider: 'gemini' }) });
    assert.deepEqual(other.data.settings.calendar, { primary: GOOGLE_PRIMARY, customer: GOOGLE_CUSTOMER });

    // 화면(지휘소)에 오피스 일러스트가 정적 파일로 있다
    const img = await fetch(app.base + '/assets/raraland-office.png');
    assert.equal(img.status, 200);
    assert.match(img.headers.get('content-type') || '', /image\/png/);
  } finally {
    try { await fetch(app.base + '/api/local/shutdown', { method: 'POST', headers: { 'x-raratalk': '1' } }); } catch {}
    await new Promise((r) => setTimeout(r, 300));
    if (app.child.exitCode === null) app.child.kill('SIGKILL');
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('오늘 일정 · 이번 주 일정 카드: 오늘은 내용 높이만큼, 이번 주는 내부 스크롤로 컴팩트하게', () => {
  const css = fs.readFileSync(path.join(APP, 'tools/partial-command.css'), 'utf8');
  const js = fs.readFileSync(path.join(APP, 'tools/partial-command.js'), 'utf8');
  const html = fs.readFileSync(path.join(APP, 'public/index.html'), 'utf8');
  // 2열 그리드가 두 열을 같은 높이로 늘리지 않는다(오늘 박스가 자기 내용 높이만큼만 차지).
  const grid = (css.match(/\.cc-cal-grid\s*\{[^}]*\}/) || [''])[0];
  assert.match(grid, /align-items:\s*start/);
  // 오른쪽 '이번 주' 목록은 260~280px 최대 높이의 내부 스크롤 영역이다.
  const list = (css.match(/\.cc-cal-weeklist\s*\{[^}]*\}/) || [''])[0];
  const maxHeight = list.match(/max-height:\s*(\d+)px/);
  assert.ok(maxHeight && Number(maxHeight[1]) >= 260 && Number(maxHeight[1]) <= 280, 'max-height 260~280px: ' + list);
  assert.match(list, /overflow-y:\s*auto/);
  // 오늘·이번 주 여백과 일정 행 간격을 타이트하게 다듬었다.
  assert.match((css.match(/\.cc-calendar\s*\{[^}]*\}/) || [''])[0], /padding:\s*14px 16px/);
  assert.match((css.match(/\.cc-cal-event\s*\{[^}]*\}/) || [''])[0], /padding:\s*3px 0/);
  // 이번 주 목록만 스크롤 상자로 감싸고, 오늘 박스는 그대로 둔다.
  assert.ok(js.includes('<div class="cc-cal-weeklist">\' + weekHtml + \'</div>'));
  // 생성된 배포 HTML에도 같은 규칙이 들어간다.
  assert.ok(html.includes('.cc-cal-weeklist { max-height:260px; overflow-y:auto;'));
  assert.ok(html.includes('align-items:start;'));
});
