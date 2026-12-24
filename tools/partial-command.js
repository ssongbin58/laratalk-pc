/* 지휘소는 기존 dashboard/archive/care/codex API와 저장 흐름을 재사용한다. */
const CC_DEFAULT_SETTINGS = {
  profile: { name: '김성빈', role: '판매마스터', branch: '광주 어등대리점' },
  threadHandle: 'hyundai.raraland',
  provider: 'codex',
  tools: [
    { id: 'customers', name: '고객관리센터', target: '' },
    { id: 'forecast', name: '예측물량 조회', target: '' },
    { id: 'commission', name: '수당 계산기', target: '' },
    { id: 'evwork', name: '전기차 업무센터', target: '' },
  ],
  calendar: { primary: '', customer: '' },
};
const cc = { settings: JSON.parse(JSON.stringify(CC_DEFAULT_SETTINGS)), care: null, careAt: 0, careLoading: false, calendar: null, calendarAt: 0, calendarLoading: false, calKey: '', closedCats: {}, modalReturn: null, chatClosed: window.innerWidth <= 720, day: '', refreshAt: 0, popupChecked: false };
/** 지금 고른 작업 도우미 — 화면 표시와 실제 실행이 같은 값 하나만 본다. */
function ccProvider() { return cc.settings && cc.settings.provider === 'gemini' ? 'gemini' : 'codex'; }
function ccProviderLabel(provider) { return (provider || ccProvider()) === 'gemini' ? '제미나이' : '코덱스'; }
const CC_VIEWS = { home:'commandView', leads:'leadsView', marketing:'marketingView', shari:'shariView', archive:'archiveView', tools:'toolsView', chat:'chatHomeView' };
const CC_LABELS = { home:'지휘소', chat:'라라 채팅', care:'고객·안부', leads:'가망고객', marketing:'스레드 마케팅', shari:'스하리 현황', archive:'작업 보관함', tools:'내 도구 모음', doublepick:'더블픽 안내', mileage:'주행거리 패널티', codex:'PC 작업', single:'단일 안내', compare:'차종 비교', reply:'답문의' };
// 도구가 늘어도 복잡하지 않게 5개 카테고리로 묶는다. 하위 항목은 서랍·모바일 메뉴에서도 그대로 보인다.
const CC_CATS = [
  { id:'office', icon:'home', label:'오피스 홈', view:'home' },
  { id:'sales', icon:'briefcase', label:'영업·견적실', items:[
    { view:'single', icon:'file', label:'단일 안내' },
    { view:'compare', icon:'scale', label:'차종 비교' },
    { view:'reply', icon:'mail', label:'답문의' },
    { view:'doublepick', icon:'coin', label:'더블픽 안내' },
    { view:'mileage', icon:'road', label:'주행거리 패널티' },
    { tool:'forecast', icon:'car', label:'예측물량 조회' },
    { tool:'commission', icon:'coin', label:'수당 계산기' },
  ]},
  { id:'care', icon:'users', label:'고객·안부실', items:[
    { view:'care', icon:'users', label:'고객·안부' },
    { view:'leads', icon:'userplus', label:'가망고객' },
    { tool:'customers', icon:'window', label:'고객관리센터 실행' },
  ]},
  { id:'marketing', icon:'megaphone', label:'마케팅실', items:[
    { view:'marketing', icon:'threads', label:'스레드 마케팅' },
    { view:'shari', icon:'heart', label:'스하리 현황' },
  ]},
  { id:'dev', icon:'terminal', label:'개발·PC실', items:[
    { view:'codex', icon:'terminal', label:'PC 작업 (코덱스·제미니)' },
    { tool:'evwork', icon:'bolt', label:'전기차 업무센터 실행' },
    { view:'archive', icon:'archive', label:'작업 보관함' },
    { view:'chat', icon:'chat', label:'라라 채팅' },
  ]},
];
const CC_STAGES = { new:'새 문의', consulting:'상담 중', quote:'견적 안내', won:'계약 완료' };
const CC_ICONS = {
  home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z"/>',
  chat:'<path d="M20 11a8 8 0 0 1-8 8H5l-3 3V11a9 9 0 0 1 18 0Z"/><path d="M7 10h8M7 14h5"/>',
  users:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
  threads:'<path d="M19 6c-2-4-11-4-14 0-3 5-2 14 4 15 7 2 13-5 9-10-3-4-11-3-11 1 0 5 8 6 8-3 0-4-5-5-7-3"/>',
  archive:'<path d="M3 7h18v14H3zM2 3h20v4H2zM9 12h6"/>',
  tools:'<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V3h8v4M3 12h18M10 12v3h4v-3"/>',
  terminal:'<rect x="2" y="3" width="20" height="16" rx="2"/><path d="m6 8 3 3-3 3M12 14h5M8 22h8"/>',
  sun:'<circle cx="12" cy="12" r="4"/><path d="M12 1v2M12 21v2M1 12h2M21 12h2M4 4l2 2M18 18l2 2M4 20l2-2M18 6l2-2"/>',
  check:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="m8 12 3 3 5-6"/>',
  file:'<path d="M5 2h9l5 5v15H5zM14 2v6h5M8 13h8M8 17h6"/>',
  image:'<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1.5"/><path d="m3 18 5-5 4 3 4-6 5 7"/>',
  refresh:'<path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/>',
  menu:'<path d="M4 6h16M4 12h16M4 18h16"/>',
  plus:'<path d="M12 4v16M4 12h16"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>',
  link:'<path d="M13 4h7v7M20 4 10 14M10 5H4v15h15v-6"/>',
  scale:'<path d="M12 3v18M5 7h14M5 7l-3 6a3 3 0 0 0 6 0Zm14 0-3 6a3 3 0 0 0 6 0Z"/>',
  mail:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
  coin:'<circle cx="12" cy="12" r="9"/><path d="M12 7v10M9.5 9.8h4.3a2.2 2.2 0 0 1 0 4.4H9.5"/>',
  road:'<path d="M7 3 4 21M17 3l3 18M12 4v3M12 10v3M12 16v4"/>',
  briefcase:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18"/>',
  megaphone:'<path d="M3 10v4a1 1 0 0 0 1 1h2l5 4V5L6 9H4a1 1 0 0 0-1 1Zm13-2a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14"/>',
  calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  settings:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  heart:'<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z"/>',
  bolt:'<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/>',
  car:'<path d="M5 16h14l1-5-2-5H6L4 11Zm0 0v3M19 16v3M7 16a2 2 0 1 0 4 0M13 16a2 2 0 1 0 4 0"/>',
  userplus:'<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M19 8v6M16 11h6"/>',
  window:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M8 4v5"/>',
};
function ccIcon(name) { return '<svg class="cc-icon" viewBox="0 0 24 24" aria-hidden="true">'+(CC_ICONS[name] || CC_ICONS.file)+'</svg>'; }
function ccEl(id) { return document.getElementById(id); }
function ccEscape(value) { return String(value ?? '').replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
function ccHydrateIcons(root = document) { root.querySelectorAll('[data-icon]').forEach(el => { const name=el.dataset.icon; el.removeAttribute('data-icon'); el.insertAdjacentHTML('afterbegin',ccIcon(name)); }); }
function ccApplyLayout() {
  if (!ccEl('commandView')) return;
  const view = CC_LABELS[currentView] ? currentView : 'home';
  const isDoc = ['care','codex','single','compare','reply','doublepick','mileage'].includes(view);
  ccEl('paneDoc').classList.remove('hidden');
  ccEl('chatView').classList.remove('hidden');
  document.querySelector('#paneDoc > .doc-head').classList.toggle('hidden',!isDoc);
  for (const [key,id] of Object.entries(CC_VIEWS)) ccEl(id).classList.toggle('hidden',key !== view);
  for (const [key,id] of Object.entries(LARA_DOC_VIEWS)) ccEl(id).classList.toggle('hidden',key !== view);
  ccEl('docScroll').classList.toggle('hidden',!['single','compare','reply','doublepick','mileage'].includes(view));
  ccEl('carCard').classList.toggle('hidden',!['single','compare'].includes(view));
  ccEl('ccPageTitle').textContent = CC_LABELS[view];
  ccEl('docViewTitle').textContent = CC_LABELS[view];
  document.querySelectorAll('[data-cc-view]').forEach(btn => { const active=btn.dataset.ccView === view || (btn.dataset.ccView==='tools' && ['single','compare','reply'].includes(view)); btn.classList.toggle('active',active); if(active) btn.setAttribute('aria-current','page'); else btn.removeAttribute('aria-current'); });
  // 5개 카테고리 가운데 지금 화면이 속한 곳을 표시하고, 지워진(접힌) 상태를 반영한다
  const activeCat = CC_CATS.find(cat => (cat.view && cat.view === view) || (cat.items || []).some(it => it.view === view));
  document.querySelectorAll('[data-cc-cat]').forEach(catEl => { catEl.classList.toggle('has-active', !!activeCat && catEl.dataset.ccCat === activeCat.id); });
  document.querySelectorAll('[data-cc-cat-toggle]').forEach(head => { const id = head.dataset.ccCatToggle; const closed = !!cc.closedCats[id]; head.setAttribute('aria-expanded', String(!closed)); const box = ccEl('ccCat-' + id); if (box) box.classList.toggle('is-collapsed', closed); });
  document.body.classList.toggle('chat-closed',cc.chatClosed);
  ccEl('ccDockToggle').textContent = cc.chatClosed ? '라라 비서 열기' : '비서 접기';
  ccEl('ccDockToggle').setAttribute('aria-expanded',String(!cc.chatClosed));
  ccEl('ccDockToggle').insertAdjacentHTML('afterbegin',ccIcon('chat'));
  document.body.classList.remove('side-collapsed');
  if (typeof rtSyncBack === 'function') rtSyncBack();
}
function ccToggleChat(force) { cc.chatClosed=typeof force==='boolean' ? !force : !cc.chatClosed; ccApplyLayout(); if(!cc.chatClosed) laraScroll(true); }
function ccAsk(text) { ccToggleChat(true); const input=ccEl('chatInput'); input.value = input.value.trim() ? input.value+'\n'+text : text; chatAutoGrow(input); input.focus(); }
function ccRender() {
  if (!ccEl('commandView')) return;
  const doc=dash.doc;
  const leads=doc?.leads || [];
  const tasks=doc?.tasks || [];
  const today=dashToday();
  ccEl('ccToday').textContent=new Date().toLocaleDateString('ko-KR',{month:'long',day:'numeric',weekday:'long'});
  ccEl('ccTaskCount').textContent=doc ? tasks.filter(t=>t.done).length+' / '+tasks.length+' 완료' : '불러오는 중';
  ccEl('ccThreadLeads').textContent=doc ? leads.filter(l=>['threads','스레드'].includes(l.source)).length : '—';
  ccEl('ccPipeline').innerHTML=Object.entries(CC_STAGES).map(([k,label])=>'<div class="cc-stage"><b>'+(doc ? leads.filter(l=>(l.stage || 'new')===k).length : '—')+'</b><span>'+label+'</span></div>').join('');
  const items=arch.doc?.items || [];
  ccEl('ccRecent').innerHTML=items.length ? items.slice(0,3).map(it=>'<button class="cc-recent-row" type="button" data-cc-archive="'+ccEscape(it.id)+'"><span class="cc-file-icon">'+ccIcon(/이미지|사진|\.(png|jpg)/i.test(it.title+' '+it.body)?'image':'file')+'</span><span class="cc-file-info"><b>'+ccEscape(it.title || '보관한 작업')+'</b><small>'+ccEscape(archWhen(it.updated_at || it.created_at))+'</small></span><span aria-hidden="true">↗</span></button>').join('') : '<div class="cc-empty">'+(arch.doc ? '아직 보관한 작업이 없어요.<br>라라의 답변에서 보관을 눌러 첫 작업을 남겨 보세요.' : '작업 보관함을 불러오고 있어요.')+'</div>';
  ccRenderCare(); ccRenderLeads(); ccRenderPc(); ccRenderOfficeStatus();
  if (cc.settings) ccRenderSettings();
}

/** 지휘소 상단의 '오늘의 안부' 안내 단추 — 오늘 대상자가 있을 때만 보인다. */
function ccRenderCareAlert(data) {
  const btn = ccEl('ccCareAlert');
  if (!btn) return;
  const count = data && data.ok ? Number(data.todayCustomerCount) || 0 : 0;
  btn.classList.toggle('hidden', !count);
  const num = ccEl('ccCareAlertCount');
  if (num) num.textContent = String(count);
}
function ccRenderCareTones() {
  const box=ccEl('ccCareTones');
  if (!box || typeof careToneChipsHtml !== 'function') return;
  try { box.innerHTML=careToneChipsHtml(); } catch {}
}
function ccRenderCare() {
  const data=cc.care;
  if (typeof window.careUpdateTopAlert === 'function') window.careUpdateTopAlert(data);
  ccRenderCareTones();
  if (!ccEl('ccBrief')) return;
  if (!data) { ccEl('ccBrief').innerHTML='<p>오늘의 고객 자료를 확인하고 있어요.</p>'; return; }
  if (!data.ok) { ccEl('ccBrief').innerHTML='<div class="cc-metrics"><div class="cc-metric"><strong>—</strong><span>오늘 안부 대상</span></div></div><p>'+ccEscape(data.error || '고객 자료를 불러오지 못했습니다.')+'</p>'; return; }
  const plans=(data.plans || []).filter(p=>p.day===data.today);
  // 계획별 목록은 잘릴 수 있다. 고객 수는 서버가 전체 명단에서 중복 제거해 집계한다.
  ccEl('ccBrief').innerHTML='<div class="cc-metrics"><div class="cc-metric"><strong>'+(data.todayCustomerCount ?? '—')+'<small>명</small></strong><span>오늘 안부 대상</span></div><div class="cc-metric"><strong>'+plans.length+'<small>건</small></strong><span>오늘 안부 계획</span></div></div><p>발송 가능 '+(data.todayReadyCustomerCount ?? '확인 필요')+'명 · 대상자와 문구를 확인해 주세요.</p>';
  ccRenderOfficeStatus();
}
async function ccLoadCare() {
  if(cc.careLoading) return;
  cc.careLoading=true;
  try {
    const r = await laraApi('/api/care/today?days=0');
    cc.care = r.ok && r.data ? r.data : { ok: false, error: r.data?.error || '고객 자료를 불러오지 못했습니다.' };
    cc.careAt = Date.now();
    ccRenderCare();
    // 오늘 안부 대상자가 있으면 확인 팝업을 띄운다(하루 한 번 / 탭에 처음 들어올 때).
    if (typeof window.careCheckTodayPopup === 'function') window.careCheckTodayPopup();
  } finally { cc.careLoading = false; }
}
function ccSlotFallback(provider) {
  const label=ccProviderLabel(provider);
  const st=(typeof cx!=='undefined' && cx && cx.statusBy) ? cx.statusBy[provider] : null;
  const job=(typeof cx!=='undefined' && cx && cx.slots && cx.slots[provider]) ? cx.slots[provider].job : (ccProvider()===provider && typeof cx!=='undefined' && cx ? cx.job : null);
  if (job && job.state==='running') return {state:'running', text:label+' 작업 중'};
  if (job && job.state==='done') return {state:'done', text:label+' 작업 완료'};
  if (job && (job.state==='failed' || job.state==='stopped')) return {state:'error', text:label+' 확인 필요'};
  if (st) return st.installed ? {state:'ready', text:label+' 준비됨'} : {state:'missing', text:label+' 설치 필요'};
  return {state:'checking', text:label+' 상태 확인 중…'};
}
function ccRenderPc() {
  const getInfo=(provider)=>{ try { if (typeof cxSlotInfo==='function') return cxSlotInfo(provider); } catch {} return ccSlotFallback(provider); };
  const codex=getInfo('codex');
  const gemini=getInfo('gemini');
  const put=(id,val)=>{ const el=ccEl(id); if(el) el.textContent=val; };
  put('ccPcCodexText', codex.text);
  put('ccPcGeminiText', gemini.text);
  const cdot=ccEl('ccPcCodexState'), gdot=ccEl('ccPcGeminiState');
  if(cdot) cdot.dataset.state=codex.state;
  if(gdot) gdot.dataset.state=gemini.state;
  const running=codex.state==='running' || gemini.state==='running';
  const anyMissing=codex.state==='missing' && gemini.state==='missing';
  const tag=ccEl('ccPcTag');
  if(tag) tag.textContent=running ? '동시 작업 중' : anyMissing ? '연결 필요' : (codex.state==='done' || gemini.state==='done') ? '완료' : (codex.state==='ready' || gemini.state==='ready') ? '준비됨' : '확인 중';
  const status=ccEl('ccPcStatus');
  if(status) status.textContent=running ? [codex.state==='running'?'코덱스 작업 중':'',gemini.state==='running'?'제미나이 작업 중':''].filter(Boolean).join(' · ') : '두 도우미를 각각 독립 슬롯으로 동시에 실행할 수 있어요.';
}
function ccRenderSettings() {
  const s=cc.settings;
  ccEl('ccGreeting').textContent=s.profile.name+' 님의 지휘소';
  ccEl('ccProfileName').textContent=s.profile.name+' '+s.profile.role;
  ccEl('ccProfileBranch').textContent=s.profile.branch;
  ccEl('ccThreadHandle').textContent='@'+s.threadHandle;
  ccEl('ccMarketingHandle').textContent='@'+s.threadHandle;
  ccEl('ccThreadLink').href='https://www.threads.net/@'+encodeURIComponent(s.threadHandle);
  const provider=ccProvider();
  ccEl('ccProvider').value=provider;
  const note=provider==='gemini' ? '설치된 Gemini CLI를 Google 계정 로그인으로 씁니다. 무료 한도 안에서 돌아가요.' : '설치된 코덱스(Codex CLI)의 로그인·작업 상태를 사용합니다.';
  ccEl('ccProviderNote').textContent=note;
  ccEl('ccQuickTools').innerHTML=s.tools.map(t=>'<button class="cc-button" type="button" data-cc-tool="'+t.id+'">'+ccIcon('tools')+ccEscape(t.name)+'</button>').join('');
  ccEl('ccToolList').innerHTML=s.tools.map(t=>'<article class="cc-card"><h2>'+ccIcon('tools')+ccEscape(t.name)+'</h2><p class="cc-muted">'+ccEscape(t.target || '실행 위치를 지정해 주세요.')+'</p><div class="cc-inline"><button class="cc-primary" type="button" data-cc-tool="'+t.id+'">'+(t.target?'실행':'연결 설정')+'</button><button class="cc-button" type="button" data-cc-edit-tool="'+t.id+'">설정 수정</button></div></article>').join('');
  const providerSelect=ccEl('ccPcProvider');
  if(providerSelect) providerSelect.value=provider;
  // 실행 단추는 선택한 도우미의 설치·실행 가능 여부로만 막는다(partial-codex.js 의 cxRenderStatus 와 같은 규칙).
  const runBtn=ccEl('cxRunBtn'); if(runBtn) runBtn.disabled=!!(cx.slots && cx.slots.codex && cx.slots.codex.job && cx.slots.codex.job.state==='running') || !(cx.status && cx.status.provider===provider && cx.status.installed && cx.status.runnable !== false);
  ccEl('ccPcProviderNote').textContent=note;
  ccRenderOfficeStatus();
}
async function ccSaveSettings(patch) {
  const r=await laraApi('/api/local/command-settings',{method:'PUT',body:patch});
  if(!r.ok || !r.data?.settings) throw new Error(r.data?.error || '설정을 저장하지 못했습니다.');
  cc.settings=r.data.settings; ccRenderSettings(); return true;
}
async function ccLoadSettings() {
  const r=await laraApi('/api/local/command-settings');
  if(r.ok && r.data?.settings){
    const before=ccProvider();
    cc.settings=r.data.settings;
    ccRender();
    ccSyncCalendarKey();
    if (before !== ccProvider() && typeof cxProviderChanged === 'function') cxProviderChanged(ccProvider());
  } else {
    // 설정을 못 읽어도 기본값(코덱스)으로 화면은 그대로 쓸 수 있게 둔다.
    ccRender();
    showToast('지휘소 설정을 불러오지 못해 기본값으로 표시합니다. 새로고침해 주세요.');
  }
}
async function ccSelectProvider(value) {
  const provider=value==='gemini' ? 'gemini' : 'codex';
  const prev=ccProvider();
  if (provider===prev) { ccRenderSettings(); return; }
  // 화면 표시를 먼저 맞추고(cx.status 등은 cxProviderChanged 가 바꿔 준다) 서버에 저장한다.
  cc.settings={...cc.settings, provider};
  ccRenderSettings();
  if (typeof cxProviderChanged === 'function') cxProviderChanged(provider);
  try { await ccSaveSettings({provider}); ccRenderPc(); }
  catch(e) {
    cc.settings={...cc.settings, provider:prev};
    ccRenderSettings();
    if (typeof cxProviderChanged === 'function') cxProviderChanged(prev);
    showToast(e.message||'도우미 설정을 저장하지 못했어요');
  }
}
function ccOpenModal(title, fields, submit) {
  cc.modalReturn=document.activeElement;
  ccEl('ccModalTitle').textContent=title; ccEl('ccFormFields').innerHTML=fields; ccEl('ccFormError').textContent='';
  ccEl('ccForm').onsubmit=async e=> { e.preventDefault(); const button=e.submitter; if(button) button.disabled=true; try { await submit(new FormData(e.target)); ccCloseModal(); } catch(err) { ccEl('ccFormError').textContent=err.message; } finally { if(button) button.disabled=false; } };
  ccEl('ccModal').classList.add('open'); ccEl('ccFormFields').querySelector('input,select,textarea')?.focus();
}
function ccCloseModal() { ccEl('ccModal').classList.remove('open'); cc.modalReturn?.focus(); }
function ccField(label,name,value='',extra='') { return '<label class="cc-field">'+label+'<input name="'+name+'" value="'+ccEscape(value)+'" '+extra+'></label>'; }
function ccOpenSettings() {
  if(!cc.settings) return showToast('설정을 불러온 후 다시 시도해 주세요.');
  const s=cc.settings;
  ccOpenModal('프로필 · 스레드 계정',ccField('이름','name',s.profile.name,'required maxlength="40"')+ccField('직함','role',s.profile.role,'required maxlength="40"')+ccField('소속','branch',s.profile.branch,'required maxlength="60"')+ccField('스레드 아이디 (@ 제외)','handle',s.threadHandle,'required pattern="[a-zA-Z0-9._]+" maxlength="60"'),async form=>ccSaveSettings({profile:{name:form.get('name'),role:form.get('role'),branch:form.get('branch')},threadHandle:form.get('handle')}));
}
function ccEditTool(id) {
  const t=cc.settings?.tools.find(t=>t.id===id); if(!t) return;
  ccOpenModal('도구 연결 설정',ccField('도구 이름','name',t.name,'required maxlength="60"')+ccField('웹 주소 또는 실행 파일 전체 경로','target',t.target,'maxlength="1000" placeholder="https://… 또는 C:\\…\\프로그램.exe"')+'<p>전기차 업무센터는 EVWorkCenter 실행 파일을 지정하세요. 비워 두면 연결이 해제됩니다.</p>',async form=>ccSaveSettings({tools:[{id,name:form.get('name'),target:form.get('target')}]}));
}
async function ccOpenTool(id) {
  const t=cc.settings?.tools.find(t=>t.id===id); if(!t) return showToast('도구 설정을 불러오지 못했습니다. 새로고침해 주세요.');
  if(!t.target) return ccEditTool(id);
  // 웹 주소는 클릭 이벤트 안에서 열어 팝업 차단을 피한다. 서버에서 검증된 주소만 저장된다.
  if(/^https?:\/\//i.test(t.target)) { window.open(t.target,'_blank','noopener'); return; }
  const r=await laraApi('/api/local/tools/open',{method:'POST',body:{id}});
  showToast(r.ok ? '프로그램을 실행했습니다.' : r.data?.error || '프로그램을 실행하지 못했습니다.');
}
function ccRenderLeads() {
  const query=(ccEl('ccLeadQuery')?.value || '').toLowerCase(); const stage=ccEl('ccLeadFilter')?.value;
  const items=(dash.doc?.leads || []).filter(l=>(!stage || (l.stage || 'new')===stage) && (l.handle+' '+l.note+' '+l.source).toLowerCase().includes(query));
  ccEl('ccLeadList').innerHTML=items.length ? items.map(l=>'<div class="cc-lead-row"><div><b>'+ccEscape(l.handle || '이름 없음')+'</b><p>'+ccEscape(l.note)+'</p><small class="cc-muted">'+ccEscape(l.source==='threads'?'스레드':l.source || '유입 경로 미지정')+' · '+ccEscape(l.date || '날짜 미지정')+'</small></div><span class="cc-tag">'+CC_STAGES[l.stage || 'new']+'</span><button class="cc-button" type="button" data-cc-edit-lead="'+ccEscape(l.id)+'">수정</button><button class="cc-button" type="button" data-cc-delete-lead="'+ccEscape(l.id)+'">삭제</button></div>').join('') : '<div class="cc-empty">'+(dash.doc ? '표시할 가망고객이 없습니다. 고객을 직접 등록해 보세요.' : '가망고객을 불러오는 중입니다.')+'</div>';
}
function ccEditLead(id) {
  if(!dash.doc) return showToast('고객 목록을 불러온 후 다시 시도해 주세요.');
  const lead=dash.doc.leads.find(l=>l.id===id) || {};
  ccOpenModal(id?'가망고객 수정':'가망고객 등록',ccField('이름 또는 아이디','handle',lead.handle,'required maxlength="60"')+ccField('유입 경로','source',lead.source,'maxlength="40" placeholder="예: 소개, 방문, threads"')+'<label class="cc-field">상담 단계<select name="stage">'+Object.entries(CC_STAGES).map(([key,label])=>'<option value="'+key+'"'+((lead.stage || 'new')===key?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+ccField('등록일','date',lead.date || dashToday(),'type="date"')+'<label class="cc-field">메모<textarea name="note" maxlength="300">'+ccEscape(lead.note || '')+'</textarea></label>',async form=> {
    if(id && !dash.doc.leads.some(l=>l.id===id)) throw new Error('다른 창에서 삭제된 고객입니다. 목록을 새로 확인해 주세요.');
    const next={id:id || dashNewId('ld'),handle:form.get('handle'),source:form.get('source'),stage:form.get('stage'),date:form.get('date'),note:form.get('note')};
    const leads=id ? dash.doc.leads.map(l=>l.id===id?next:l) : [...dash.doc.leads,next];
    const ok=await dashCommit({...dash.doc,leads}); if(!ok) throw new Error('고객을 저장하지 못했습니다. 입력 내용을 유지했습니다.');
  });
}
function ccDeleteLead(id) {
  const lead=dash.doc?.leads.find(l=>l.id===id);
  if(lead && window.confirm((lead.handle || '선택한 고객')+'을 가망고객 목록에서 삭제할까요?')) dashAct('del-lead',id);
}
function ccToggleCat(id) {
  cc.closedCats[id] = !cc.closedCats[id];
  ccApplyLayout();
}

/** 오피스 일러스트 이름표의 상태 배지 — 가진 자료만으로 사실대로 적는다. */
function ccRenderOfficeStatus() {
  if (!ccEl('ccPinLayul')) return;
  const set = (id, text, state) => { const el = ccEl(id); if (!el) return; el.textContent = text; if (el.dataset) el.dataset.state = state || 'ready'; };
  const care = cc.care;
  if (care && care.ok) {
    const n = Number(care.todayCustomerCount) || 0;
    set('ccPinLayul', n ? `오늘 안부 ${n}명` : '오늘 안부 없음', n ? 'busy' : 'ready');
  } else set('ccPinLayul', '고객·안부', 'ready');
  set('ccPinLael', '스레드 소통', 'ready');
  let carText = '영업·견적';
  try { if (typeof cars !== 'undefined' && Array.isArray(cars) && cars.length) carText = `견적 차종 ${cars.length}대`; } catch {}
  set('ccPinLabom', carText, 'ready');
  let pcText = 'PC 개발';
  let pcState = 'ready';
  try {
    const cxObj = typeof cx !== 'undefined' ? cx : null;
    const slots = cxObj && cxObj.slots ? cxObj.slots : {};
    const running = ['codex', 'gemini'].some(p => slots[p] && slots[p].job && slots[p].job.state === 'running');
    const st = cxObj && cxObj.status ? cxObj.status : null;
    if (running) { pcText = '작업 중'; pcState = 'busy'; }
    else if (st) { const label = ccProviderLabel(st.provider || ccProvider()); pcText = st.installed ? label + ' 준비됨' : label + ' 설치 필요'; pcState = st.installed ? 'ready' : 'warn'; }
  } catch {}
  set('ccPinLao', pcText, pcState);
  set('ccPinBoss', '지휘 중', 'ready');
}

/* ── 📅 구글 캘린더 일정 카드 (서버 /api/calendar 가 읽은 .ics 를 보여 준다) ── */
function calEventHtml(e) {
  const time = e.allDay ? '종일' : (e.time || (e.endTime && e.endTime !== e.startTime ? `${e.startTime}–${e.endTime}` : (e.startTime || '')));
  const src = e.source === 'customer' ? '고객관리' : '기본';
  return '<div class="cc-cal-event" data-source="' + ccEscape(e.source || '') + '"><span class="cc-cal-time">' + ccEscape(time) + '</span><div class="cc-cal-info"><b>' + ccEscape(e.summary || '(제목 없음)') + '</b>' + (e.location ? '<small>' + ccEscape(e.location) + '</small>' : '') + '</div><span class="cc-cal-src">' + ccEscape(src) + '</span></div>';
}
function calEmptyText(text) { return '<div class="cc-cal-none">' + ccEscape(text) + '</div>'; }
function calToday() { return new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Seoul', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date()); }
function calMonth() { return cc.calMonth || (cc.calMonth = calToday().slice(0,7)); }
function calMoveMonth(delta) {
  const [y,m] = calMonth().split('-').map(Number);
  const date = new Date(Date.UTC(y,m-1+delta,1));
  cc.calMonth = date.toISOString().slice(0,7);
  calLoad(false);
}
function calGoToday() { cc.calMonth=calToday().slice(0,7); calLoad(false); }
function calCloseDay() {
  const modal=ccEl('calDayModal');
  if(modal) modal.remove();
  cc.calReturn?.focus();
}
function calOpenDay(date) {
  if(cc.calendarLoading) return showToast('일정을 불러온 후 날짜를 선택해 주세요.');
  if(cc.calendar?.ok===false) return showToast('캘린더를 새로고침한 후 다시 확인해 주세요.');
  const day=(cc.calendar?.days || []).find(d=>d.date===date);
  const events=day?.events || [];
  cc.calReturn=document.activeElement;
  ccEl('calDayModal')?.remove();
  const modal=document.createElement('div');
  modal.id='calDayModal'; modal.className='conn-modal open';
  modal.setAttribute('role','dialog'); modal.setAttribute('aria-modal','true'); modal.setAttribute('aria-labelledby','calDayTitle');
  modal.innerHTML='<div class="conn-card cc-cal-modal"><div class="conn-card-head"><b id="calDayTitle">'+ccEscape(date)+' 일정 · '+events.length+'건</b><button class="conn-x" type="button" onclick="calCloseDay()" aria-label="닫기">×</button></div><div class="cc-cal-day-events">'+(events.length ? events.map(calEventHtml).join('') : calEmptyText(cc.calendarLoading ? '일정을 불러오고 있어요.' : '이 날짜에는 일정이 없어요.'))+'</div></div>';
  modal.addEventListener('click',e=>{if(e.target===modal) calCloseDay();});
  modal.addEventListener('keydown',e=>{if(e.key==='Escape') calCloseDay(); if(e.key==='Tab') {e.preventDefault(); modal.querySelector('button').focus();}});
  document.body.appendChild(modal); modal.querySelector('button').focus();
}
function ccRenderCalendar() {
  const body = ccEl('calendarBody');
  if (!body) return;
  const status = ccEl('calStatus');
  const feed = cc.calendar;
  let notice='';
  if (!feed || cc.calendarLoading) notice='<p class="cc-cal-loading" role="status">일정을 불러오고 있어요…</p>';
  if (feed && !feed.configured) {
    if (status) { status.textContent = '연결 전'; if (status.dataset) status.dataset.state = 'off'; }
    notice = '<div class="cc-cal-empty"><b>아직 캘린더가 연결되지 않았어요.</b><p>기본 캘린더와 고객관리 Google Calendar의 비공개 iCal(.ics) 주소를 연결해 월별 일정을 확인하세요.</p><button class="cc-primary" type="button" onclick="calOpenSettings()">캘린더 연결 설정</button></div>';
  }
  if (feed?.ok === false) {
    if (status) { status.textContent = '불러오기 실패'; if (status.dataset) status.dataset.state = 'warn'; }
    notice = '<div class="cc-cal-empty"><b>일정을 불러오지 못했어요.</b><p>' + ccEscape(feed.error || '잠시 후 다시 시도해 주세요.') + '</p><button class="cc-button" type="button" onclick="calLoad(true)">다시 시도</button></div>';
  }
  const month=calMonth(), today=calToday();
  const days = feed?.month===month ? feed.days || [] : [];
  const errs = (feed?.sources || []).filter(s => s && !s.ok);
  if (status && feed?.ok && feed.configured) { status.textContent = errs.length ? '일부 연결 오류' : '연결됨'; if (status.dataset) status.dataset.state = errs.length ? 'warn' : 'ok'; }
  const [y,m]=month.split('-').map(Number);
  const first=new Date(Date.UTC(y,m-1,1));
  const start=first.getTime()-first.getUTCDay()*86400000;
  const cells=Math.ceil((first.getUTCDay()+new Date(Date.UTC(y,m,0)).getUTCDate())/7)*7;
  const byDate=new Map(days.map(d=>[d.date,d.events || []]));
  let grid='';
  for(let i=0;i<cells;i++) {
    const date=new Date(start+i*86400000).toISOString().slice(0,10), events=byDate.get(date) || [];
    const isToday=date===today;
    grid+='<button type="button" class="cc-cal-cell'+(date.slice(0,7)!==month?' is-outside':'')+(isToday?' is-today':'')+'" data-cal-date="'+date+'" onclick="calOpenDay(this.dataset.calDate)" aria-label="'+date+' 일정 '+events.length+'건"'+(isToday?' aria-current="date"':'')+'><span class="cc-cal-date">'+Number(date.slice(8))+'</span>'+(events.length?'<span class="cc-cal-badge">'+events.length+'건</span>':'')+'<span class="cc-cal-titles">'+events.slice(0,2).map(e=>'<span data-source="'+ccEscape(e.source)+'">'+ccEscape(e.summary || '(제목 없음)')+'</span>').join('')+'</span></button>';
  }
  // The monthly feed starts before today; match dates instead of assuming days[0] is today.
  const todayDate = feed?.today || today;
  const todayDay = days.find(d => d.date === todayDate);
  const weekEnd = new Date(Date.parse(todayDate + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0,10);
  const todayHtml = todayDay?.events?.length ? todayDay.events.map(calEventHtml).join('') : calEmptyText('오늘은 일정이 없어요.');
  const weekDays = days.filter(d => d.date > todayDate && d.date < weekEnd && d.events?.length);
  const weekHtml = weekDays.length ? weekDays.map(d => '<div class="cc-cal-day"><div class="cc-cal-dayhead"><b>' + ccEscape(d.label) + '</b><span>' + ccEscape(d.shortDate || '') + '</span></div>' + d.events.map(calEventHtml).join('') + '</div>').join('') : calEmptyText('이번 주 예정된 일정이 없어요.');
  const summaryHtml = todayDay && feed?.ok && feed.configured && !cc.calendarLoading ? '<div class="cc-cal-grid"><div class="cc-cal-col cc-cal-today"><div class="cc-cal-dayhead"><b>오늘</b><span>' + ccEscape(feed.todayLabel || '') + '</span></div>' + todayHtml + '</div><div class="cc-cal-col"><div class="cc-cal-dayhead"><b>이번 주</b><span>오늘부터 7일</span></div><div class="cc-cal-weeklist">' + weekHtml + '</div></div></div>' : '';
  const updated = feed?.updatedAt ? new Date(feed.updatedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : '';
  body.innerHTML = '<div class="cc-cal-toolbar"><b id="calMonthLabel" aria-live="polite">'+y+'년 '+m+'월</b><div class="cc-cal-actions"><button class="cc-button" type="button" onclick="calMoveMonth(-1)" aria-label="이전달">‹</button><button class="cc-button" type="button" onclick="calGoToday()">오늘</button><button class="cc-button" type="button" onclick="calMoveMonth(1)" aria-label="다음달">›</button></div></div>'+notice+summaryHtml+'<div class="cc-cal-weekdays" aria-hidden="true">'+['일','월','화','수','목','금','토'].map(d=>'<span>'+d+'</span>').join('')+'</div><div class="cc-cal-month" aria-label="'+y+'년 '+m+'월 달력" aria-busy="'+!!cc.calendarLoading+'">'+grid+'</div>'
    + (errs.length ? '<p class="cc-cal-warn">일부 캘린더를 불러오지 못했어요: ' + errs.map(e => ccEscape(e.label + ' (' + e.error + ')')).join(', ') + '</p>' : '')
    + '<div class="cc-cal-foot"><span>마지막 확인 ' + ccEscape(updated) + '</span><button class="cc-text-button" type="button" onclick="calLoad(true)">새로고침</button></div>';
}
async function calLoad(force) {
  const seq=cc.calSeq=(cc.calSeq || 0)+1, month=calMonth();
  cc.calendarLoading = true;
  ccRenderCalendar();
  let r = null;
  try { r = await laraApi('/api/calendar?month='+encodeURIComponent(month) + (force ? '&refresh=1' : '')); } catch { r = null; }
  if(seq!==cc.calSeq) return;
  cc.calendarLoading = false;
  if (r && r.ok && r.data) { cc.calendar = r.data; cc.calendarAt = Date.now(); }
  else { cc.calendar = { ok: false, configured: true, error: '로컬 서버의 캘린더 응답을 받지 못했어요.' }; }
  ccRenderCalendar();
}
function ccSyncCalendarKey() {
  const cal = (cc.settings && cc.settings.calendar) || { primary: '', customer: '' };
  const key = (cal.primary || '') + '|' + (cal.customer || '');
  if (key === cc.calKey) return;
  cc.calKey = key;
  cc.calendar = null;
  calLoad(false);
}
function calOpenSettings() {
  if (!cc.settings) return showToast('설정을 불러온 후 다시 시도해 주세요.');
  const cal = cc.settings.calendar || { primary: '', customer: '' };
  const fields = '<p class="cc-cal-help">Google Calendar → 설정 → 내 캘린더 → 캘린더 통합 → <b>비공개 주소의 iCal 형식</b>을 복사해 붙여넣으세요.</p>'
    + ccField('기본 캘린더 (.ics 주소)', 'primary', cal.primary, 'type="url" maxlength="1000" placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"')
    + ccField('성빈 고객관리 (.ics 주소)', 'customer', cal.customer, 'type="url" maxlength="1000" placeholder="https://calendar.google.com/calendar/ical/.../basic.ics"');
  ccOpenModal('캘린더 연결 설정', fields, async form => {
    const primary = String(form.get('primary') || '').trim();
    const customer = String(form.get('customer') || '').trim();
    for (const [v, label] of [[primary, '기본 캘린더'], [customer, '성빈 고객관리']]) {
      if (v && !/^https:\/\/calendar\.google\.com\//.test(v)) throw new Error(label + ' 주소는 Google Calendar 비공개 iCal 주소(https://calendar.google.com/.../basic.ics)를 넣어 주세요.');
    }
    await ccSaveSettings({ calendar: { primary, customer } });
    cc.calKey = '';
    cc.calendar = null;
    ccRenderCalendar();
    await calLoad(true);
  });
}

/* ── 📣 스하리 현황 (오늘의 스레드 소통 루틴 체크 · 이 PC 브라우저에만 저장) ── */
const CC_SHARI_STEPS = [
  { id: 'morning', label: '오전 스하리', hint: '좋아요 10 · 맞팔 위주' },
  { id: 'lunch', label: '낮 12:30 스하리', hint: '좋아요 10' },
  { id: 'evening', label: '오후 17:30 스하리', hint: '좋아요 10' },
  { id: 'reply', label: '답글·문의 확인', hint: '새 답글·차량 문의·DM' },
  { id: 'set', label: '맞팔·리포스트 세트', hint: '일반 실사용자 위주' },
];
const CC_SHARI_KEY = 'raratalk.shari.v1';
function shariDateStr(d = new Date()) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function shariLoadAll() { try { if (typeof localStorage === 'undefined') return {}; const raw = JSON.parse(localStorage.getItem(CC_SHARI_KEY) || '{}'); return raw && typeof raw === 'object' ? raw : {}; } catch { return {}; } }
function shariSaveAll(all) { try { if (typeof localStorage === 'undefined') return false; localStorage.setItem(CC_SHARI_KEY, JSON.stringify(all)); return true; } catch { return false; } }
function shariBlank() { return { checks: {}, likes: '', follows: '', reposts: '', memo: '' }; }
function shariRenderHistory() {
  const hist = ccEl('shariHistory');
  if (!hist) return;
  const all = shariLoadAll();
  const dates = [];
  for (let i = 0; i < 7; i++) { const d = new Date(); d.setDate(d.getDate() - i); dates.push(shariDateStr(d)); }
  const rows = dates.filter(dt => all[dt]).map(dt => {
    const s = all[dt];
    const done = CC_SHARI_STEPS.filter(st => s.checks && s.checks[st.id]).length;
    return '<div class="cc-shari-day"><b>' + ccEscape(dt) + '</b><span>' + done + '/' + CC_SHARI_STEPS.length + ' 체크 · 좋아요 ' + ccEscape(s.likes || '0') + ' · 팔로우 ' + ccEscape(s.follows || '0') + ' · 리포스트 ' + ccEscape(s.reposts || '0') + '</span>' + (s.memo ? '<p>' + ccEscape(s.memo) + '</p>' : '') + '</div>';
  });
  hist.innerHTML = rows.length ? rows.join('') : '<div class="cc-empty">최근 7일 기록이 없어요. 오늘 스하리를 체크해 보세요.</div>';
}
function shariRender() {
  const box = ccEl('shariChecklist');
  if (!box) return;
  const all = shariLoadAll();
  const date = shariDateStr();
  const today = all[date] || shariBlank();
  const tag = ccEl('shariTodayTag');
  if (tag) tag.textContent = date + ' (' + ['일', '월', '화', '수', '목', '금', '토'][new Date().getDay()] + ')';
  box.innerHTML = CC_SHARI_STEPS.map(step => '<label class="cc-shari-step"><input type="checkbox" data-shari-check="' + step.id + '"' + (today.checks && today.checks[step.id] ? ' checked' : '') + '><span><b>' + ccEscape(step.label) + '</b><small>' + ccEscape(step.hint) + '</small></span></label>').join('');
  const setVal = (id, v) => { const el = ccEl(id); if (el) el.value = v == null ? '' : String(v); };
  setVal('shariLikes', today.likes); setVal('shariFollows', today.follows); setVal('shariReposts', today.reposts); setVal('shariMemo', today.memo);
  const saved = ccEl('shariSavedAt');
  if (saved) saved.textContent = today.savedAt ? '저장됨 · ' + today.savedAt : '';
  shariRenderHistory();
}
function shariSave() {
  const all = shariLoadAll();
  const date = shariDateStr();
  const prev = all[date] || shariBlank();
  const checks = { ...(prev.checks || {}) };
  document.querySelectorAll('[data-shari-check]').forEach(cb => { checks[cb.dataset.shariCheck] = !!cb.checked; });
  const val = id => { const el = ccEl(id); return el ? String(el.value || '').trim() : ''; };
  all[date] = { checks, likes: val('shariLikes'), follows: val('shariFollows'), reposts: val('shariReposts'), memo: val('shariMemo'), savedAt: new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) };
  shariSaveAll(all);
  const saved = ccEl('shariSavedAt');
  if (saved) saved.textContent = '저장됨 · ' + all[date].savedAt;
  shariRenderHistory();
  showToast('오늘 스하리 기록을 저장했어요.');
}
function shariToggleStep(id, checked) {
  const all = shariLoadAll();
  const date = shariDateStr();
  const cur = all[date] || shariBlank();
  cur.checks = cur.checks || {};
  cur.checks[id] = !!checked;
  all[date] = cur;
  shariSaveAll(all);
  shariRenderHistory();
}
function shariClearToday() {
  if (!window.confirm('오늘 스하리 기록을 지울까요?')) return;
  const all = shariLoadAll();
  delete all[shariDateStr()];
  shariSaveAll(all);
  shariRender();
}

function ccRefresh() { dashLoad(false); archLoad(false); ccLoadCare(); ccLoadSettings(); calLoad(true); cxRefresh(false); }
function ccNavHtml() {
  const btns = CC_CATS.map(cat => {
    if (cat.view) return '<button type="button" class="cc-nav-home" data-cc-view="' + cat.view + '" onclick="setView(\'' + cat.view + '\')" data-icon="' + cat.icon + '">' + cat.label + '</button>';
    const items = (cat.items || []).map(it => it.view
      ? '<button type="button" class="cc-cat-item" data-cc-view="' + it.view + '" onclick="setView(\'' + it.view + '\')" data-icon="' + it.icon + '">' + it.label + '</button>'
      : '<button type="button" class="cc-cat-item" data-cc-tool="' + it.tool + '" data-icon="' + it.icon + '">' + it.label + '</button>').join('');
    return '<div class="cc-cat" data-cc-cat="' + cat.id + '"><button type="button" class="cc-cat-head" data-cc-cat-toggle="' + cat.id + '" onclick="ccToggleCat(\'' + cat.id + '\')" aria-expanded="true" data-icon="' + cat.icon + '">' + cat.label + '<i class="cc-cat-caret" aria-hidden="true"></i></button><div class="cc-cat-items" id="ccCat-' + cat.id + '">' + items + '</div></div>';
  }).join('');
  return '<div class="cc-nav-label">나의 업무 공간</div><nav class="cc-nav cc-cat-nav" aria-label="주 메뉴">' + btns + '</nav><div class="cc-sidebar-note"><b>라라와 함께하는 하루</b>고객에게 더 가까이,<br>일하는 하루는 더 가볍게.<div class="cc-side-tools"><button type="button" class="cc-text-button" onclick="setView(\'tools\')">도구 연결 설정 →</button></div></div>';
}
function ccInstall() {
  document.body.classList.add('command-center');
  const fragment=document.createElement('div'); fragment.innerHTML=CC_TEMPLATE;
  ccEl('main').prepend(fragment.querySelector('.cc-topbar'));
  const pane=ccEl('paneDoc');
  fragment.querySelectorAll('.cc-page').forEach(el=>pane.prepend(el));
  document.body.append(fragment.querySelector('#ccModal'));
  ccEl('ccDutyMount').append(ccEl('dashBar'));
  ccEl('ccArchiveMount').append(ccEl('archBar'));
  ccEl('sbScroll').innerHTML=ccNavHtml();
  document.querySelector('.sb-brand').innerHTML='<b>라라톡</b><span>판매마스터의 업무 공간</span>';
  ccEl('sbAva').innerHTML=ccIcon('home');
  document.querySelector('.sb-owner').innerHTML='<span class="cc-profile-avatar">'+ccIcon('users')+'</span><button class="cc-profile-button" type="button" onclick="ccOpenSettings()" aria-label="프로필 수정"><b id="ccProfileName">김성빈 판매마스터</b><small id="ccProfileBranch">광주 어등대리점</small></button>';
  ccEl('chatName').textContent='라라 비서';
  const oldHead=window.laraUpdateHead; window.laraUpdateHead=function(){oldHead();ccEl('chatName').textContent='라라 비서';ccEl('chatAva').innerHTML=ccIcon('chat');ccEl('sbAva').innerHTML=ccIcon('home');};
  window.chatRevealComposer=function(text){ccToggleChat(true);const ta=ccEl('chatInput');if(typeof text==='string' && text) chatWritePrompt(text,ta);ta.focus();laraScroll(true);return ta;};
  const close=document.createElement('button'); close.type='button'; close.className='icon-btn cc-close-dock'; close.setAttribute('aria-label','비서 채팅 접기'); close.onclick=()=>ccToggleChat(false); close.innerHTML=ccIcon('close'); document.querySelector('.chat-head-actions').append(close);
  ccEl('chatComposer').insertAdjacentHTML('beforeend','<div class="cc-chat-quick" aria-label="빠른 액션"><button type="button" onclick="setView(\'care\')" data-icon="users">고객·안부</button><button type="button" onclick="setView(\'single\')" data-icon="file">견적 안내</button><button type="button" onclick="setView(\'archive\')" data-icon="archive">작업 보관함</button><button type="button" onclick="setView(\'tools\')" data-icon="tools">내 도구</button></div>');
  ccEl('codexView').insertAdjacentHTML('afterbegin','<div class="cc-provider-bar cc-dual-bar"><div class="cx-provider-tabs" role="tablist" aria-label="PC 작업 도우미"><button type="button" class="cx-provider-tab active" id="cxTabCodex" role="tab" aria-selected="true" onclick="cxShowProvider(\'codex\')">코덱스 <span class="cx-tab-state" id="cxTabCodexState">확인 중</span></button><button type="button" class="cx-provider-tab" id="cxTabGemini" role="tab" aria-selected="false" onclick="cxShowProvider(\'gemini\')">제미나이 <span class="cx-tab-state" id="cxTabGeminiState">확인 중</span></button></div><label class="cc-field cc-default-provider">기본 도우미<select id="ccPcProvider" onchange="ccSelectProvider(this.value)"><option value="codex">코덱스 (Codex)</option><option value="gemini">제미나이 (Gemini)</option></select></label><p class="cc-muted" id="ccPcProviderNote"></p></div>');
  const oldApply=window.layoutApply; window.layoutApply=function(){oldApply(); ccApplyLayout();};
  const oldSetView=window.setView; window.setView=function(v) { oldSetView(v); if(v==='chat') ccToggleChat(true); if(window.innerWidth<1000) { laraLayout.sideOpen=false; document.body.classList.remove('side-open'); ccEl('sideScrim').classList.remove('on'); } if(v==='home') { if(Date.now()-cc.careAt>60000) ccLoadCare(); if(Date.now()-cc.calendarAt>60000) calLoad(false); cxRefresh(false); } if(v==='shari') shariRender(); ccApplyLayout(); };
  const oldDashBody=window.dashRenderBody; window.dashRenderBody=function(){ oldDashBody(); const memo=ccEl('dashBody').querySelector('.dash-sec:nth-child(4)'); if(memo) ccEl('ccMemoMount').replaceChildren(memo); ccRender(); };
  const oldDashHead=window.dashRenderHead; window.dashRenderHead=function(){oldDashHead();ccRender();};
  ccEl('ccMemoMount').addEventListener('click',e=>{const btn=e.target.closest('[data-act]'); if(btn) dashAct(btn.dataset.act,btn.dataset.id);});
  ccEl('ccMemoMount').addEventListener('input',e=>{if(e.target.id==='dashNote') dashNoteChanged(e.target.value);});
  const oldArchRender=window.archRender; window.archRender=function(){oldArchRender(); ccRender();};
  const oldPcRender=window.cxRenderWorkStatus; window.cxRenderWorkStatus=function(){oldPcRender.apply(this,arguments); ccRenderPc(); if(cc.settings) ccRenderSettings();};
  const oldPcStatus=window.cxRenderStatus; window.cxRenderStatus=function(){oldPcStatus.apply(this,arguments);ccRenderPc();if(cc.settings) ccRenderSettings();};
  document.addEventListener('click',e=>{ const node=e.target.closest('[data-cc-archive],[data-cc-tool],[data-cc-edit-tool],[data-cc-edit-lead],[data-cc-delete-lead]'); if(!node) return; if(node.dataset.ccArchive) archOpen(node.dataset.ccArchive); if(node.dataset.ccTool) ccOpenTool(node.dataset.ccTool); if(node.dataset.ccEditTool) ccEditTool(node.dataset.ccEditTool); if(node.dataset.ccEditLead) ccEditLead(node.dataset.ccEditLead); if(node.dataset.ccDeleteLead) ccDeleteLead(node.dataset.ccDeleteLead); });
  ccEl('archViewBody').addEventListener('click',e=>{const image=e.target.closest('img.md-img');if(image){lbImage(image.currentSrc || image.src,image.alt);return;}const link=e.target.closest('a[href^="/api/local/attachment?"]');if(link){e.preventDefault();const url=new URL(link.href);lbFile(link.textContent,url.searchParams.get('path') || '',link.getAttribute('href'));}});
  ccEl('ccModal').addEventListener('click',e=>{if(e.target===ccEl('ccModal')) ccCloseModal();});
  ccEl('ccModal').addEventListener('keydown',e=>{ if(e.key!=='Tab') return; const fields=[...ccEl('ccModal').querySelectorAll('button,input,textarea,select')].filter(el=>!el.disabled); const first=fields[0],last=fields.at(-1); if(e.shiftKey && document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey && document.activeElement===last){e.preventDefault();first.focus();} });
  document.addEventListener('keydown',e=>{if(e.key==='Escape' && ccEl('ccModal').classList.contains('open')) ccCloseModal();});
  lara.es?.addEventListener('command-settings',e=>{try{const before=ccProvider();cc.settings=JSON.parse(e.data);ccRenderSettings();ccSyncCalendarKey();if(before!==ccProvider() && typeof cxProviderChanged==='function') cxProviderChanged(ccProvider());}catch{}});
  ccEl('shariView')?.addEventListener('change',e=>{ const cb=e.target.closest ? e.target.closest('[data-shari-check]') : null; if(cb) shariToggleStep(cb.dataset.shariCheck, cb.checked); });
  ccEl('ccCareAlert')?.addEventListener('click',()=>{ if(typeof window.careOpenPopup==='function') window.careOpenPopup('top'); });
  ccHydrateIcons();
  currentView=CC_LABELS[currentView]?currentView:'home';
  ccApplyLayout(); dashRender(); ccRender();
  ccLoadSettings();
  ccLoadCare(); cxEvents(); cxRefresh(false);
  if(currentView==='care') careEnter();
  if(currentView==='codex') cxEnter();
  if(currentView==='shari') shariRender();
  ccRenderCalendar();
  cc.day=dashToday();
  setInterval(()=>{ if(document.hidden) return; if(cc.day!==dashToday()){cc.day=dashToday();ccRefresh();} else if(currentView==='home' && Date.now()-cc.careAt>60000) ccLoadCare(); },30000);
  // 장식용 이모지만 플랫 SVG로 교체한다. 고객 대화·문서·입력 내용은 보존한다.
  const emoji=/[\p{Extended_Pictographic}][\uFE0F\u200D\p{Extended_Pictographic}]*/gu;
  function cleanIcons(root) {
    const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT); const nodes=[]; let node;
    while((node=walker.nextNode())) { const el=node.parentElement; if(!el || el.closest('script,style,svg,textarea,pre,.arch-view-body,.md-body,.care-msg,.pcard-body,.msg-box,.preview-header,.preview-sub') || (!el.closest('button,label,h1,h2,h3,h4,.sec-title,.cx-empty,.cx-guide,.conn-card-head,.arch-title,.chat-head-main,.cx-work-status') && !el.classList.contains('lb-ico'))) continue; emoji.lastIndex=0; if(emoji.test(node.textContent)) nodes.push(node); }
    for(const n of nodes) { const text=n.textContent; const frag=document.createDocumentFragment(); let at=0; emoji.lastIndex=0; for(const match of text.matchAll(emoji)){frag.append(document.createTextNode(text.slice(at,match.index)));const span=document.createElement('span');span.innerHTML=ccIcon('file');frag.append(span.firstChild);at=match.index+match[0].length;}frag.append(document.createTextNode(text.slice(at)));n.replaceWith(frag); }
  }
  cleanIcons(document.body);
  let queued=false; const observer=new MutationObserver(()=>{if(queued)return;queued=true;queueMicrotask(()=>{queued=false;observer.disconnect();cleanIcons(document.body);observer.observe(document.body,{subtree:true,childList:true,characterData:true});});}); observer.observe(document.body,{subtree:true,childList:true,characterData:true});
}
ccInstall();
