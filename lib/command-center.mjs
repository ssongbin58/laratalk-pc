// 지휘소 설정. 브라우저 프로필과 무관하게 같은 PC 데이터 폴더에서 공유한다.
import { sanitizeCalendar } from './calendar.mjs';

export const TOOL_DEFAULTS = [
  { id: 'customers', name: '고객관리센터', target: '' },
  { id: 'forecast', name: '예측물량 조회', target: '' },
  { id: 'commission', name: '수당 계산기', target: '' },
  { id: 'evwork', name: '전기차 업무센터', target: '' },
];
const cut = (v, n) => String(v ?? '').trim().slice(0, n);
export function sanitizeSettings(raw = {}) {
  return {
    profile: { name: cut(raw.profile?.name, 40) || '김성빈', role: cut(raw.profile?.role, 40) || '판매마스터', branch: cut(raw.profile?.branch, 60) || '광주 어등대리점' },
    threadHandle: cut(raw.threadHandle, 60).replace(/^@/, '').replace(/[^a-zA-Z0-9._]/g, '') || 'hyundai.raraland',
    provider: ['codex', 'gemini'].includes(raw.provider) ? raw.provider : 'codex',
    tools: TOOL_DEFAULTS.map(base => {
      const item = Array.isArray(raw.tools) && raw.tools.find(t => t?.id === base.id);
      return { ...base, name: cut(item?.name, 60) || base.name, target: cut(item?.target, 1000) };
    }),
    // 구글 캘린더 비공개 iCal(.ics) 주소 2개 — 기본 캘린더 / 성빈 고객관리
    calendar: sanitizeCalendar(raw.calendar || {}),
  };
}
export function mergeSettings(prev, patch = {}) {
  const base = sanitizeSettings(prev);
  return sanitizeSettings({
    ...base,
    ...patch,
    profile: { ...base.profile, ...patch.profile },
    tools: base.tools.map(t => ({ ...t, ...(Array.isArray(patch.tools) && patch.tools.find(p => p?.id === t.id) || {}) })),
    calendar: { ...base.calendar, ...(patch.calendar || {}) },
  });
}
export function toolTarget(target) {
  const value = cut(target, 1000);
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (url.username || url.password) throw new Error('로그인 정보가 포함된 주소는 사용할 수 없습니다.');
    return { kind: 'url', value: url.href };
  }
  if (/^[a-z]:\\[^\x00-\x1f"<>|?*]+\.exe$/i.test(value)) return { kind: 'exe', value };
  throw new Error('웹 주소(http/https) 또는 프로그램 실행 파일의 전체 경로(.exe)를 지정해 주세요.');
}
