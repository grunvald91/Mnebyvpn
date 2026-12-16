import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import {spawn,type ChildProcess} from 'node:child_process';
import {createServer} from 'node:net';
import {createServer as createProvider,type Server as ProviderServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {randomInt,randomUUID} from 'node:crypto';
import {Pool} from 'pg';
import {beginTelegramHandoff,confirmTelegramAccountLink} from '../../packages/auth/src/account-handoff.ts';
import {otpHash} from '../../packages/web/src/email-otp.ts';

const pg={
  host:process.env.PGHOST??'localhost',
  port:Number(process.env.PGPORT??5432),
  user:process.env.PGUSER??'test',
  password:process.env.PGPASSWORD??'test',
  database:process.env.PGDATABASE??'mnebyvpn_test',
};
const dbUrl='postgresql://'+encodeURIComponent(pg.user)+':'+
  encodeURIComponent(pg.password)+'@'+pg.host+':'+pg.port+'/'+pg.database;
const pool=new Pool({...pg,max:2});
const secret='website-email-integration-session-secret-over-32-characters';
const email='handoff-'+randomUUID().slice(0,8)+'@example.org';
const otp=String(randomInt(0,1_000_000)).padStart(6,'0');
let port=0;
let server:ChildProcess|null=null;
let stderr='';
let base='';
let provider:ProviderServer|null=null;
let providerOrigin='';
let providerCreates=0;
let paymentRecord:Record<string,unknown>={};
const mockPaymentId='offline_handoff_123456789';
const paid=()=>{paymentRecord={...paymentRecord,status:'succeeded',paid:true};};

before(async()=>{
  assert.equal(pg.database,'mnebyvpn_test','Only disposable PostgreSQL can run this test');
  const socket=createServer();
  await new Promise<void>((ok,fail)=>socket.once('error',fail).listen(0,'127.0.0.1',ok));
  const address=socket.address();
  if(!address||typeof address==='string')throw Error('Ephemeral port unavailable');
  port=address.port;
  await new Promise<void>((ok,fail)=>socket.close(error=>error?fail(error):ok()));
  provider=createProvider(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/v3/payments'&&req.method==='POST'){
      providerCreates++;
      let input='';
      for await(const part of req)input+=String(part);
      const data=JSON.parse(input);
      paymentRecord={...data,id:mockPaymentId,status:'pending',paid:false,
        confirmation:{confirmation_url:'https://127.0.0.1/mock-payment'}};
    }else if(req.url!=='/v3/payments/'+mockPaymentId||req.method!=='GET'){
      res.statusCode=404;res.end('{}');return;
    }
    res.end(JSON.stringify(paymentRecord));
  });
  await new Promise<void>((ok,fail)=>provider!.once('error',fail).listen(0,'127.0.0.1',ok));
  const providerAddress=provider.address();
  if(!providerAddress||typeof providerAddress==='string')throw Error('Missing local provider');
  providerOrigin='http://127.0.0.1:'+providerAddress.port;

  base='http://127.0.0.1:'+port;
  await pool.query(
    "INSERT INTO web_email_codes(email,code_hash,expires_at,sent_at,attempts) VALUES($1,$2,clock_timestamp()+interval '10 minutes',clock_timestamp(),0)",
    [email,otpHash(email,otp,secret)],
  );
  server=spawn(process.execPath,['--experimental-strip-types','apps/web/src/server.ts'],{
    cwd:fileURLToPath(new URL('../../',import.meta.url)),
    stdio:['ignore','ignore','pipe'],
    env:{
      ...process.env,
      DATABASE_URL:dbUrl,
      WEB_AUTH_DATABASE_URL:'',
      VPN_SUBSCRIPTION_DATABASE_URL:'',
      MNEBYVPN_ENV:'offline-test',
      WEB_BASE_URL:base,
      WEB_PORT:String(port),
      WEB_SESSION_SECRET:secret,
      WEB_EMAIL_LOGIN_ENABLED:'yes',
      MNEBYVPN_ACCOUNT_LINKING_ENABLED:'yes',
      MNEBYVPN_MAIL_GATEWAY_SECRET:'mock-only-gateway-secret-for-offline-tests-0123456789',
      WEB_TELEGRAM_OIDC_ENABLED:'no',
      WEB_CHECKOUT_ENABLED:'1',
      WEB_YOOKASSA_ENABLED:'yes',
      WEB_PAYMENT_PROVIDER_TESTED:'yes',
      WEB_LEGAL_PAGES_PUBLISHED:'yes',
      YOOKASSA_SHOP_ID:'123456',
      YOOKASSA_SECRET_KEY:'disposable-local-test-provider-only',
      YOOKASSA_API_ORIGIN:providerOrigin,
      YOOKASSA_RETURN_URL:'https://example.invalid/payment/return',
      WEB_PRODAMUS_WEBHOOK_ENABLED:'no',
      WEB_TRIAL_ENABLED:'no',
      WEB_NETWORK_PROVISIONING_VERIFIED:'yes',
    },
  });
  server.stderr?.on('data',(buf:Buffer)=>{stderr+=String(buf).slice(0,500)});
  for(let attempt=0;attempt<60;attempt++){
    try{
      const response=await fetch(base+'/healthz',{signal:AbortSignal.timeout(250)});
      if(response.status===200)return;
    }catch{}
    if(server.exitCode!==null)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw Error('Test website never started: '+stderr.slice(0,500));
});
after(async()=>{
  server?.kill('SIGTERM');
  if(provider)await new Promise<void>(ok=>provider!.close(()=>ok()));
  await pool.end();
});

function cookieFrom(r:Response,name:string){
  const found=r.headers.getSetCookie().find(x=>x.startsWith(name+'='))?.split(';')[0];
  assert.ok(found,'Missing '+name);
  return found;
}
test('real website session joins two paid accounts only after both proofs and explicit confirmation',async()=>{
  const websiteAccount=randomUUID(),telegramAccount=randomUUID(),foreignAccount=randomUUID();
  const telegramUserId='933650271668';
  const legacy=[randomUUID(),randomUUID()], foreign=randomUUID();
  await pool.query('INSERT INTO accounts(id,email_address) VALUES($1,$2)',[websiteAccount,email]);
  await pool.query('INSERT INTO accounts(id,telegram_user_id) VALUES($1,$2::bigint)',[telegramAccount,telegramUserId]);
  await pool.query('INSERT INTO accounts(id) VALUES($1)',[foreignAccount]);
  for(const [owner,id] of [[websiteAccount,legacy[0]],[telegramAccount,legacy[1]],[foreignAccount,foreign]]){
    const order=randomUUID();
    await pool.query("INSERT INTO orders(id,account_id,product,amount_minor,currency,state) "+
      "VALUES($1,$2,'vpn',30000,'RUB','PAID')",[order,owner]);
    await pool.query("INSERT INTO entitlements(id,account_id,source_order_id,product,state,starts_at,expires_at) "+
      "VALUES($1,$2,$3,'vpn','ACTIVE',now()-interval '1 minute',now()+interval '1 day')",[id,owner,order]);
  }
  const token=await beginTelegramHandoff(pool,{telegramUserId,purpose:'link'});
  function post(path:string,body:unknown,cookies='',csrf=''){
    return fetch(base+path,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',
      ...(cookies?{cookie:cookies}:{}),...(csrf?{'X-CSRF-Token':csrf}:{})},body:JSON.stringify(body)});
  }
  const open=await post('/api/account/handoff/open',{token});
  assert.equal(open.status,200);
  assert.equal((await post('/api/account/handoff/open',{token})).status,409);
  const browser=cookieFrom(open,'mnebyvpn_handoff');
  const login=await post('/api/auth/email/verify',{email,code:otp},browser);
  assert.equal(login.status,200);
  const cookies=browser+'; '+cookieFrom(login,'mnebyvpn_session');
  const getMe=async()=>await (await fetch(base+'/api/me',{headers:{cookie:cookies}})).json();
  const me=await getMe() as {access:{id:string}[];csrf:string};
  assert.deepEqual(me.access.map(x=>x.id),[legacy[0]]);
  let status=await (await post('/api/account/handoff/status',{},cookies,me.csrf)).json();
  assert.equal(status.status,'confirm_in_telegram');
  assert.equal((await post('/api/account/handoff/finalize',{},cookies,me.csrf)).status,409);
  const proof=new URL(status.telegramUrl).searchParams.get('start')?.slice(5);
  assert.ok(proof);
  assert.equal(await confirmTelegramAccountLink(pool,{telegramUserId:'933650271669',code:proof}),false);
  assert.equal(await confirmTelegramAccountLink(pool,{telegramUserId,code:proof}),true);
  status=await (await post('/api/account/handoff/status',{},cookies,me.csrf)).json();
  assert.equal(status.status,'ready_to_finish');
  assert.equal((await post('/api/account/handoff/finalize',{},cookies,'invalid')).status,403);
  const finalized=await post('/api/account/handoff/finalize',{},cookies,me.csrf);
  assert.equal(finalized.status,200);
  assert.equal((await finalized.json()).status,'linked');
  assert.equal((await post('/api/account/handoff/finalize',{},cookies,me.csrf)).status,200);
  const result=await getMe() as {access:{id:string}[];identity:{telegramLinked:boolean}};
  assert.deepEqual(new Set(result.access.map(x=>x.id)),new Set(legacy));
  assert.equal(result.identity.telegramLinked,true);
  const ledger=await pool.query('SELECT id,account_id FROM entitlements WHERE id=ANY($1::uuid[])',[legacy]);
  assert.equal(ledger.rows.find(x=>x.id===legacy[0])?.account_id,websiteAccount);
  assert.equal(ledger.rows.find(x=>x.id===legacy[1])?.account_id,telegramAccount);
});

test('website initiates Telegram link even with Telegram OIDC disabled',async()=>{
  const websiteAccount=randomUUID(),telegramAccount=randomUUID();
  const telegramUserId='933650271667';
  const secondEmail='site-handoff-'+randomUUID().slice(0,8)+'@example.org';
  await pool.query('INSERT INTO accounts(id,email_address) VALUES($1,$2)',[websiteAccount,secondEmail]);
  await pool.query('INSERT INTO accounts(id,telegram_user_id) VALUES($1,$2::bigint)',[telegramAccount,telegramUserId]);
  await pool.query("INSERT INTO web_email_codes(email,code_hash,expires_at,sent_at,attempts) "+
    "VALUES($1,$2,clock_timestamp()+interval '10 minutes',clock_timestamp(),0)",[secondEmail,otpHash(secondEmail,otp,secret)]);
  const login=await fetch(base+'/api/auth/email/verify',{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({email:secondEmail,code:otp}),
  });
  const session=cookieFrom(login,'mnebyvpn_session');
  const me=await (await fetch(base+'/api/me',{headers:{cookie:session}})).json();
  const post=async(path:string,cookie:string)=>fetch(base+'/api/account/handoff/'+path,{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json',cookie,'X-CSRF-Token':me.csrf},body:'{}',
  });
  const opened=await post('from-website',session);
  assert.equal(opened.status,200);
  const cookies=session+'; '+cookieFrom(opened,'mnebyvpn_handoff');
  const opening=await opened.json();
  assert.equal(opening.status,'confirm_in_telegram');
  assert.equal((await post('finalize',cookies)).status,409);
  const proof=new URL(opening.telegramUrl).searchParams.get('start')?.slice(5);
  assert.ok(proof);
  assert.equal(await confirmTelegramAccountLink(pool,{telegramUserId,code:proof}),true);
  assert.equal(await confirmTelegramAccountLink(pool,{telegramUserId:'933650271666',code:proof}),false);
  const preview=await (await post('status',cookies)).json();
  assert.equal(preview.status,'ready_to_finish');
  assert.equal(preview.telegramHint,telegramUserId.slice(-4));
  const finished=await post('finalize',cookies);
  assert.equal(finished.status,200);
  assert.equal((await finished.json()).status,'linked');
  const final=await (await fetch(base+'/api/me',{headers:{cookie:session}})).json();
  assert.equal(final.identity.telegramLinked,true);
});

test('Telegram card handoff uses one original plan, one provider order and one paid grant',async()=>{
  const websiteAccount=randomUUID(),telegramAccount=randomUUID(),telegramUserId='933650271665';
  const address='card-handoff-'+randomUUID().slice(0,8)+'@example.org';
  await pool.query('INSERT INTO accounts(id,email_address) VALUES($1,$2)',[websiteAccount,address]);
  await pool.query('INSERT INTO accounts(id,telegram_user_id) VALUES($1,$2::bigint)',[telegramAccount,telegramUserId]);
  assert.equal((await pool.query('SELECT public.mnebyvpn_merge_accounts($1,$2) AS id',
    [websiteAccount,telegramAccount])).rows[0].id,websiteAccount);
  await pool.query("INSERT INTO web_email_codes(email,code_hash,expires_at,sent_at,attempts) "+
    "VALUES($1,$2,clock_timestamp()+interval '10 minutes',clock_timestamp(),0)",[address,otpHash(address,otp,secret)]);
  const simple=(path:string,body:unknown,headers:Record<string,string>={})=>fetch(base+path,{
    method:'POST',headers:{Origin:base,'Content-Type':'application/json',...headers},body:JSON.stringify(body),
  });
  const login=await simple('/api/auth/email/verify',{email:address,code:otp});
  const session=cookieFrom(login,'mnebyvpn_session');
  const me=await (await fetch(base+'/api/me',{headers:{cookie:session}})).json();
  const planId='vpn_30d_1device';
  const token=await beginTelegramHandoff(pool,{telegramUserId,purpose:'checkout',planId});
  const open=await simple('/api/account/handoff/open',{token});
  const cookie=session+'; '+cookieFrom(open,'mnebyvpn_handoff');
  const auth={cookie,'X-CSRF-Token':me.csrf};
  const verified=await simple('/api/account/handoff/status',{},auth);
  assert.deepEqual(await verified.json(),{status:'linked',purpose:'checkout',planId});
  assert.equal((await simple('/api/checkout',{planId:'vpn_15d_1device',requestId:randomUUID()},auth)).status,409);
  assert.equal(providerCreates,0);
  const first=await simple('/api/checkout',{planId,requestId:randomUUID()},auth);
  const firstJson=await first.json();
  assert.equal(first.status,200,JSON.stringify(firstJson));
  const second=await simple('/api/checkout',{planId,requestId:randomUUID()},auth);
  assert.equal(second.status,200);
  assert.deepEqual(await second.json(),firstJson);
  assert.equal(providerCreates,1);
  paid();
  for(let i=0;i<2;i++){
    const check=await simple('/api/orders/verify',{orderId:firstJson.orderId},auth);
    assert.deepEqual(await check.json(),{state:'PAID'});
  }
  const access=await pool.query('SELECT o.account_id,count(e.id)::int AS grants FROM orders o '+
    'LEFT JOIN entitlements e ON e.source_order_id=o.id WHERE o.id=$1 GROUP BY o.account_id',[firstJson.orderId]);
  assert.deepEqual(access.rows,[{account_id:websiteAccount,grants:1}]);
});
