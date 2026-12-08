import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {byCustomerReady,createByCustomerIssuer,type BelarusDnsReadiness} from '../apps/service/src/belarus-customer-dns.ts';

const now=1_000_000;
const proof:BelarusDnsReadiness={identity:'BY_DIRECT_DE',checkedAt:now-50,expiresAt:now+1000,
  wildcardTls:true,sharedPolicy:true,entitlementStore:true,sharedQuota:true,
  paidBotE2E:true,paidWebE2E:true,revokeE2E:true};
const issued={hostname:'ab0123456789.by.mnebyvpn.site',route:'BY_DIRECT_DE' as const,revision:1,expiresAt:now+60_000,
  digest:createHash('sha256').update('MNEBYVPN_BY_PERSONAL_DOT_V1\0ab0123456789','ascii').digest('hex')};
const q={channel:'telegram' as const,session:'authorized',entitlementId:'original'};
const setup=()=>({flag:()=> 'yes',verifyReadiness:async()=>proof,clock:()=>now,
  lookupPaidPurchase:async()=>({product:'SMART_DNS' as const,entitlementId:'original',accountId:'user123',activeUntil:now+120_000,paid:true as const}),
  provisionPaidProfile:async()=>issued});

test('one switch is default off; pilot/missing/partial/expired evidence never makes it ready',()=>{
  for(const flag of [null,undefined,'true','no','pilot'])assert.equal(byCustomerReady(flag,proof,now),false);
  assert.equal(byCustomerReady('yes',null,now),false);
  for(const k of ['wildcardTls','sharedPolicy','entitlementStore','sharedQuota','paidBotE2E','paidWebE2E','revokeE2E'] as const)
    assert.equal(byCustomerReady('yes',{...proof,[k]:false},now),false);
  assert.equal(byCustomerReady('yes',proof,proof.expiresAt),false);
  assert.equal(byCustomerReady('yes',{...proof,checkedAt:now+1},now),false);
  assert.equal(byCustomerReady('yes',proof,now),true);
});

test('same gate for site and bot; only returns hostname and expiration',async()=>{
  for(const channel of ['telegram','web'] as const){
    const result=await createByCustomerIssuer(setup()).issue({...q,channel});
    assert.deepEqual(result,{hostname:issued.hostname,expiresAt:issued.expiresAt});
  }
});

test('disabled or mismatched entitlement does not reach grant adapter',async()=>{
  let count=0; const d={...setup(),provisionPaidProfile:async()=>{count++;return issued}};
  assert.equal(await createByCustomerIssuer({...d,flag:()=>undefined}).issue(q),null);
  assert.equal(await createByCustomerIssuer(d).issue({...q,entitlementId:'foreign'}),null);
  assert.equal(await createByCustomerIssuer({...d,lookupPaidPurchase:async()=>null}).issue(q),null);
  assert.equal(count,0);
});

test('refuse legacy hostname, invalid digest, expired, wrong duration or failures',async()=>{
  for(const item of [{...issued,hostname:'ab0123456789.dns.mnebyvpn.site'},
    {...issued,digest:'fake'},{...issued,expiresAt:now},{...issued,expiresAt:now+120_001},
    {...issued,route:'FI' as unknown as 'BY_DIRECT_DE'}]){
    assert.equal(await createByCustomerIssuer({...setup(),provisionPaidProfile:async()=>item}).issue(q),null);
  }
  assert.equal(await createByCustomerIssuer({...setup(),verifyReadiness:async()=>{throw Error('offline')}}).issue(q),null);
});
