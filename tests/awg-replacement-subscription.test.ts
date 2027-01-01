import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import type {Pool} from 'pg';
import {replacementSha} from '../packages/provisioning/src/awg-replacement-admission.ts';
import {awgControllerPayload,type SignedAwgLease} from '../packages/provisioning/src/awg-controller-grants.ts';
import {replacementPublicationMessage,verifyReplacementPublicationConfig,replacementPublicationsFromEnv,
  deriveReplacementSubscriptionIdentity,verifiedReplacementSubscriptionLine,loadReplacementSubscriptionLine}
  from '../packages/provisioning/src/awg-replacement-subscription.ts';

function fixture(country:'fi'|'de'='fi'){
  const controller=generateKeyPairSync('ed25519'),node=generateKeyPairSync('ed25519');
  const cp=controller.publicKey.export({format:'der',type:'spki'}),np=node.publicKey.export({format:'der',type:'spki'});
  const server=Buffer.alloc(32,7),header=Buffer.alloc(32,8),nodeId='rebuild-'+country+'-fixture01',
    endpointHost=nodeId+'.mnebyvpn.site',prefix='10.73.'+(country==='fi'?'92':'93'),seed='a'.repeat(64),
    entitlementId='cccccccc-cccc-4ccc-8ccc-cccccccccccc',now=Date.now(),owner={entitlementId,revision:3,expiresAt:new Date(now+86400000)};
  const approval={schemaVersion:1,nodeId,endpointHost,endpointPort:51821,awgPool:prefix+'.0/24',
    nodePublicSha256:replacementSha(np),controllerPublicSha256:replacementSha(cp),serverPublicKeySha256:replacementSha(server),
    headerProtectionKeySha256:replacementSha(header),releaseSha256:'b'.repeat(64),externalClientProofSha256:'c'.repeat(64),
    publicationRevision:1,subscriberPublicationAllowed:true,signature:Buffer.alloc(64).toString('base64url')};
  const msg=replacementPublicationMessage(approval);approval.signature=sign(null,msg,controller.privateKey).toString('base64url');
  const raw={approval,expectedPublicationSha256:replacementSha(msg),controllerPublicSpki:cp.toString('base64url'),
    serverPublicKey:server.toString('base64'),headerProtectionKey:header.toString('base64'),identitySeedHex:seed};
  const c=verifyReplacementPublicationConfig(raw),identity=deriveReplacementSubscriptionIdentity(nodeId,entitlementId,seed);
  const unsigned:Omit<SignedAwgLease,'signature'>={nodeId,op:'grant',entitlementId,revision:2,peerPublicKey:identity.publicKey,
    clientIpv4:prefix+'.7',expiresAt:new Date(now+3600000).toISOString(),issuedAt:new Date(now).toISOString(),nonce:'d'.repeat(64)};
  const command={...unsigned,signature:sign(null,awgControllerPayload(unsigned),controller.privateKey).toString('base64url')};
  const hash=replacementSha(awgControllerPayload(command));
  const row={node_id:nodeId,endpoint_host:endpointHost,listen_port:51821,subnet_cidr:prefix+'.0/24',
    server_public_key:c.serverPublicKey,pool_state:'verified',enrollment_status:'enrolled',identity_public_spki:np.toString('base64url'),
    verified_at:new Date(now).toISOString(),release_state:'approved',release_sha256:c.releaseSha256,release_publication_enabled:false,
    publication_enabled:true,publication_revision:1,publication_sha256:c.publicationSha256,
    client_proof_sha256:c.externalClientProofSha256,header_sha256:c.headerProtectionKeySha256,allocation_state:'applied',
    allocation_revision:2,peer_public_key:identity.publicKey,client_ipv4:command.clientIpv4,expires_at:command.expiresAt,
    last_command_sha256:hash,outbox_state:'applied',billing_revision:'3',command_sha256:hash,node_receipt_sha256:'e'.repeat(64),
    signed_command:command};
  return {raw,c,identity,row,owner,now};
}
test('disabled default ignores invalid config; distinct signed publication required',()=>{
  const t=fixture();
  assert.deepEqual(replacementPublicationsFromEnv(undefined,'{invalid'),[]);
  assert.equal(replacementPublicationsFromEnv('yes',JSON.stringify([t.raw])).length,1);
  assert.throws(()=>replacementPublicationsFromEnv('yes',JSON.stringify([t.raw,t.raw])));
  for(const patch of [{headerProtectionKey:Buffer.alloc(32,9).toString('base64')},{expectedPublicationSha256:'f'.repeat(64)},
    {approval:{...t.raw.approval,subscriberPublicationAllowed:false}}])
    assert.throws(()=>verifyReplacementPublicationConfig({...t.raw,...patch}));
});
test('same bearer identity derives stable per-node peer, verified profile includes exact new endpoint',()=>{
  for(const country of ['fi','de'] as const){
    const t=fixture(country);
    assert.deepEqual(deriveReplacementSubscriptionIdentity(t.c.nodeId,t.owner.entitlementId,t.c.identitySeedHex),t.identity);
    const line=verifiedReplacementSubscriptionLine(t.c,t.owner,t.row,t.identity,t.now);
    assert.ok(line?.startsWith('amneziawg://'));
    const conf=Buffer.from(line!.split('#')[0].slice('amneziawg://'.length),'base64url').toString();
    assert.ok(conf.includes('Endpoint = '+t.c.endpointHost+':51821'));
    assert.ok(conf.includes('Address = '+t.row.client_ipv4+'/32'));
    assert.ok(conf.includes('PrivateKey = '+t.identity.privateKey));
    const other=deriveReplacementSubscriptionIdentity('rebuild-de-other123',t.owner.entitlementId,t.c.identitySeedHex);
    assert.notEqual(other.publicKey,t.identity.publicKey);
  }
});
test('staged/revoked/expired, wrong proof/key/port or unsigned receipt never renders',()=>{
  const t=fixture();
  for(const patch of [{publication_enabled:false},{release_state:'revoked'},{allocation_state:'staged'},{outbox_state:'claimed'},
    {billing_revision:'4'},{client_proof_sha256:'f'.repeat(64)},{listen_port:443},{node_receipt_sha256:null},
    {client_ipv4:t.c.prefix+'.253'},{signed_command:{...t.row.signed_command,signature:Buffer.alloc(64).toString('base64url')}},
    {expires_at:new Date(t.now-1000).toISOString()}])
    assert.equal(verifiedReplacementSubscriptionLine(t.c,t.owner,{...t.row,...patch},t.identity,t.now),null);
  assert.equal(verifiedReplacementSubscriptionLine(t.c,t.owner,t.row,{...t.identity,privateKey:t.c.headerProtectionKey},t.now),null);
});
test('SQL adapter passes exact existing bearer hash, node, owner revision and derived key; read-only function only',async()=>{
  const t=fixture(),calls:string[]=[];
  const db={async query(sql:string,args:unknown[]){calls.push(sql);
    assert.deepEqual(args,[t.c.nodeId,t.owner.entitlementId,'f'.repeat(64),t.identity.publicKey,t.owner.revision,t.owner.expiresAt]);
    return {rows:[{material:t.row}]};}} as unknown as Pick<Pool,'query'>;
  assert.ok(await loadReplacementSubscriptionLine(db,t.c,t.owner,'f'.repeat(64)));
  assert.equal(calls.length,1);assert.ok(calls[0].startsWith('SELECT public.awg_replacement_subscription_material'));
});
