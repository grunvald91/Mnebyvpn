import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import type {Pool} from 'pg';
import {replacementFixture} from './fixtures/awg-replacement-fixture.ts';
import {verifyReplacementNode,replacementSha} from '../packages/provisioning/src/awg-replacement-admission.ts';
import {productionReleaseMessage,verifyReplacementProductionRelease} from '../packages/provisioning/src/awg-replacement-production-release.ts';
import {awgControllerPayload,type SignedAwgLease} from '../packages/provisioning/src/awg-controller-grants.ts';
import {nodeAwgReceiptPayload,type NodeAwgReceipt} from '../packages/provisioning/src/awg-controller-outbox.ts';
import {claimReplacementCustomerCommand,acknowledgeReplacementCustomerCommand,productionDeliveryFrameMessage}
  from '../packages/provisioning/src/awg-replacement-production-outbox.ts';
import {deliverNextReplacementCustomerCommand} from '../packages/provisioning/src/awg-replacement-production-transport.ts';
const now=new Date('2027-01-01T09:00:00.000Z');
const id='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function fixture(flags:{staleBilling?:boolean;wrongReceipt?:boolean;wrongPreflight?:boolean;wrongSsh?:boolean}={}){
  const f=replacementFixture('de'),node=verifyReplacementNode(f.review),ssh=generateKeyPairSync('ed25519');
  const blob=Buffer.concat([Buffer.from('0000000b7373682d6564323535313900000020','hex'),ssh.publicKey.export({format:'der',type:'spki'}).subarray(12)]);
  const value={schemaVersion:1,nodeId:node.nodeId,endpointHost:node.endpointHost,endpointPort:51821,awgPool:node.awgPool,
    nodePublicSha256:f.review.runtimeApproval.nodePublicSha256,controllerPublicSha256:f.review.runtimeApproval.controllerPublicSha256,
    runtimeApprovalSha256:node.approvalSha256,externalE2eProofSha256:'a'.repeat(64),
    productionSshPublic:'ssh-ed25519 '+blob.toString('base64'),productionSshSha256:replacementSha(blob),releaseRevision:1,
    maxLeaseSeconds:604800,customerDeliveryApproved:true,subscriberPublicationAllowed:false,signature:Buffer.alloc(64).toString('base64url')};
  const m=productionReleaseMessage(value);value.signature=sign(null,m,f.controller.privateKey).toString('base64url');
  const r=verifyReplacementProductionRelease(node,value,value.externalE2eProofSha256,replacementSha(m));
  const unsigned:Omit<SignedAwgLease,'signature'>={nodeId:node.nodeId,op:'grant',entitlementId:id,revision:1,
    peerPublicKey:Buffer.alloc(32,11).toString('base64'),clientIpv4:node.prefix+'.2',
    expiresAt:new Date(now.getTime()+86400000).toISOString(),issuedAt:now.toISOString(),nonce:'c'.repeat(64)};
  const command={...unsigned,signature:sign(null,awgControllerPayload(unsigned),f.controller.privateKey).toString('base64url')};
  const hash=replacementSha(awgControllerPayload(command));
  const row={id:'17',node_id:node.nodeId,entitlement_id:id,revision:1,release_revision:r.releaseRevision,release_sha256:r.releaseSha256,
    billing_revision:'8',op:'grant',signed_command:command,command_sha256:hash,issued_at:now,
    expires_delivery_at:new Date(now.getTime()+40000),state:'queued',attempts:0,claimed_at:null as Date|null};
  const pool={node_id:node.nodeId,endpoint_host:node.endpointHost,listen_port:51821,subnet_cidr:node.awgPool,
    server_public_key:node.serverPublicKey,state:'verified',verified_at:now,external_e2e_proof_sha256:r.externalE2eProofSha256,
    status:'enrolled',identity_public_spki:node.nodePublicSpki,release_revision:r.releaseRevision,release_sha256:r.releaseSha256,
    runtime_approval_sha256:node.approvalSha256,release_proof_sha256:r.externalE2eProofSha256,production_ssh_sha256:r.productionSshSha256,
    release_state:'approved',approved_at:now,subscriber_publication_enabled:false};
  const peer={peer_public_key:command.peerPublicKey,client_ipv4:command.clientIpv4,revision:1,state:'staged',
    last_command_sha256:hash,expires_at:new Date(command.expiresAt!)};
  const calls:string[]=[],frames:unknown[]=[];
  const db={async connect(){return {async query(sql:string){
    calls.push(sql);
    if(sql.includes('awg_replacement_lock_release'))return {rows:[pool]};
    if(sql.includes('awg_replacement_lock_entitlement'))return {rows:[{id,product:'vpn',state:'ACTIVE',
      revision:flags.staleBilling?'9':'8',starts_at:new Date(now.getTime()-1000),expires_at:new Date(command.expiresAt!)}]};
    if(sql.startsWith('SELECT peer_public_key'))return {rows:[peer]};
    if(sql.includes('FROM vpn_awg_replacement_outbox'))return {rows:[{...row}]};
    if(sql.includes("SET state='claimed'")){row.state='claimed';row.claimed_at=now;row.attempts++;}
    if(sql.includes("SET state='stale'"))row.state='stale';
    if(sql.includes("SET state='applied'"))row.state='applied';
    return {rows:[],rowCount:1};
  },release(){calls.push('release')}}}} as unknown as Pick<Pool,'connect'>;
  const u:Omit<NodeAwgReceipt,'signature'>={nodeId:node.nodeId,op:'grant',entitlementId:id,revision:1,
    commandSha256:hash,appliedAt:now.toISOString(),nonce:'d'.repeat(64)};
  const receipt={...u,signature:sign(null,nodeAwgReceiptPayload(u),f.node.privateKey).toString('base64url')};
  if(flags.wrongReceipt)receipt.commandSha256='e'.repeat(64);
  const deps={now:()=>now,read:()=>Buffer.from(f.hostKnown),runner(exe:string,args:string[],opts:{input?:string;encoding:'utf8';timeout:number;maxBuffer:number}){
    if(exe==='/usr/bin/ssh-keygen')return {status:0,error:undefined,stdout:(flags.wrongSsh?f.review.deliverySshPublic:value.productionSshPublic)+'\n',stderr:''};
    assert.equal(args.at(-1),'false');assert.equal(args.at(-2),'root@'+node.endpointHost);
    if(opts.input==='MNEBYVPN_REPLACEMENT_AWG_CUSTOMER_PREFLIGHT_V1\n')return {status:0,error:undefined,
      stdout:JSON.stringify({node_id:node.nodeId,customer_delivery_channel:!flags.wrongPreflight,release_sha256:r.releaseSha256,
        release_revision:r.releaseRevision,active:true,published:false})+'\n',stderr:''};
    const frame=JSON.parse(opts.input??'');frames.push(frame);
    assert.equal(frame.releaseSha256,r.releaseSha256);
    assert.ok(verify(null,productionDeliveryFrameMessage(r,frame.command),f.controller.publicKey,Buffer.from(frame.frameSignature,'base64url')));
    return {status:0,error:undefined,stdout:JSON.stringify({node_id:node.nodeId,applied:true,active_peers:1,node_receipt:receipt,published:false})+'\n',stderr:''};
  }};
  return {f,r,row,db,command,receipt,calls,frames,deps};
}
test('claim -> release-bound transport -> node signed ACK, no publication or legacy tables',async()=>{
  const t=fixture();
  const result=await deliverNextReplacementCustomerCommand(t.db,t.r,{sshIdentityFile:'/fixture/key',knownHostsFile:'/fixture/known'},
    t.f.controller.privateKey,t.deps);
  assert.deepEqual(result,{status:'acknowledged',published:false,outboxId:'17'});
  assert.equal(t.row.state,'applied');assert.equal(t.frames.length,1);
  assert.ok(!t.calls.some(x=>x.includes('vpn_awg_command_outbox')||x.includes('vpn_awg_peer_allocations')));
});
test('billing drift makes claim stale, no transport command',async()=>{
  const t=fixture({staleBilling:true});
  const result=await claimReplacementCustomerCommand(t.db,t.r,t.f.controller.privateKey,now);
  assert.equal(result,null);assert.equal(t.row.state,'stale');
});
test('reject synthetic SSH key, wrong remote release and forged receipt; no ACK',async()=>{
  for(const flags of [{wrongSsh:true},{wrongPreflight:true},{wrongReceipt:true}]){
    const t=fixture(flags);
    await assert.rejects(deliverNextReplacementCustomerCommand(t.db,t.r,{sshIdentityFile:'/fixture/key',knownHostsFile:'/fixture/known'},
      t.f.controller.privateKey,t.deps));
    assert.notEqual(t.row.state,'applied');
    assert.ok(!t.calls.some(x=>x.includes("SET state='applied'")));
  }
});
test('cannot acknowledge changed billing after node response',async()=>{
  const flags={staleBilling:false};const t=fixture(flags);
  const claim=await claimReplacementCustomerCommand(t.db,t.r,t.f.controller.privateKey,now);
  assert.ok(claim);flags.staleBilling=true;
  await assert.rejects(acknowledgeReplacementCustomerCommand(t.db,t.r,claim,t.receipt,t.f.controller.privateKey,now));
  assert.ok(!t.calls.some(x=>x.includes("SET state='applied'")));
});
