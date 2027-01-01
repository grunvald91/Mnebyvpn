import test from 'node:test';
import assert from 'node:assert/strict';
import {replacementFixture} from './fixtures/awg-replacement-fixture.ts';
import {verifyReplacementNode,replacementRuntimeMessage,planReplacementAddress,verifyReplacementKnownHost,
  verifyReplacementSshIdentity,assertReplacementPoolRow,assembleReplacementReview} from '../packages/provisioning/src/awg-replacement-admission.ts';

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

test('assemble exact infra target/trust/delivery records without manual reinterpretation',()=>{
  const f=replacementFixture('de'),r=f.review;
  const input={target:{schema_version:1,node_id:r.nodeId,country:r.country,ssh_ipv4:r.sshIpv4,
    stage_hostname:r.endpointHost,host_key_fingerprint:r.hostKeyFingerprint,awg_pool:r.awgPool,
    approved_for_staging:true,subscriber_publication_allowed:false},
    trust:{schema_version:1,node_id:r.nodeId,stage_hostname:r.endpointHost,
      node_public_sha256:r.runtimeApproval.nodePublicSha256,
      controller_public_spki:Buffer.from(r.controllerPublicSpki,'base64url').toString('base64'),
      controller_public_sha256:r.runtimeApproval.controllerPublicSha256,
      enrollment_ssh_public:f.enrollmentPublic,enrollment_ssh_sha256:r.enrollmentSshSha256,
      approved_for_enrollment_stage:true,subscriber_publication_allowed:false},
    delivery:{schema_version:1,node_id:r.nodeId,stage_hostname:r.endpointHost,
      delivery_ssh_public:r.deliverySshPublic,delivery_ssh_sha256:r.deliverySshSha256,
      synthetic_entitlement_id:r.syntheticEntitlementId,synthetic_peer_sha256:r.syntheticPeerSha256,
      approved_for_synthetic_delivery:true,subscriber_publication_allowed:false},
    runtimeApproval:r.runtimeApproval,nodePublicSpki:r.nodePublicSpki,serverPublicKey:r.serverPublicKey,
    syntheticPeerPublicKey:r.syntheticPeerPublicKey,reviewedMaterialSha256:r.reviewedMaterialSha256,
    reviewedBinaryHashes:r.reviewedBinaryHashes};
  assert.deepEqual(assembleReplacementReview(input),r);
  for(const bad of [{target:{...input.target,subscriber_publication_allowed:true}},
    {trust:{...input.trust,controller_public_sha256:'a'.repeat(64)}},
    {delivery:{...input.delivery,stage_hostname:'fi.mnebyvpn.site'}},
    {trust:{...input.trust,enrollment_ssh_public:r.deliverySshPublic}}])
    assert.throws(()=>assembleReplacementReview({...input,...bad}));
});
