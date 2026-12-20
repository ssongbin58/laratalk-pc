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
