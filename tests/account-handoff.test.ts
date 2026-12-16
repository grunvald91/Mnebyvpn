import test from 'node:test';
import assert from 'node:assert/strict';
import {authorizeHandoffCheckout,beginTelegramHandoff,confirmTelegramAccountLink,
  openAccountHandoff} from '../packages/auth/src/account-handoff.ts';
const browser='a'.repeat(43);
const session='2'.repeat(64);
const emailAccount='11111111-2222-4333-8444-555555555555';
const intentId='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
test('Telegram checkout returns a fresh opaque token and stores only its digest',async()=>{
  let queried:unknown[]=[];
  const db={query:async (_sql:string,params:unknown[])=>{queried=params;return {rows:[{ok:true}]};}};
  const token=await beginTelegramHandoff(db as never,{telegramUserId:'1234',purpose:'checkout',planId:'vpn_30'});
  assert.match(token,/^[A-Za-z0-9_-]{43}$/);
  assert.match(String(queried[1]),/^[a-f0-9]{64}$/);
  assert(!queried.includes(token));
  await assert.rejects(beginTelegramHandoff(db as never,{telegramUserId:'1234',purpose:'checkout'}));
  assert.equal(await confirmTelegramAccountLink(db as never,{telegramUserId:'1234',code:'invalid'}),false);
});
test('checkout cannot change session, account or plan and retries keep their original order key',async()=>{
  const db={query:async ()=>({rows:[{id:intentId,purpose:'checkout',plan_id:'vpn_30',
    canonical_id:emailAccount,email_account_id:emailAccount,web_session_hash:session}]})};
  assert.equal((await authorizeHandoffCheckout(db as never,browser,emailAccount,session,'vpn_15'))?.status,'blocked');
  assert.equal((await authorizeHandoffCheckout(db as never,browser,intentId,session,'vpn_30'))?.status,'blocked');
  assert.equal((await authorizeHandoffCheckout(db as never,browser,emailAccount,'3'.repeat(64),'vpn_30'))?.status,'blocked');
  for(let i=0;i<2;i++)assert.deepEqual(
    await authorizeHandoffCheckout(db as never,browser,emailAccount,session,'vpn_30'),
    {status:'checkout',accountId:emailAccount,requestId:'web:tg:'+intentId});
});
test('fresh browser opens a token only once and receives its own cookie proof',async()=>{
  let opens=0;
  const db={query:async(sql:string)=>{assert.match(sql,/browser_hash IS NULL/);
    return {rows:++opens===1?[{purpose:'link',plan_id:null}]:[]};}};
  assert.match((await openAccountHandoff(db as never,browser))?.browser??'',/^[A-Za-z0-9_-]{43}$/);
  assert.equal(await openAccountHandoff(db as never,browser),null);
});
