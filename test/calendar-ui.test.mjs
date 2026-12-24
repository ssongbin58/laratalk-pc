import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('빠르게 월을 이동해도 늦게 도착한 이전 달 응답이 현재 달을 덮지 않는다', async () => {
  const pending=[];
  const source=fs.readFileSync(new URL('../tools/partial-command.js',import.meta.url),'utf8').replace(/ccInstall\(\);\s*$/,'');
  const ctx=vm.createContext({window:{innerWidth:1440},document:{getElementById:()=>null},laraApi:url=>new Promise(resolve=>pending.push({url,resolve}))});
  vm.runInContext(source,ctx);
  vm.runInContext("cc.calMonth='2026-12'",ctx);
  const older=ctx.calLoad(false);
  vm.runInContext("cc.calMonth='2027-01'",ctx);
  const latest=ctx.calLoad(true);
  assert.equal(pending[0].url,'/api/calendar?month=2026-12');
  assert.equal(pending[1].url,'/api/calendar?month=2027-01&refresh=1');
  pending[1].resolve({ok:true,data:{ok:true,month:'2027-01'}});
  await latest;
  pending[0].resolve({ok:true,data:{ok:true,month:'2026-12'}});
  await older;
  assert.equal(vm.runInContext('cc.calendar.month',ctx),'2027-01');
  assert.equal(vm.runInContext('cc.calendarLoading',ctx),false);
});

test('안부 선택 변경·번호 누락·문구 수정·다음 날 진행 초기화가 같은 상태를 사용한다', () => {
  const source=fs.readFileSync(new URL('../tools/partial-care.js',import.meta.url),'utf8');
  const copied=[], callbacks=[];
  const ctx=vm.createContext({window:{},document:{getElementById:()=>null,addEventListener(){}},setTimeout:fn=>callbacks.push(fn),localStorage:{setItem(){}},sessionStorage:{setItem(){}}});
  vm.runInContext(source,ctx);
  ctx.careCopyText=text=>copied.push(text);
  vm.runInContext(`care.data={ok:true,today:'2026-12-22',plans:[{day:'2026-12-22',recipients:[
    {id:1,phone:'',ready:true}, {id:2,phone:'01011112222',ready:false}, {id:3,phone:'01033334444',ready:true}
  ]}]}; careSyncPopupDay(); care.edits['2']='직접 고친 문구'; carePopupSelectAll(true);`,ctx);
  const link={};
  const e={target:{closest:()=>link},preventDefault(){this.prevented=true;}};
  ctx.carePopupSmsClick(e);
  assert.equal(link.href,'sms:01011112222?body='+encodeURIComponent('직접 고친 문구'));
  assert.deepEqual(copied,['직접 고친 문구']);
  assert.equal(vm.runInContext('care.clicked[1]',ctx),undefined,'번호가 없는 고객은 완료 처리하지 않는다');
  vm.runInContext('carePopupSelectAll(false)',ctx);
  ctx.carePopupSmsClick(e);
  assert.equal(e.prevented,true,'선택이 없으면 문자 앱을 열지 않는다');
  vm.runInContext('carePopupSelectAll(true)',ctx);
  ctx.carePopupSmsClick(e);
  assert.ok(link.href.startsWith('sms:01033334444'));
  vm.runInContext("care.data.today='2026-12-23'; careSyncPopupDay();",ctx);
  assert.equal(vm.runInContext('Object.keys(care.clicked).length',ctx),0);
  assert.equal(vm.runInContext('Object.keys(care.checked).length',ctx),0);
});
