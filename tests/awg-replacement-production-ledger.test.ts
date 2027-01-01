import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import type {Pool} from 'pg';
import {replacementFixture} from './fixtures/awg-replacement-fixture.ts';
import {verifyReplacementNode,replacementSha} from '../packages/provisioning/src/awg-replacement-admission.ts';
import {productionReleaseMessage,verifyReplacementProductionRelease} from '../packages/provisioning/src/awg-replacement-production-release.ts';
import {stageReplacementCustomerCommand} from '../packages/provisioning/src/awg-replacement-production-ledger.ts';
import {awgControllerPayload} from '../packages/provisioning/src/awg-controller-grants.ts';
const now=new Date('2027-01-01T09:00:00.000Z');
const id='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const peer=Buffer.alloc(32,11).toString('base64');

function setup(country:'fi'|'de'='fi',flags:{row?:Record<string,unknown>;ent?:Record<string,unknown>;existing?:Record<string,unknown>;used?:string[];failOutbox?:boolean}={}){
  const f=replacementFixture(country),node=verifyReplacementNode(f.review);
  const key=generateKeyPairSync('ed25519');
  const blob=Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020','hex'),
    key.publicKey.export({format:'der',type:'spki'}).subarray(12)]);
  const value={schemaVersion:1,nodeId:node.nodeId,endpointHost:node.endpointHost,endpointPort:node.endpointPort,
    awgPool:node.awgPool,nodePublicSha256:f.review.runtimeApproval.nodePublicSha256,
    controllerPublicSha256:f.review.runtimeApproval.controllerPublicSha256,runtimeApprovalSha256:node.approvalSha256,
    externalE2eProofSha256:'a'.repeat(64),productionSshPublic:'ssh-ed25519 '+blob.toString('base64'),
    productionSshSha256:replacementSha(blob),releaseRevision:1,maxLeaseSeconds:604800,
    customerDeliveryApproved:true,subscriberPublicationAllowed:false,signature:Buffer.alloc(64).toString('base64url')};
  const message=productionReleaseMessage(value),digest=replacementSha(message);
  value.signature=sign(null,message,f.controller.privateKey).toString('base64url');
  const release=verifyReplacementProductionRelease(node,value,value.externalE2eProofSha256,digest);
  const calls:{sql:string;args:unknown[]|undefined}[]=[];
  const row={node_id:node.nodeId,endpoint_host:node.endpointHost,listen_port:51821,subnet_cidr:node.awgPool,
    server_public_key:node.serverPublicKey,state:'verified',verified_at:now,external_e2e_proof_sha256:release.externalE2eProofSha256,
    status:'enrolled',identity_public_spki:node.nodePublicSpki,release_revision:release.releaseRevision,
    release_sha256:release.releaseSha256,runtime_approval_sha256:node.approvalSha256,
    release_proof_sha256:release.externalE2eProofSha256,production_ssh_sha256:release.productionSshSha256,
    release_state:'approved',approved_at:now,subscriber_publication_enabled:false,...flags.row};
  const entitlement={id,product:'vpn',state:'ACTIVE',revision:'8',starts_at:new Date(now.getTime()-1000),
    expires_at:new Date(now.getTime()+86400000),...flags.ent};
  const db={async connect(){return {async query(sql:string,args?:unknown[]){
    calls.push({sql,args});
    if(sql.startsWith('SELECT * FROM public.awg_replacement_lock_release'))return {rows:[row]};
    if(sql.startsWith('SELECT * FROM public.awg_replacement_lock_entitlement'))return {rows:[entitlement]};
    if(sql.startsWith('SELECT peer_public_key'))return {rows:flags.existing?[flags.existing]:[]};
    if(sql.startsWith('SELECT host(client_ipv4)'))return {rows:(flags.used??[]).map(client_ipv4=>({client_ipv4}))};
    if(sql.startsWith('INSERT INTO vpn_awg_replacement_outbox')&&flags.failOutbox)throw Error('outbox fixture failed');
    return {rows:[],rowCount:1};
  },release(){calls.push({sql:'RELEASE',args:undefined})}}}} as unknown as Pick<Pool,'connect'>;
  return {f,node,value,digest,release,db,calls,row};
}

test('distinct production release requires independent E2E proof, runtime and separate SSH identity',()=>{
  const t=setup();
  for(const patch of [{subscriberPublicationAllowed:true},{customerDeliveryApproved:false},
    {externalE2eProofSha256:'b'.repeat(64)},{runtimeApprovalSha256:'b'.repeat(64)},
    {productionSshPublic:t.f.review.deliverySshPublic,productionSshSha256:t.node.deliverySshSha256},
    {signature:Buffer.alloc(64).toString('base64url')}])
    assert.throws(()=>verifyReplacementProductionRelease(t.node,{...t.value,...patch},t.release.externalE2eProofSha256,t.digest));
  assert.throws(()=>verifyReplacementProductionRelease(t.node,t.value,'b'.repeat(64),t.digest));
});
test('transaction stages signed grant for both reviewed pools, never customer publication or legacy table',async()=>{
  for(const country of ['fi','de'] as const){
    const t=setup(country,{used:['10.73.'+(country==='fi'?'92':'93')+'.2']});
    const result=await stageReplacementCustomerCommand(t.db,t.release,{op:'grant',entitlementId:id,peerPublicKey:peer,expectedBillingRevision:8},t.f.controller.privateKey,now);
    assert.equal(result.command.clientIpv4,t.node.prefix+'.3');
    assert.equal(result.command.expiresAt,new Date(now.getTime()+86400000).toISOString());
    assert.equal(result.published,false);
    assert.ok(verify(null,awgControllerPayload(result.command),t.f.controller.publicKey,Buffer.from(result.command.signature,'base64url')));
    assert.ok(t.calls.some(c=>c.sql.startsWith('INSERT INTO vpn_awg_replacement_outbox')));
    assert.ok(!t.calls.some(c=>c.sql.includes('vpn_awg_command_outbox')||c.sql.includes('vpn_awg_peer_allocations')));
    assert.equal(t.calls.at(-2)?.sql,'COMMIT');
  }
});
test('reject stale billing, unapproved release, key mismatch, synthetic ID and transactional outbox failure',async()=>{
  for(const flags of [{ent:{revision:'9'}},{ent:{state:'EXPIRED'}},{row:{release_state:'disabled'}},
    {row:{release_sha256:'b'.repeat(64)}},{row:{subscriber_publication_enabled:true}},{failOutbox:true}]){
    const t=setup('fi',flags);
    await assert.rejects(stageReplacementCustomerCommand(t.db,t.release,{op:'grant',entitlementId:id,peerPublicKey:peer,expectedBillingRevision:8},t.f.controller.privateKey,now));
    assert.ok(t.calls.some(c=>c.sql==='ROLLBACK'));
    assert.ok(!t.calls.some(c=>c.sql==='COMMIT'));
  }
  const t=setup();
  await assert.rejects(stageReplacementCustomerCommand(t.db,t.release,{op:'grant',entitlementId:t.node.syntheticEntitlementId,
    peerPublicKey:peer,expectedBillingRevision:8},t.f.controller.privateKey,now));
  assert.equal(t.calls.length,0);
});
test('revocation preserves binding, works after release revoked without renewed billing, rejects unknown allocation',async()=>{
  const t=setup('de',{row:{release_state:'revoked',state:'degraded'},
    existing:{peer_public_key:peer,client_ipv4:'10.73.93.7',revision:4,state:'applied'}});
  const result=await stageReplacementCustomerCommand(t.db,t.release,{op:'revoke',entitlementId:id,
    expectedAllocationRevision:4,expectedAllocationState:'applied'},t.f.controller.privateKey,now);
  assert.equal(result.command.revision,5);assert.equal(result.command.clientIpv4,'10.73.93.7');
  assert.equal(result.command.expiresAt,null);
  assert.ok(!t.calls.some(c=>c.sql.includes('lock_entitlement')));
  const no=setup();
  await assert.rejects(stageReplacementCustomerCommand(no.db,no.release,{op:'revoke',entitlementId:id},no.f.controller.privateKey,now));
});

import {reconcileReplacementAwgOnce,parseReplacementAwgIntent} from '../packages/provisioning/src/awg-replacement-scheduler.ts';
test('scheduler stages exact missing entitlement identity and refuses malformed or stale allocation',async()=>{
  const t=setup('fi');const q={...t.db,query:async()=>({rows:[{intent:{op:'grant',entitlementId:id,allocationRevision:0,allocationState:'missing',billingRevision:8}}]})} as unknown as Pick<Pool,'query'|'connect'>;
  let delivery=0;
  const result=await reconcileReplacementAwgOnce(q,t.release,{sshIdentityFile:'/unused',knownHostsFile:'/unused'},t.f.controller.privateKey,'9'.repeat(64),
  {deliver:async()=>{delivery++;return {status:'idle' as const};},now:()=>now});
  assert.equal(result,'staged');assert.equal(delivery,1);assert.ok(t.calls.some(c=>c.sql.startsWith('INSERT INTO vpn_awg_replacement_allocations')));
  assert.throws(()=>parseReplacementAwgIntent({op:'grant',entitlementId:id,allocationRevision:0,allocationState:'applied',billingRevision:8}));
  const race=setup('fi',{existing:{peer_public_key:peer,client_ipv4:'10.73.92.8',revision:1,state:'applied'}});
  await assert.rejects(stageReplacementCustomerCommand(race.db,race.release,{op:'grant',entitlementId:id,peerPublicKey:peer,expectedBillingRevision:8,expectedAllocationRevision:0,expectedAllocationState:'missing'},race.f.controller.privateKey,now));
});
