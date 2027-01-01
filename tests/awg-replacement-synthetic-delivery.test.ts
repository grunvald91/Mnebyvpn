import test from 'node:test';
import assert from 'node:assert/strict';
import {sign,verify} from 'node:crypto';
import type {Pool} from 'pg';
import {replacementFixture} from './fixtures/awg-replacement-fixture.ts';
import {verifyReplacementNode,replacementSha} from '../packages/provisioning/src/awg-replacement-admission.ts';
import {awgControllerPayload,type SignedAwgLease} from '../packages/provisioning/src/awg-controller-grants.ts';
import {nodeAwgReceiptPayload,type NodeAwgReceipt} from '../packages/provisioning/src/awg-controller-outbox.ts';
import {deliverReplacementSynthetic,signReplacementSyntheticLease,verifyReplacementSyntheticReceipt}
  from '../packages/provisioning/src/awg-replacement-synthetic-delivery.ts';

const now=new Date('2027-01-01T09:00:00.000Z');
const files={sshIdentityFile:'/fixture/identity',knownHostsFile:'/fixture/known_hosts'};
function setup(country:'fi'|'de'='fi',flags:{hasCustomer?:boolean;wrongEnrollment?:boolean;wrongReceipt?:boolean;wrongSsh?:boolean;wrongPreflight?:boolean}={}){
  const f=replacementFixture(country),node=verifyReplacementNode(f.review);
  const queries:string[]=[],commands:SignedAwgLease[]=[],executables:string[]=[];
  const db={async connect(){return {async query(sql:string,args?:unknown[]){
    queries.push(sql);
    if(sql==='SELECT 1 FROM entitlements WHERE id=$1::uuid'){
      assert.deepEqual(args,[node.syntheticEntitlementId]);
      return {rows:flags.hasCustomer?[{exists:1}]:[]};
    }
    if(sql.startsWith('SELECT endpoint_host')){
      assert.deepEqual(args,[node.nodeId]);
      return {rows:[{endpoint_host:node.endpointHost,status:'enrolled',
        identity_public_spki:flags.wrongEnrollment?'wrong':node.nodePublicSpki}]};
    }
    return {rows:[]};
  },release(){queries.push('RELEASE')}}}} as unknown as Pick<Pool,'connect'>;
  const makeReceipt=(cmd:SignedAwgLease)=>{
    const unsigned:Omit<NodeAwgReceipt,'signature'>={nodeId:cmd.nodeId,op:cmd.op,
      entitlementId:cmd.entitlementId,revision:cmd.revision,commandSha256:replacementSha(awgControllerPayload(cmd)),
      appliedAt:now.toISOString(),nonce:'a'.repeat(64)};
    const receipt={...unsigned,signature:sign(null,nodeAwgReceiptPayload(unsigned),f.node.privateKey).toString('base64url')};
    if(flags.wrongReceipt)receipt.commandSha256='b'.repeat(64);
    return JSON.stringify({node_id:node.nodeId,applied:true,active_peers:cmd.op==='grant'?1:0,
      node_receipt:receipt,published:false})+'\n';
  };
  const deps={now:()=>now,read:()=>Buffer.from(f.hostKnown),
    runner(exe:string,args:string[],opts:{input?:string;encoding:'utf8';timeout:number;maxBuffer:number}){
      executables.push(exe);
      if(exe==='/usr/bin/ssh-keygen')return {status:0,error:undefined,
        stdout:flags.wrongSsh?'ssh-ed25519 AAAA\n':f.deliveryPublic,stderr:''};
      assert.equal(exe,'/usr/bin/ssh');
      assert.equal(args.at(-1),'false');
      assert.equal(args.at(-2),'root@'+node.endpointHost);
      assert.ok(args.includes('HostName='+node.sshIpv4));
      assert.ok(args.includes('ClearAllForwardings=yes'));
      assert.ok(args.includes('GlobalKnownHostsFile=/dev/null'));
      if(opts.input==='MNEBYVPN_REPLACEMENT_AWG_DELIVERY_PREFLIGHT_V1\n')return {status:0,error:undefined,
        stdout:JSON.stringify({node_id:node.nodeId,synthetic_channel:!flags.wrongPreflight,active:true,published:false})+'\n',stderr:''};
      const cmd=JSON.parse(opts.input??'') as SignedAwgLease;commands.push(cmd);
      assert.ok(verify(null,awgControllerPayload(cmd),f.controller.publicKey,Buffer.from(cmd.signature,'base64url')));
      return {status:0,error:undefined,stdout:makeReceipt(cmd),stderr:''};
    }};
  return {f,node,db,queries,commands,executables,deps,makeReceipt};
}

test('both regional replacement nodes sign and deliver only fixed synthetic grants and revokes',async()=>{
  for(const country of ['fi','de'] as const){
    const t=setup(country);
    const grant=await deliverReplacementSynthetic(t.node,files,t.db,t.f.controller.privateKey,'grant',1,t.deps);
    const revoke=await deliverReplacementSynthetic(t.node,files,t.db,t.f.controller.privateKey,'revoke',2,t.deps);
    assert.equal(grant.published,false);assert.equal(revoke.verifiedReceipt,true);
    assert.equal(t.commands.length,2);
    assert.equal(t.commands[0].clientIpv4,t.node.prefix+'.253');
    assert.equal(t.commands[0].expiresAt,new Date(now.getTime()+120000).toISOString());
    assert.equal(t.commands[1].expiresAt,null);
    assert.equal(t.commands[0].entitlementId,t.node.syntheticEntitlementId);
    assert.ok(t.queries.every(q=>/^(BEGIN READ ONLY|SELECT |COMMIT|RELEASE)/.test(q)));
  }
});
test('reject any customer identity, enrollment mismatch, delivery pin drift or wrong preflight before sending a lease',async()=>{
  for(const flags of [{hasCustomer:true},{wrongEnrollment:true},{wrongSsh:true},{wrongPreflight:true}]){
    const t=setup('fi',flags);
    await assert.rejects(deliverReplacementSynthetic(t.node,files,t.db,t.f.controller.privateKey,'grant',1,t.deps));
    assert.equal(t.commands.length,0);
    if(flags.hasCustomer||flags.wrongEnrollment)assert.ok(t.queries.includes('ROLLBACK'));
  }
});
test('wrong controller, forged review, invalid revision refused; changed receipt cannot pass',async()=>{
  const t=setup('de',{wrongReceipt:true});
  assert.throws(()=>signReplacementSyntheticLease(t.node,t.f.node.privateKey,'grant',1,now));
  assert.throws(()=>signReplacementSyntheticLease({...t.node},t.f.controller.privateKey,'grant',1,now));
  assert.throws(()=>signReplacementSyntheticLease(t.node,t.f.controller.privateKey,'grant',0,now));
  await assert.rejects(deliverReplacementSynthetic(t.node,files,t.db,t.f.controller.privateKey,'grant',1,t.deps));
  assert.equal(t.commands.length,1);
});
test('receipt requires fixed synthetic peer, exact active peer count and fresh signed acknowledgement',()=>{
  const t=setup();
  const command=signReplacementSyntheticLease(t.node,t.f.controller.privateKey,'grant',1,now);
  const output=t.makeReceipt(command);
  assert.equal(verifyReplacementSyntheticReceipt(t.node,output,command,now).nodeId,t.node.nodeId);
  assert.throws(()=>verifyReplacementSyntheticReceipt(t.node,output,{...command,clientIpv4:t.node.prefix+'.2'},now));
  assert.throws(()=>verifyReplacementSyntheticReceipt(t.node,output.replace('"active_peers":1','"active_peers":2'),command,now));
  assert.throws(()=>verifyReplacementSyntheticReceipt(t.node,output,command,new Date(now.getTime()+181000)));
});
