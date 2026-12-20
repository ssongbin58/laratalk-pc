import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeSettings, mergeSettings, toolTarget } from '../lib/command-center.mjs';
import { sanitizeDashboard, mergeDashboard } from '../lib/dashboard.mjs';

test('지휘소 설정: 부분 수정은 다른 도구·프로필을 보존하고 제공자는 검증한다', () => {
  const first=mergeSettings({}, {profile:{name:'검증'},tools:[{id:'customers',target:'C:\\업무 폴더\\고객.exe'}],provider:'gemini'});
  const next=mergeSettings(first, {tools:[{id:'forecast',target:'https://example.com/forecast'}],profile:{role:'마스터'}});
  assert.equal(next.profile.name,'검증');
  assert.equal(next.profile.role,'마스터');
  assert.equal(next.tools[0].target,first.tools[0].target);
  assert.equal(next.tools[1].target,'https://example.com/forecast');
  assert.equal(next.provider,'gemini');
  assert.equal(sanitizeSettings({provider:'unknown'}).provider,'codex');
  assert.equal(sanitizeSettings({provider:'claude'}).provider,'codex','지원하지 않는 도우미(확장 슬롯)는 코덱스로 본다');
  assert.equal(mergeSettings(next,{provider:'codex'}).provider,'codex');
});
test('지휘소 도구: 웹 주소·공백 포함 실행 파일 경로만 허용한다', () => {
  assert.equal(toolTarget('C:\\업무 폴더\\고객.exe').kind,'exe');
  assert.equal(toolTarget('https://example.com/?a=1').kind,'url');
  for(const target of ['javascript:alert(1)','file:///C:/a.exe','cmd.exe','C:\\a.bat','C:\\a.exe --flag','https://user:pass@example.com','C:\\a".exe']) assert.throws(()=>toolTarget(target));
});
test('가망고객: 이전 자료 호환, 단계·유입 경로가 공통 저장·재로드에서도 유지된다', () => {
  const old=sanitizeDashboard({leads:[{id:'old',handle:'고객',note:'기존 문의'}]});
  assert.equal(old.leads[0].stage,'new');
  assert.equal(old.leads[0].source,'');
  const changed=mergeDashboard(old,{leads:[{...old.leads[0],stage:'quote',source:'소개'}]});
  const loaded=sanitizeDashboard(JSON.parse(JSON.stringify(changed)));
  assert.equal(loaded.leads[0].stage,'quote');
  assert.equal(loaded.leads[0].source,'소개');
  assert.equal(sanitizeDashboard({leads:[{handle:'고객',stage:'wrong'}]}).leads[0].stage,'new');
});
