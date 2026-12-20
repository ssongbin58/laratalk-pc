// 브라우저 의존성 없이 화면 전환·초안 보존·IME 이벤트 순서를 검증한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import paths from '../public/lara-paths.js';

function classList(){const set=new Set();return {add:k=>set.add(k),remove:k=>set.delete(k),contains:k=>set.has(k),toggle(k,force){const on=force===undefined?!set.has(k):force;on?set.add(k):set.delete(k);return on;}};}
function element(){return {classList:classList(),dataset:{},textContent:'',value:'작성 중인 초안',innerHTML:'',setAttribute(){},insertAdjacentHTML(){}};}
test('지휘소 화면 전환: 업무 화면은 한 개, 채팅·작성 초안은 고정 유지',()=>{
  const nodes=new Map(); const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  const source=fs.readFileSync(new URL('../tools/partial-command.js',import.meta.url),'utf8').replace(/ccInstall\(\);\s*$/,'');
  const ctx=vm.createContext({window:{innerWidth:1440},document:{getElementById:get,body:element(),querySelector:()=>get('head'),querySelectorAll:()=>[]},currentView:'home',LARA_DOC_VIEWS:{single:'singleView',compare:'compareView',reply:'replyView',care:'careView',codex:'codexView'},laraScroll(){}});
  vm.runInContext(source,ctx);
  for(const view of ['home','care','leads','marketing','archive','tools','codex','single','compare','reply','chat']){
    ctx.currentView=view;vm.runInContext('ccApplyLayout()',ctx);
    assert.equal(get('chatView').classList.contains('hidden'),false,view+'에서도 채팅 유지');
    assert.equal(get('chatInput').value,'작성 중인 초안');
    const shown=['commandView','careView','leadsView','marketingView','archiveView','toolsView','codexView','singleView','compareView','replyView','chatHomeView'].filter(id=>!get(id).classList.contains('hidden'));
    assert.equal(shown.length,1,view+' 한 화면만 표시');
  }
  vm.runInContext('ccToggleChat(false)',ctx);assert.equal(ctx.document.body.classList.contains('chat-closed'),true);
  vm.runInContext('ccToggleChat(true)',ctx);assert.equal(ctx.document.body.classList.contains('chat-closed'),false);
  assert.equal(get('chatInput').value,'작성 중인 초안');
});
test('IME 조합 Enter: 확정 뒤 한 번 전송, 일반 Enter·Shift+Enter 동작 유지',async()=>{
  const source=fs.readFileSync(new URL('../tools/partial-chat.js',import.meta.url),'utf8');
  const composer=source.slice(source.indexOf('function chatInitComposer()'),source.indexOf('/* ── 첨부: 버튼'));
  const handlers=new Map();const sent=[];
  const input={dataset:{},value:'안녕',addEventListener:(name,fn)=>handlers.set(name,fn),blur(){},focus(){}};
  const ctx=vm.createContext({document:{getElementById:id=>id==='chatInput'?input:{addEventListener(){}}},setTimeout,clearTimeout,Date,chatSend(){sent.push(input.value);input.value='';},chatAutoGrow(){}});
  vm.runInContext(composer+'\nchatInitComposer();',ctx);
  const enter={key:'Enter',keyCode:229,isComposing:true,preventDefault(){}};
  handlers.get('compositionstart')();handlers.get('keydown')(enter);
  assert.deepEqual(sent,[]);
  input.value='안녕하세요';handlers.get('compositionend')();await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(sent,['안녕하세요']);
  input.value='다음';handlers.get('keydown')({...enter,keyCode:13,isComposing:false,shiftKey:true});assert.equal(sent.length,1);
  handlers.get('keydown')({...enter,keyCode:13,isComposing:false});assert.deepEqual(sent,['안녕하세요','다음']);
});
test('보관함 첨부: 별칭·이미지·문서 연결은 유지하고 폴더 밖 경로는 제외',()=>{
  const source=fs.readFileSync(new URL('../tools/partial-chat.js',import.meta.url),'utf8');
  const start=source.indexOf('function laraArchiveText(');const end=source.indexOf('async function laraApi(',start);
  const ctx=vm.createContext({window:{LaraPaths:paths}});vm.runInContext(source.slice(start,end),ctx);
  const body=ctx.laraArchiveText('견적 결과\n![그림](work/a.png)',{inline_images:{'work/a.png':'attachments/image.png'},files:['attachments/견적.pdf','../secret.txt']});
  assert.ok(body.includes('/api/local/attachment?path=attachments%2Fimage.png'));
  assert.ok(body.includes('견적.pdf'));
  assert.ok(!body.includes('../secret'));
  assert.equal((body.match(/attachments%2Fimage.png/g)||[]).length,1);
});
test('생성한 HTML: 모든 인라인 스크립트 문법·지휘소 소스 동기화 확인',()=>{
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  for(const match of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(match[1]);
  assert.ok(html.includes(fs.readFileSync(new URL('../tools/partial-command.js',import.meta.url),'utf8').trim()));
});

test('작업 도우미 선택: 기본 코덱스는 막히지 않고, 제미나이 선택은 서버에 저장된다', async () => {
  const nodes=new Map(); const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  const calls=[]; const providerChanges=[];
  const settings={profile:{name:'김성빈',role:'판매마스터',branch:'광주 어등대리점'},threadHandle:'hyundai.raraland',provider:'codex',tools:[{id:'customers',name:'고객관리센터',target:''},{id:'forecast',name:'예측물량 조회',target:''},{id:'commission',name:'수당 계산기',target:''},{id:'evwork',name:'전기차 업무센터',target:''}]};
  const laraApi=async(path,opts={})=>{calls.push({path,opts}); if(opts.method==='PUT') return {ok:true,data:{settings:{...settings,provider:opts.body.provider}}}; return {ok:true,data:{settings}};};
  const source=fs.readFileSync(new URL('../tools/partial-command.js',import.meta.url),'utf8').replace(/ccInstall\(\);\s*$/,'');
  const ctx=vm.createContext({window:{innerWidth:1440},document:{getElementById:get,body:element(),querySelector:()=>get('head'),querySelectorAll:()=>[]},currentView:'home',LARA_DOC_VIEWS:{single:'singleView',compare:'compareView',reply:'replyView',care:'careView',codex:'codexView'},laraScroll(){},laraApi,cxProviderChanged:p=>providerChanges.push(p),cx:{status:null,job:null},dash:{doc:null},arch:{doc:null},dashToday:()=>'2026-12-20',archWhen:()=>'',showToast(){}});
  vm.runInContext(source,ctx);
  assert.equal(vm.runInContext('ccProvider()',ctx),'codex','설정을 읽기 전에도 기본은 코덱스');
  // 설정을 못 읽어도(서버가 옛 버전·일시 오류) 코덱스 기본값으로 계속 쓸 수 있어야 한다.
  ctx.laraApi=async()=>({ok:false,data:null});
  await vm.runInContext('ccLoadSettings()',ctx);
  assert.equal(vm.runInContext('ccProvider()',ctx),'codex');
  assert.equal(vm.runInContext('cc.settings.provider',ctx),'codex');
  // 코덱스에서 제미나이로 바꾸면 화면·CX 상태·서버 저장이 모두 같은 값으로 움직인다.
  ctx.laraApi=laraApi;
  await vm.runInContext("ccSelectProvider('gemini')",ctx);
  assert.equal(vm.runInContext('ccProvider()',ctx),'gemini');
  assert.deepEqual(providerChanges,['gemini']);
  assert.equal(calls.at(-1).path,'/api/local/command-settings');
  assert.equal(calls.at(-1).opts.body.provider,'gemini');
  assert.equal(get('ccProvider').value,'gemini');
  assert.equal(get('ccPcProvider').value,'gemini');
  // 알 수 없는 값은 코덱스로 정규화한다.
  await vm.runInContext("ccSelectProvider('claude')",ctx);
  assert.equal(vm.runInContext('ccProvider()',ctx),'codex');
  // 예전의 '선택한 도우미의 실행 연결은 준비 중' 차단 문구는 들어가면 안 된다.
  const html=fs.readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
  assert.ok(!html.includes('실행 연결은 준비 중'));
  assert.ok(html.includes('return "home"; })();'), '첫 화면은 지휘소(home)');
  assert.ok(html.includes('<option value="gemini">제미나이 (Gemini)</option>'));
  assert.ok(html.includes('<option value="codex">코덱스 (Codex)</option>'));
});

test('안부 화면 문구: 프리셋 톤·직접 고친 문구·2017년 이전 필터 기본값이 화면 로직에 있다', () => {
  const listeners={};
  const source=fs.readFileSync(new URL('../tools/partial-care.js',import.meta.url),'utf8');
  const ctx=vm.createContext({window:{},document:{addEventListener:(n,fn)=>{listeners[n]=fn;},getElementById:()=>null},console});
  vm.runInContext(source,ctx);
  assert.equal(vm.runInContext('care.tone',ctx),'daily');
  assert.equal(vm.runInContext('care.includeBefore2017',ctx),false);
  vm.runInContext("care.data={ok:true,manager:'김성빈',today:'2026-12-11',tones:[{id:'daily',label:'일상',template:'안녕하세요 {고객명} 고객님, {담당자}입니다.'},{id:'seollal',label:'설날',template:'새해 복 많이 받으세요, {고객명} 고객님.'}]}",ctx);
  assert.equal(vm.runInContext("careMessageFor({id:1,phone:'01011112222',alias:'홍길동'})",ctx),'안녕하세요 홍길동 고객님, 김성빈입니다.');
  assert.equal(vm.runInContext("careMessageFor({id:2,phone:'01011113333',alias:''})",ctx),'안녕하세요 고객님, 김성빈입니다.');
  // 직접 고친 문구가 우선하고, 톤을 바꾸면 프리셋으로 초기화된다.
  vm.runInContext("care.edits['1']='직접 고친 문구'; careSetTone('seollal');",ctx);
  assert.equal(vm.runInContext("careMessageFor({id:1,phone:'01011112222',alias:'홍길동'})",ctx),'새해 복 많이 받으세요, 홍길동 고객님.');
  vm.runInContext("care.edits['1']='직접 고친 문구';",ctx);
  assert.equal(vm.runInContext("careMessageFor({id:1,phone:'01011112222',alias:'홍길동'})",ctx),'직접 고친 문구');
  // 오늘 대상자(오늘 날짜 계획만)와 SMS 링크
  vm.runInContext("care.data.plans=[{day:'2026-12-11',recipients:[{id:1,ready:true,phone:'01011112222',alias:'홍길동',name:'홍길동'}]},{day:'2026-12-12',recipients:[{id:3,ready:true,phone:'01099998888'}]}];",ctx);
  assert.equal(vm.runInContext('careTodayTargets().length',ctx),1);
  assert.equal(vm.runInContext("careIsChecked({id:1,ready:true})",ctx),true,'발송 가능한 대상은 기본 체크');
  assert.equal(vm.runInContext("careIsChecked({id:9,ready:false,reason:'수신 동의 확인'})",ctx),false,'확인 필요 대상은 기본 해제');
  const href=vm.runInContext("careSmsHref('010-1111-2222','한글 문구')",ctx);
  assert.ok(href.startsWith('sms:01011112222?body='));
  assert.ok(href.endsWith(encodeURIComponent('한글 문구')));
});
