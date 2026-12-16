import test from 'node:test';
import assert from 'node:assert/strict';
import {PgVpnPurchaseNoticeQueue,unifiedNoticeCutoff}
  from '../packages/notifications/src/vpn-purchase.ts';

function fakePool(){
  const calls:Array<{sql:string,params:unknown[]}>=[];
  const db={async query(sql:string,params:unknown[]=[]){
    calls.push({sql,params});return {rows:[],rowCount:0};
  }};
  return {calls,db:db as never};
}
const cutoff='2026-12-16T17:00:00Z';
const flags={MNEBYVPN_ACCOUNT_LINKING_ENABLED:'yes',MNEBYVPN_ACCOUNT_NOTICE_SINCE:cutoff};
test('verified purchase notices require feature flag and a strict explicit UTC cutoff',()=>{
  assert.equal(unifiedNoticeCutoff({MNEBYVPN_ACCOUNT_NOTICE_SINCE:cutoff}),null);
  assert.equal(unifiedNoticeCutoff({MNEBYVPN_ACCOUNT_LINKING_ENABLED:'yes'}),null);
  assert.equal(unifiedNoticeCutoff(flags)?.toISOString(),'2026-12-16T17:00:00.000Z');
  for(const time of ['2026-12-16T17:00:00+03:00','2026-02-31T17:00:00Z','invalid'])
    assert.throws(()=>unifiedNoticeCutoff({...flags,MNEBYVPN_ACCOUNT_NOTICE_SINCE:time}));
});
test('legacy Prodamus stays active even if unified account migration is not enabled',async()=>{
  const {db,calls}=fakePool(); const queue=new PgVpnPurchaseNoticeQueue(db);
  await queue.discover(); await queue.reserve(); await queue.discardStale();
  assert.ok(calls.every(({sql,params})=>!sql.includes('mnebyvpn_purchase_notice_pair')&&params.length===0));
  assert.match(calls[0].sql,/o.provider='prodamus'/);
});
test('new notices require verified capture, rollout and pairing before paid; retry is idempotent',async()=>{
  const {db,calls}=fakePool();const queue=new PgVpnPurchaseNoticeQueue(db,unifiedNoticeCutoff(flags));
  await queue.discover(); await queue.reserve();
  await queue.stillEligible({orderId:'id',kind:'READY',telegramUserId:'1234',title:'title',days:1,amountMinor:100,attempt:1});
  await queue.discardStale();
  for(const {sql} of calls.slice(0,4)){
    assert.match(sql,/provider_captures c ON c.order_id=o.id AND c.provider=o.provider/);
    assert.match(sql,/o.provider IN \('prodamus','yookassa'\)/);
    assert.match(sql,/c.created_at>=paired.created_at/);
  }
  assert.match(calls[0].sql,/ON CONFLICT\(order_id,kind\) DO NOTHING/);
  assert.match(calls[1].sql,/p.applied_revision=e.revision/);
  assert.match(calls[2].sql,/previous.status='SENT'/);
  assert.match(calls[3].sql,/n.attempts=\$4/);
  assert.deepEqual(calls[3].params.slice(4),[new Date(cutoff)]);
  assert.match(calls[4].sql,/IS DISTINCT FROM n.telegram_user_id/);
});
