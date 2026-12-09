import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {byCustomerReady,createByCustomerIssuer,type BelarusDnsReadiness} from '../apps/service/src/belarus-customer-dns.ts';

import {belarusDnsProfileDigest}
  from '../packages/dns-policy/src/belarus-personal-dot-identity.ts';
import {belarusPersonalDnsDigest} from '../packages/dns-policy/src/belarus-personal-dot.ts';

const now=1_000_000;
const proof:BelarusDnsReadiness={identity:'BY_DIRECT_DE',checkedAt:now-50,expiresAt:now+1000,
  wildcardTls:true,sharedPolicy:true,entitlementStore:true,sharedQuota:true,
  paidBotE2E:true,paidWebE2E:true,revokeE2E:true};
const issued={hostname:'ab0123456789.by.mnebyvpn.site',route:'BY_DIRECT_DE' as const,revision:1,expiresAt:now+60_000,
  digest:createHash('sha256').update('MNEBYVPN_BY_DE_CUSTOMER_DOT_V1\0ab0123456789','ascii').digest('hex')};
const q={channel:'telegram' as const,session:'authorized',entitlementId:'original',route:'BY_DIRECT_DE' as const};
const setup=()=>({flag:()=> 'yes',verifyReadiness:async()=>proof,clock:()=>now,
  lookupPaidPurchase:async()=>({product:'SMART_DNS' as const,entitlementId:'original',accountId:'user123',activeUntil:now+120_000,paid:true as const}),
  provisionPaidProfile:async()=>issued});

test('one switch is default off; pilot/missing/partial/expired evidence never makes it ready',()=>{
  for(const flag of [null,undefined,'true','no','pilot'])assert.equal(byCustomerReady(flag,q.route,proof,now),false);
  assert.equal(byCustomerReady('yes',q.route,null,now),false);
  for(const k of ['wildcardTls','sharedPolicy','entitlementStore','sharedQuota','paidBotE2E','paidWebE2E','revokeE2E'] as const)
    assert.equal(byCustomerReady('yes',q.route,{...proof,[k]:false},now),false);
  assert.equal(byCustomerReady('yes',q.route,proof,proof.expiresAt),false);
  assert.equal(byCustomerReady('yes',q.route,{...proof,checkedAt:now+1},now),false);
  assert.equal(byCustomerReady('yes',q.route,proof,now),true);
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

test('one purchase can issue two Belarus profiles using independent country proof and admission', async () => {
  const fiRoute = 'BY_DIRECT_FI';
  const fiHostname = 'by-ab0123456789.fi.mnebyvpn.site';
  const fiDigest = createHash('sha256')
    .update('MNEBYVPN_BY_FI_CUSTOMER_DOT_V1\0ab0123456789', 'ascii').digest('hex');
  const fiIssued = {...issued, hostname: fiHostname, route: fiRoute, digest: fiDigest} as const;
  const fiProof = {...proof, identity: fiRoute} satisfies BelarusDnsReadiness;
  const deps = setup();
  const admitted: string[] = [];
  const issuer = createByCustomerIssuer({
    ...deps,
    verifyReadiness: async route => route === fiRoute ? fiProof : proof,
    provisionPaidProfile: async (purchase, route) => {
      admitted.push(purchase.entitlementId + '/' + route);
      return route === fiRoute ? fiIssued : issued;
    },
  });
  assert.equal((await issuer.issue(q))?.hostname, issued.hostname);
  assert.equal((await issuer.issue({...q, route: fiRoute, channel: 'web'}))?.hostname, fiHostname);
  assert.deepEqual(admitted, ['original/BY_DIRECT_DE', 'original/BY_DIRECT_FI']);
  assert.notEqual(fiDigest, issued.digest);
  assert.notEqual(issued.digest, belarusPersonalDnsDigest(issued.hostname));
  assert.equal(belarusDnsProfileDigest(fiRoute, issued.hostname), null);
  assert.equal(belarusDnsProfileDigest(q.route, fiHostname), null);

  const fiRequest = {...q, route: fiRoute} as const;
  const wrongReadiness = createByCustomerIssuer({
    ...deps,
    provisionPaidProfile: async () => assert.fail('wrong country proof reached admission'),
  });
  assert.equal(await wrongReadiness.issue(fiRequest), null);
  for (const profile of [issued, {...fiIssued, digest: issued.digest}, {...fiIssued, hostname: issued.hostname}]) {
    const wrongAdmission = createByCustomerIssuer({
      ...deps,
      verifyReadiness: async () => fiProof,
      provisionPaidProfile: async () => profile,
    });
    assert.equal(await wrongAdmission.issue(fiRequest), null);
  }
});
