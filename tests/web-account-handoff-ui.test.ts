import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const app=readFileSync(new URL('../apps/web/public/app.js',import.meta.url),'utf8');
const fragment=app.slice(app.indexOf("const handoffMarker="),app.indexOf('void initializeAccountHandoff().then('));
const token='a'.repeat(43);
const code='b'.repeat(22);
function browser(input:string){
  const elements=new Map<string,any>(),requests:any[]=[];
  const data=new Map<string,string>();
  const byId=(id:string)=>{
    if(!elements.has(id)){
      const classes=new Set(['hidden']);
      elements.set(id,{textContent:'',href:'',classList:{
        add:(className:string)=>classes.add(className),remove:(className:string)=>classes.delete(className),
        toggle:(className:string,yes:boolean)=>yes?classes.add(className):classes.delete(className),
        contains:(className:string)=>classes.has(className),
      },removeAttribute(name:string){if(name==='href')this.href='';},addEventListener(){}});
    }
    return elements.get(id);
  };
  const state:any={loggedIn:false,csrf:'',accountLinkingEnabled:true,plans:[{id:'days30',product:'vpn',durationDays:30,rubMinor:19900}]};
  const location={href:input};
  const result:any={};
  const w={URL,location,state,result,byId,text:(k:string,v:string)=>byId(k).textContent=v,
    productNames:{vpn:'VPN'},formatMoney:(n:number)=>String(n/100),
    sessionStorage:{getItem:(k:string)=>data.get(k),setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)},
    history:{state:null,replaceState(_:any,__:any,path:string){location.href='https://mnebyvpn.site'+path;}},
    api:async(path:string,options:any)=>{requests.push({path,body:options.body,headers:options.headers,url:location.href});return result[path];},
    refresh:async()=>{},
  };
  const ctx=vm.createContext(w);vm.runInContext(fragment,ctx);
  return {state,location,result,data,byId,requests,run:(s:string)=>vm.runInContext(s,ctx)};
}
test('handoff removes a fragment before invoking same-origin open and never stores its token',async()=>{
  const b=browser('https://mnebyvpn.site/#handoff='+token);
  b.result['/api/account/handoff/open']={purpose:'checkout',planId:'days30'};
  await b.run('initializeAccountHandoff()');
  assert.equal(b.location.href,'https://mnebyvpn.site/#account');
  assert.equal(b.requests[0].url,b.location.href);
  assert.deepEqual(JSON.parse(b.requests[0].body),{token});
  assert.equal([...b.data.values()].includes(token),false);
  assert.equal(b.byId('account-handoff-pay').classList.contains('hidden'),true);
});
test('confirmed Telegram deep link is pinned to official bot and exact callback',()=>{
  const b=browser('https://mnebyvpn.site/#account');
  assert.equal(b.run(`verifiedTelegramConfirmation('https://evil.example/MNEBYVPN_bot?start=link_${code}')`),'');
  assert.equal(b.run(`verifiedTelegramConfirmation('https://t.me/MNEBYVPN_bot?start=link_${code}&other=1')`),'');
  assert.equal(b.run(`verifiedTelegramConfirmation('https://t.me/MNEBYVPN_bot?start=link_${code}')`),
    `https://t.me/MNEBYVPN_bot?start=link_${code}`);
});
test('merge requires a distinct explicit confirmation and payment appears only after linked',async()=>{
  const b=browser('https://mnebyvpn.site/?link=confirm#account');
  await b.run('initializeAccountHandoff()');
  b.state.loggedIn=true;b.state.csrf='csrf';
  b.result['/api/account/handoff/status']={status:'ready_to_finish',purpose:'checkout',planId:'days30'};
  await b.run('refreshAccountHandoff()');
  assert.equal(b.requests.length,1);
  assert.equal(b.byId('account-handoff-finish').classList.contains('hidden'),false);
  assert.equal(b.byId('account-handoff-pay').classList.contains('hidden'),true);
  b.result['/api/account/handoff/finalize']={status:'linked',purpose:'checkout',planId:'days30'};
  await b.run('finalizeAccountHandoff()');
  assert.equal(b.requests[1].headers['X-CSRF-Token'],'csrf');
  assert.equal(b.byId('account-handoff-finish').classList.contains('hidden'),true);
  assert.equal(b.byId('account-handoff-pay').textContent,'Оплатить · 199');
});
