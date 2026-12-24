// 구글 캘린더 비공개 iCal(.ics) 주소를 읽어 조회 월과 앞뒤 한 달(KST) 일정으로 정리한다.
// Node 내장 모듈만 사용한다 — 네트워크는 Node 18+ 전역 fetch 로 읽는다.
//
//   · sanitizeCalendar/merge: 설정에는 https://calendar.google.com/.../basic.ics 주소만 남긴다.
//   · parseIcs: RFC 5545 의 VEVENT(줄 접기·TZID·VALUE=DATE·RRULE·EXDATE)를 읽는다.
//   · buildFeed/fetchCalendar: 조회 월과 앞뒤 한 달(KST)을 날짜별로 묶는다.

const KST_TZ = 'Asia/Seoul';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_OCCURRENCES = 2000;
const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'];
const BYDAY_INDEX = { MO: 0, TU: 1, WE: 2, TH: 3, FR: 4, SA: 5, SU: 6 }; // 월요일 시작
const BYDAY_ORDER = Object.keys(BYDAY_INDEX);

const pad2 = (n) => String(n).padStart(2, '0');

// ── 설정 ─────────────────────────────────────────────────────────────────────

/** 구글 캘린더 비공개 iCal 주소인지 확인한다(https · calendar.google.com · .ics). */
export function isIcsUrl(value) {
  const v = String(value ?? '').trim();
  if (!v || v.length > 1000) return false;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.hostname !== 'calendar.google.com') return false;
    if (!/\/calendar\/ical\//.test(u.pathname) && !/\.ics$/i.test(u.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function sanitizeCalendar(raw = {}) {
  const primary = String(raw?.primary ?? '').trim();
  const customer = String(raw?.customer ?? '').trim();
  return {
    primary: isIcsUrl(primary) ? primary : '',
    customer: isIcsUrl(customer) ? customer : '',
  };
}

// ── 시간대 도우미 ────────────────────────────────────────────────────────────

function partsInTz(ms, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const map = {};
  for (const p of fmt.formatToParts(new Date(ms))) if (p.type !== 'literal') map[p.type] = p.value;
  return { y: +map.year, m: +map.month, d: +map.day, hh: +map.hour, mm: +map.minute, ss: +map.second };
}

function tzOffsetMs(ms, timeZone) {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return 0;
  const p = partsInTz(ms, timeZone);
  const asUTC = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
  const floored = Math.floor(ms / 1000) * 1000;
  return asUTC - floored;
}

/** 벽시계 시각(해당 시간대 기준)을 UTC 밀리초로 바꾼다. */
function zonedToUtcMs(y, m, d, hh, mm, ss, timeZone) {
  const guess = Date.UTC(y, m - 1, d, hh, mm, ss);
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return guess;
  let off = tzOffsetMs(guess, timeZone);
  let out = guess - off;
  off = tzOffsetMs(out, timeZone);
  return guess - off;
}

function dayIdxOf(y, m, d) {
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

function dateFromDayIdx(dayIdx) {
  const dt = new Date(dayIdx * DAY_MS);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

function dateStr(y, m, d) {
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function weekdayOfDayIdx(dayIdx) {
  return WEEKDAY_KO[new Date(dayIdx * DAY_MS).getUTCDay()];
}

function weekdayOfDateStr(str) {
  const [y, m, d] = String(str).split('-').map(Number);
  return weekdayOfDayIdx(dayIdxOf(y, m, d));
}

function kstParts(ms) {
  return partsInTz(ms, KST_TZ);
}

function kstDateOf(ms) {
  const p = kstParts(ms);
  return dateStr(p.y, p.m, p.d);
}

function kstTimeOf(ms) {
  const p = kstParts(ms);
  return `${pad2(p.hh)}:${pad2(p.mm)}`;
}

function addDays(y, m, d, n) {
  return dateFromDayIdx(dayIdxOf(y, m, d) + n);
}

function addMonths(y, m, n) {
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return { y: ny, m: nm };
}

function daysInMonth(y, m) {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// ── iCal 읽기 ────────────────────────────────────────────────────────────────

/** 'BEGIN:VEVENT' 같은 줄을 이름·매개변수·값으로 나눈다. 매개변수의 따옴표 안 세미콜론은 지킨다. */
function parseProp(line) {
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segs = [];
  let cur = '';
  let quoted = false;
  for (const ch of head) {
    if (ch === '"') quoted = !quoted;
    if (ch === ';' && !quoted) {
      segs.push(cur);
      cur = '';
    } else cur += ch;
  }
  segs.push(cur);
  const name = segs[0].toUpperCase();
  const params = {};
  for (const s of segs.slice(1)) {
    const eq = s.indexOf('=');
    if (eq > 0) params[s.slice(0, eq).toUpperCase()] = s.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name, params, value };
}

function unescapeIcsText(value) {
  return String(value ?? '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

/** iCal 날짜/날짜시간 값을 {allDay, y, m, d, hh, mi, ss, tz} 로 읽는다. */
function parseDateValue(value, params = {}, defaultTz = KST_TZ) {
  const v = String(value ?? '').trim();
  if (!v) return null;
  if (params.VALUE === 'DATE' || /^\d{8}$/.test(v)) {
    if (!/^\d{8}$/.test(v)) return null;
    return { allDay: true, y: +v.slice(0, 4), m: +v.slice(4, 6), d: +v.slice(6, 8), hh: 0, mi: 0, ss: 0, tz: KST_TZ };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return null;
  return {
    allDay: false,
    y: +m[1],
    m: +m[2],
    d: +m[3],
    hh: +m[4],
    mi: +m[5],
    ss: +(m[6] || 0),
    tz: m[7] ? 'UTC' : params.TZID || defaultTz,
  };
}

function parseDateList(value, params = {}) {
  const out = [];
  for (const piece of String(value ?? '').split(',')) {
    const parsed = parseDateValue(piece.trim(), params);
    if (parsed) out.push(parsed);
  }
  return out;
}

function parseDuration(value) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(value ?? '').trim());
  if (!m) return 0;
  const sign = m[1] === '-' ? -1 : 1;
  const ms =
    (+(m[2] || 0) * 7 + +(m[3] || 0)) * DAY_MS +
    (+(m[4] || 0) * 3600 + +(m[5] || 0) * 60 + +(m[6] || 0)) * 1000;
  return sign * ms;
}

function parseRule(value) {
  const rule = { freq: '', interval: 1, count: 0, until: null, byday: [] };
  for (const part of String(value ?? '').toUpperCase().split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === 'FREQ') rule.freq = v;
    else if (k === 'INTERVAL') rule.interval = Math.max(1, parseInt(v, 10) || 1);
    else if (k === 'COUNT') rule.count = Math.max(0, parseInt(v, 10) || 0);
    else if (k === 'UNTIL') rule.until = parseDateValue(v, {});
    else if (k === 'BYDAY') rule.byday = v.split(',').map((s) => s.trim().replace(/^[+-]?\d+/, '')).filter((s) => BYDAY_INDEX[s] !== undefined);
  }
  return rule;
}

function descKey(desc) {
  return desc.allDay ? `D:${desc.y}-${pad2(desc.m)}-${pad2(desc.d)}` : `T:${desc.ms}`;
}

function occurrenceMs(desc) {
  if (desc.allDay) return Date.UTC(desc.y, desc.m - 1, desc.d);
  return zonedToUtcMs(desc.y, desc.m, desc.d, desc.hh, desc.mi, desc.ss, desc.tz);
}

function withDate(desc, y, m, d) {
  return { ...desc, y, m, d };
}

function occDayIdx(desc) {
  return dayIdxOf(desc.y, desc.m, desc.d);
}

/**
 * RRULE 을 따라 창(window) 안에 걸리는 발생 날짜를 만든다.
 * startDesc 는 첫 발생의 벽시계 날짜/시각을 그대로 담고 있다.
 */
function expandDates(startDesc, rule, win) {
  const out = [];
  if (!rule || !rule.freq) return [startDesc];
  const interval = rule.interval || 1;
  const firstDay = occDayIdx(startDesc);
  const winFirstDay = dayIdxOf(win.startKst.y, win.startKst.m, win.startKst.d);
  const winLastDay = dayIdxOf(win.endKst.y, win.endKst.m, win.endKst.d);
  const untilMs = rule.until ? occurrenceMs(rule.until) : null;
  const untilDay = rule.until && rule.until.allDay ? dayIdxOf(rule.until.y, rule.until.m, rule.until.d) : null;
  let produced = 0;
  const push = (y, m, d) => {
    const desc = withDate(startDesc, y, m, d);
    // UNTIL: 날짜만 있으면 그날까지(포함), 날짜시간이면 그 시각까지
    if (rule.until) {
      if (rule.until.allDay) {
        if (dayIdxOf(y, m, d) > untilDay) return false;
      } else if (occurrenceMs(desc) > untilMs) return false;
    }
    out.push(desc);
    return true;
  };

  if (rule.freq === 'DAILY') {
    const step = interval;
    const fromK = Math.max(0, Math.floor((winFirstDay - firstDay) / step) - 1);
    for (let k = fromK, loops = 0; loops < MAX_OCCURRENCES; k++, loops++) {
      if (rule.count && k >= rule.count) break;
      const day = firstDay + k * step;
      if (day > winLastDay + 1) break;
      if (!push(...Object.values(dateFromDayIdx(day)))) break;
    }
  } else if (rule.freq === 'WEEKLY') {
    const weekStep = 7 * interval;
    const startWeekdayMon = ((dayIdxOf(startDesc.y, startDesc.m, startDesc.d) + 3) % 7 + 7) % 7; // 0=월 … 6=일
    const weekStart = firstDay - startWeekdayMon;
    if (rule.byday.length) {
      const days = rule.byday.map((d) => BYDAY_INDEX[d]).sort((a, b) => a - b);
      let w = rule.count ? 0 : Math.max(0, Math.floor((winFirstDay - weekStart) / weekStep) - 1);
      for (let loops = 0; loops < MAX_OCCURRENCES && out.length < MAX_OCCURRENCES; w++, loops++) {
        const ws = weekStart + w * weekStep;
        if (ws > winLastDay + 1) break;
        let exceeded = false;
        for (const wd of days) {
          const day = ws + wd;
          if (day < firstDay) continue;
          if (rule.count && produced >= rule.count) break;
          if (day > winLastDay + 1) continue;
          const okPush = push(...Object.values(dateFromDayIdx(day)));
          produced++;
          if (!okPush) {
            exceeded = true;
            break;
          }
        }
        if (exceeded) break;
      }
    } else {
      const fromK = Math.max(0, Math.floor((winFirstDay - firstDay) / weekStep) - 1);
      for (let k = fromK; k < fromK + MAX_OCCURRENCES; k++) {
        if (rule.count && k >= rule.count) break;
        const day = firstDay + k * weekStep;
        if (day > winLastDay + 1) break;
        if (!push(...Object.values(dateFromDayIdx(day)))) break;
      }
    }
  } else if (rule.freq === 'MONTHLY') {
    // 달마다 30~31일이 있어 나눗셈으로는 어긋날 수 있으니 조금 앞에서부터 세어 창을 넘기면 멈춘다.
    const fromK = Math.max(0, Math.floor((winFirstDay - firstDay) / (31 * interval)) - 1);
    for (let k = fromK; k < fromK + MAX_OCCURRENCES; k++) {
      if (rule.count && k >= rule.count) break;
      const { y, m } = addMonths(startDesc.y, startDesc.m, k * interval);
      const firstOfMonth = dayIdxOf(y, m, 1);
      if (firstOfMonth > winLastDay + 1) break;
      if (startDesc.d > daysInMonth(y, m)) continue;
      const day = firstOfMonth + startDesc.d - 1;
      if (day <= winLastDay + 1 && !push(y, m, startDesc.d)) break;
    }
  } else if (rule.freq === 'YEARLY') {
    const fromK = Math.max(0, startDesc.y - win.startKst.y - 1 + 0);
    for (let k = Math.max(0, fromK); k < fromK + MAX_OCCURRENCES; k++) {
      if (rule.count && k >= rule.count) break;
      const y = startDesc.y + k * interval;
      if (dayIdxOf(y, startDesc.m, startDesc.d) > winLastDay + 1) break;
      if (!push(y, startDesc.m, startDesc.d)) break;
    }
  } else {
    return [startDesc];
  }
  return out;
}

function makeWindow(now, month) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const p = kstParts(nowMs);
  const todayIdx = dayIdxOf(p.y, p.m, p.d);
  if (month !== undefined && !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('month는 YYYY-MM 형식이어야 합니다');
  const [year, mon] = (month || `${p.y}-${pad2(p.m)}`).split('-').map(Number);
  const first = addMonths(year, mon, -1);
  const end = addMonths(year, mon, 2);
  const firstIdx = dayIdxOf(first.y, first.m, 1);
  const endIdx = dayIdxOf(end.y, end.m, 1);
  const days = [];
  for (let idx = firstIdx; idx < endIdx; idx++) {
    const dd = dateFromDayIdx(idx);
    const date = dateStr(dd.y, dd.m, dd.d);
    days.push({ date, dayIdx: idx, weekday: weekdayOfDayIdx(idx) });
  }
  const startMs = zonedToUtcMs(first.y, first.m, 1, 0, 0, 0, KST_TZ);
  const endMs = zonedToUtcMs(end.y, end.m, 1, 0, 0, 0, KST_TZ);
  const endKst = { ...end, d: 1 };
  return {
    nowMs,
    todayIdx,
    today: dateStr(p.y, p.m, p.d),
    month: `${year}-${pad2(mon)}`,
    todayLabel: `${p.m}월 ${p.d}일 ${weekdayOfDayIdx(todayIdx)}요일`,
    days,
    startMs,
    endMs,
    startKst: { ...first, d: 1 },
    endKst: endKst,
  };
}

/** 조회 월과 앞뒤 한 달 전체. month를 생략하면 KST 현재 달. */
export function calendarWindow(now = new Date(), month) {
  const w = makeWindow(now, month);
  return {
    nowMs: w.nowMs,
    today: w.today,
    todayLabel: w.todayLabel,
    month: w.month,
    days: w.days.map((d) => d.date),
    firstDate: w.days[0].date,
    lastDate: w.days.at(-1).date,
    startMs: w.startMs,
    endMs: w.endMs,
    startKst: w.startKst,
    endKst: w.endKst,
  };
}

/**
 * iCal 본문에서 조회 월과 앞뒤 한 달에 걸리는 일정만 뽑는다.
 * 반환: [{uid, summary, location, description, allDay, date, endDate, startMs, endMs, startTime, endTime, source, sourceLabel}]
 */
export function parseIcs(text, { source = 'primary', sourceLabel = '기본 캘린더', now = new Date(), month } = {}) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const win = makeWindow(now, month);
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n');
  const rawEvents = [];
  let cur = null;
  for (const line of lines) {
    if (!line) continue;
    const prop = parseProp(line);
    if (!prop) continue;
    if (prop.name === 'BEGIN' && prop.value.trim().toUpperCase() === 'VEVENT') {
      cur = { exdates: [], rdates: [] };
      continue;
    }
    if (prop.name === 'END' && prop.value.trim().toUpperCase() === 'VEVENT') {
      if (cur) rawEvents.push(cur);
      cur = null;
      continue;
    }
    if (!cur) continue;
    switch (prop.name) {
      case 'UID': cur.uid = unescapeIcsText(prop.value); break;
      case 'SUMMARY': cur.summary = unescapeIcsText(prop.value); break;
      case 'LOCATION': cur.location = unescapeIcsText(prop.value); break;
      case 'DESCRIPTION': cur.description = unescapeIcsText(prop.value); break;
      case 'DTSTART': cur.dtstart = parseDateValue(prop.value, prop.params); cur.dtstartRaw = prop; break;
      case 'DTEND': cur.dtend = parseDateValue(prop.value, prop.params); break;
      case 'DURATION': cur.duration = parseDuration(prop.value); break;
      case 'RRULE': cur.rrule = parseRule(prop.value); break;
      case 'EXDATE': cur.exdates.push(...parseDateList(prop.value, prop.params)); break;
      case 'RDATE': cur.rdates.push(...parseDateList(prop.value, prop.params)); break;
      default: break;
    }
  }

  const events = [];
  const inWindowTimed = (sMs, eMs) => sMs < win.endMs && (eMs > win.startMs || (eMs === sMs && sMs >= win.startMs));
  const winFirstDate = win.days[0].date;
  const winLastDate = win.days.at(-1).date;
  const inWindowAllDay = (d, endD) => d <= winLastDate && endD > winFirstDate;

  for (const ev of rawEvents) {
    if (!ev.dtstart) continue;
    const startDesc = { ...ev.dtstart };
    startDesc.ms = startDesc.allDay ? Date.UTC(startDesc.y, startDesc.m - 1, startDesc.d) : occurrenceMs(startDesc);

    let endDesc = ev.dtend ? { ...ev.dtend } : null;
    let durationMs = null;
    let allDaySpan = 1;
    if (startDesc.allDay) {
      if (endDesc) allDaySpan = Math.max(1, Math.round((occDayIdx(endDesc) - occDayIdx(startDesc))));
      else if (ev.duration) allDaySpan = Math.max(1, Math.round(ev.duration / DAY_MS));
    } else {
      if (endDesc) durationMs = occurrenceMs(endDesc) - startDesc.ms;
      else if (ev.duration) durationMs = ev.duration;
      else durationMs = 0;
      if (!Number.isFinite(durationMs) || durationMs < 0) durationMs = 0;
    }

    const exTimed = new Set();
    const exAllDay = new Set();
    for (const ex of ev.exdates || []) {
      if (ex.allDay) exAllDay.add(descKey({ ...ex, allDay: true }));
      else exTimed.add(occurrenceMs(ex));
    }

    // 월 경계 이전에 시작해 조회 기간까지 이어지는 반복 일정도 포함한다.
    const lookback = startDesc.allDay ? allDaySpan : Math.ceil(durationMs / DAY_MS);
    const dates = expandDates(startDesc, ev.rrule, { ...win, startKst: dateFromDayIdx(win.days[0].dayIdx - lookback) });
    // RDATE 로 붙는 날짜도 함께 더한다.
    for (const rd of ev.rdates || []) {
      if (rd.allDay && rd.y === startDesc.y && rd.m === startDesc.m && rd.d === startDesc.d) continue;
      dates.push(rd.allDay ? { ...startDesc, y: rd.y, m: rd.m, d: rd.d } : { ...startDesc, y: rd.y, m: rd.m, d: rd.d, hh: rd.hh, mi: rd.mi, ss: rd.ss, tz: rd.tz });
    }
    if (!dates.length) dates.push(startDesc);

    for (const d of dates) {
      if (startDesc.allDay) {
        const key = descKey({ ...d, allDay: true });
        if (exAllDay.has(key)) continue;
        const dStr = dateStr(d.y, d.m, d.d);
        const endIdx = occDayIdx(d) + allDaySpan;
        const endD = dateFromDayIdx(endIdx);
        const endStr = dateStr(endD.y, endD.m, endD.d);
        if (!inWindowAllDay(dStr, endStr)) continue;
        events.push({
          uid: ev.uid || `${source}-${dStr}-${ev.summary || ''}`,
          summary: ev.summary || '(제목 없음)',
          location: ev.location || '',
          description: ev.description || '',
          allDay: true,
          date: dStr,
          endDate: endStr,
          startMs: Date.UTC(d.y, d.m - 1, d.d),
          endMs: Date.UTC(endD.y, endD.m - 1, endD.d),
          startTime: '',
          endTime: '',
          source,
          sourceLabel,
        });
      } else {
        const sMs = occurrenceMs(d);
        if (exTimed.has(sMs)) continue;
        const eMs = sMs + durationMs;
        if (!inWindowTimed(sMs, eMs)) continue;
        const eParts = kstParts(eMs);
        events.push({
          uid: ev.uid || `${source}-${sMs}-${ev.summary || ''}`,
          summary: ev.summary || '(제목 없음)',
          location: ev.location || '',
          description: ev.description || '',
          allDay: false,
          date: kstDateOf(sMs),
          endDate: kstDateOf(eMs),
          startMs: sMs,
          endMs: eMs,
          startTime: kstTimeOf(sMs),
          endTime: durationMs > 0 ? `${pad2(eParts.hh)}:${pad2(eParts.mm)}` : '',
          source,
          sourceLabel,
        });
      }
    }
  }

  // 같은 일정이 중복으로 들어오면 한 번만 남긴다(같은 UID·시작시각).
  const seen = new Set();
  return events
    .filter((e) => {
      const k = `${e.uid}|${e.startMs}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .sort((a, b) => (a.allDay !== b.allDay ? (a.allDay ? -1 : 1) : a.startMs - b.startMs || a.summary.localeCompare(b.summary)));
}

function publicEvent(e) {
  return {
    uid: e.uid,
    summary: e.summary,
    location: e.location,
    description: e.description,
    allDay: e.allDay,
    date: e.date,
    endDate: e.endDate,
    startMs: e.startMs,
    endMs: e.endMs,
    startTime: e.startTime,
    endTime: e.endTime,
    time: e.allDay ? '종일' : e.endTime && e.endTime !== e.startTime ? `${e.startTime}~${e.endTime}` : e.startTime,
    source: e.source,
    sourceLabel: e.sourceLabel,
  };
}

/**
 * sources: [{key, label, ics, error}]
 * → 조회 월과 앞뒤 한 달 전체 일정 묶음.
 */
export function buildFeed({ sources = [], now = new Date(), month, configured = true } = {}) {
  const win = makeWindow(now, month);
  const all = [];
  const status = [];
  for (const src of sources) {
    if (src.error) {
      status.push({ key: src.key, label: src.label, ok: false, count: 0, error: String(src.error) });
      continue;
    }
    let evs = [];
    try {
      evs = parseIcs(src.ics || '', { source: src.key, sourceLabel: src.label, now, month });
    } catch (e) {
      status.push({ key: src.key, label: src.label, ok: false, count: 0, error: '일정을 읽지 못했습니다' });
      continue;
    }
    all.push(...evs);
    status.push({ key: src.key, label: src.label, ok: true, count: evs.length, error: '' });
  }
  all.sort((a, b) => (a.allDay !== b.allDay ? (a.allDay ? -1 : 1) : a.startMs - b.startMs || a.summary.localeCompare(b.summary)));

  const days = win.days.map((d) => {
    const startMs = zonedToUtcMs(...d.date.split('-').map(Number), 0, 0, 0, KST_TZ);
    const events = all.filter((e) => {
      if (e.allDay) return e.date <= d.date && e.endDate > d.date;
      return e.startMs < startMs + DAY_MS && (e.endMs > startMs || (e.startMs === e.endMs && e.startMs >= startMs));
    });
    return {
      date: d.date,
      weekday: d.weekday,
      label: d.dayIdx === win.todayIdx ? '오늘' : d.dayIdx === win.todayIdx + 1 ? '내일' : `${d.weekday}요일`,
      shortDate: `${+d.date.slice(5, 7)}/${+d.date.slice(8, 10)}`,
      isToday: d.dayIdx === win.todayIdx,
      events: events.map(publicEvent),
    };
  });

  return {
    ok: true,
    configured: !!configured,
    today: win.today,
    todayLabel: win.todayLabel,
    updatedAt: new Date(win.nowMs).toISOString(),
    sources: status,
    month: win.month,
    firstDate: days[0].date,
    lastDate: days.at(-1).date,
    todayEvents: days.find(d => d.isToday)?.events || [],
    days,
    error: '',
  };
}

/**
 * 저장된 설정의 .ics 주소를 서버에서 읽어 온다.
 * 한 캘린더가 실패해도 다른 캘린더는 그대로 보여 주고, 실패 사유는 sources 에 남긴다.
 */
export async function fetchCalendar(settings = {}, { now = new Date(), month, fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  const cal = sanitizeCalendar(settings || {});
  const entries = [
    { key: 'primary', label: '기본 캘린더', url: cal.primary },
    { key: 'customer', label: '성빈 고객관리', url: cal.customer },
  ].filter((e) => e.url);
  if (!entries.length) {
    return buildFeed({ sources: [], now, month, configured: false });
  }
  const sources = await Promise.all(
    entries.map(async (e) => {
      try {
        if (typeof fetchImpl !== 'function') throw new Error('no fetch');
        const res = await fetchImpl(e.url, {
          headers: { accept: 'text/calendar, text/plain;q=0.9, */*;q=0.5' },
          redirect: 'follow',
          signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
        });
        if (!res.ok) return { key: e.key, label: e.label, error: `HTTP ${res.status}` };
        const text = await res.text();
        return { key: e.key, label: e.label, ics: text };
      } catch (err) {
        const name = err && err.name ? String(err.name) : '';
        const timeout = name === 'TimeoutError' || name === 'AbortError' || /timeout/i.test(String(err && err.message));
        return { key: e.key, label: e.label, error: timeout ? '응답 시간 초과' : '캘린더에 연결하지 못했습니다' };
      }
    }),
  );
  return buildFeed({ sources, now, month, configured: true });
}
