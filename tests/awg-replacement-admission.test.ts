import test from 'node:test';
import assert from 'node:assert/strict';
import {replacementFixture} from './fixtures/awg-replacement-fixture.ts';
import {verifyReplacementNode,replacementRuntimeMessage,planReplacementAddress,verifyReplacementKnownHost,
  verifyReplacementSshIdentity,assertReplacementPoolRow} from '../packages/provisioning/src/awg-replacement-admission.ts';

test('reviewed FI and DE replacement nodes verify signed runtime and independent SSH pins',()=>{
  for(const country of ['fi','de'] as const){
    const f=replacementFixture(country),node=verifyReplacementNode(f.review);
    assert.equal(node.country,country);
    assert.equal(node.endpointPort,51821);
    assert.equal(node.syntheticIpv4,node.prefix+'.253');
    assert.equal(node.subscriberPublicationAllowed,false);
    assert.deepEqual(replacementRuntimeMessage(f.review.runtimeApproval),f.message);
    assert.deepEqual(JSON.parse(f.message.toString('ascii')).slice(0,4),
      ['MNEBYVPN_REPLACEMENT_AWG_RUNTIME_V1',1,node.nodeId,node.endpointHost]);
    verifyReplacementKnownHost(node,f.hostKnown);
    verifyReplacementSshIdentity(node,f.deliveryPublic);
    assert.throws(()=>verifyReplacementKnownHost(node,f.hostKnown.replace(node.endpointHost,'fi.mnebyvpn.site')));
    assert.throws(()=>verifyReplacementSshIdentity(node,f.hostKnown));
  }
});
test('do not accept runtime drift, legacy hosts, pools, ports, key reuse, unreviewed publication or private IP',()=>{
  const f=replacementFixture(),r=f.review;
  for(const changes of [
    {nodeId:'fi-test-01'},{country:'de'},{endpointHost:'fi.mnebyvpn.site'},{endpointPort:443},
    {awgPool:'10.73.91.0/24'},{sshIpv4:'188.120.254.223'},{sshIpv4:'10.0.0.5'},
    {sshIpv4:'192.0.2.1'},{sshIpv4:'100.64.0.2'},{sshIpv4:'224.0.0.1'},
    {subscriberPublicationAllowed:true},{approvedForSyntheticDelivery:false},
    {deliverySshSha256:'f'.repeat(64)},{enrollmentSshSha256:r.deliverySshSha256},
    {reviewedMaterialSha256:'f'.repeat(64)},{reviewedBinaryHashes:{...r.reviewedBinaryHashes,awg:'f'.repeat(64)}},
    {syntheticPeerSha256:'f'.repeat(64)},{nodePublicSpki:r.controllerPublicSpki},
    {runtimeApproval:{...r.runtimeApproval,signature:Buffer.alloc(64).toString('base64url')}}
  ])assert.throws(()=>verifyReplacementNode({...r,...changes}));
});
test('candidate address selection is pool-bound, excludes reserved IPs and does not publish',()=>{
  const node=verifyReplacementNode(replacementFixture().review);
  assert.deepEqual(planReplacementAddress(node,[node.prefix+'.2']),{
    candidateIpv4:node.prefix+'.3',staged:false,subscriberPublicationAllowed:false});
  const almost=Array.from({length:251},(_,i)=>node.prefix+'.'+(i+2));
  assert.equal(planReplacementAddress(node,almost).candidateIpv4,node.prefix+'.254');
  assert.throws(()=>planReplacementAddress(node,[...almost,node.prefix+'.254']),/exhausted/);
  for(const used of [['10.73.91.2'],[node.prefix+'.253'],[node.prefix+'.1'],[node.prefix+'.02'],[node.prefix+'.2',node.prefix+'.2']])
    assert.throws(()=>planReplacementAddress(node,used));
  assert.throws(()=>planReplacementAddress({...node},[]),/Unverified/);
});
test('DB row must match exact reviewed enrollment, port, subnet and server key',()=>{
  const node=verifyReplacementNode(replacementFixture().review),now=new Date();
  const row={node_id:node.nodeId,endpoint_host:node.endpointHost,listen_port:node.endpointPort,
    subnet_cidr:node.awgPool,server_public_key:node.serverPublicKey,state:'verified',status:'enrolled',
    identity_public_spki:node.nodePublicSpki,verified_at:now};
  assertReplacementPoolRow(node,row,now);
  for(const patch of [{listen_port:51820},{subnet_cidr:'10.73.91.0/24'},{status:'revoked'},
    {state:'testing'},{verified_at:new Date(now.getTime()+60000)},{identity_public_spki:'other'}])
    assert.throws(()=>assertReplacementPoolRow(node,{...row,...patch},now));
});
