import test from 'node:test';
import assert from 'node:assert/strict';
import type {Pool} from 'pg';
import {replacementFixture} from './fixtures/awg-replacement-fixture.ts';
import {verifyReplacementNode} from '../packages/provisioning/src/awg-replacement-admission.ts';
import {inspectReplacementPoolPlan} from '../packages/provisioning/src/awg-replacement-pool-plan.ts';

function fixture(country:'fi'|'de',patch:Record<string,unknown>={},used?:string[]){
  const node=verifyReplacementNode(replacementFixture(country).review),now=new Date(),calls:string[]=[];
  const row={node_id:node.nodeId,endpoint_host:node.endpointHost,listen_port:node.endpointPort,
    subnet_cidr:node.awgPool,server_public_key:node.serverPublicKey,state:'verified',status:'enrolled',
    identity_public_spki:node.nodePublicSpki,verified_at:now,external_e2e_proof_sha256:'a'.repeat(64),...patch};
  const db={async connect(){return {async query(sql:string,args?:unknown[]){
    calls.push(sql);
    if(sql.startsWith('SELECT p.node_id')){
      assert.deepEqual(args,[node.nodeId]);return {rows:[row]};
    }
    if(sql.startsWith('SELECT host(client_ipv4)')){
      assert.deepEqual(args,[node.nodeId]);return {rows:(used??[node.prefix+'.2']).map(client_ipv4=>({client_ipv4}))};
    }
    return {rows:[]};
  },release(){calls.push('RELEASE')}}}} as unknown as Pick<Pool,'connect'>;
  return {db,node,now,calls};
}
test('DB planner scopes both regions, reads one consistent pool/address snapshot and never publishes',async()=>{
  for(const country of ['fi','de'] as const){
    const t=fixture(country);
    const result=await inspectReplacementPoolPlan(t.db,t.node,t.now);
    assert.deepEqual(result,{nodeId:t.node.nodeId,endpointHost:t.node.endpointHost,endpointPort:51821,
      pool:t.node.awgPool,candidateIpv4:t.node.prefix+'.3',verifiedPoolProofSha256:'a'.repeat(64),
      staged:false,subscriberPublicationAllowed:false});
    assert.equal(t.calls[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.ok(t.calls.every(sql=>/^(BEGIN |SELECT |COMMIT|RELEASE)/.test(sql)));
    assert.ok(t.calls.some(sql=>sql.startsWith('SELECT host(client_ipv4)')));
    assert.ok(!t.calls.some(sql=>/entitlement_id|peer_public_key/.test(sql)));
  }
});
test('DB planner rejects wrong pool, absent E2E proof or reserved/foreign address and rolls back',async()=>{
  for(const [patch,used] of [[{listen_port:51820},undefined],[{external_e2e_proof_sha256:null},undefined],
    [{},['10.73.91.2']]] as [Record<string,unknown>,string[]|undefined][]){
    const t=fixture('fi',patch,used);
    await assert.rejects(inspectReplacementPoolPlan(t.db,t.node,t.now));
    assert.ok(t.calls.includes('ROLLBACK'));assert.ok(!t.calls.includes('COMMIT'));
  }
});
