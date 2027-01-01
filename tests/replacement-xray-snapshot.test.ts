import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,verify,randomUUID} from 'node:crypto';
import {deriveReplacementXrayCredential,signReplacementXraySnapshot,buildReplacementXraySnapshot,replacementXraySnapshotTranscript} from '../packages/provisioning/src/replacement-xray-snapshot.ts';
test('stable per-node Xray UUID and exact signed short-lived snapshot',async()=>{
 const k=generateKeyPairSync('ed25519'),now=Date.now(),seed=Buffer.alloc(32,7),eid=randomUUID(),nodeId='rebuild-fi-fixture173';
 const pin={nodeId,countryCode:'FI' as const,privateReleaseSha256:'a'.repeat(64),controllerPublicSha256:createHash('sha256').update(k.publicKey.export({type:'spki',format:'der'})).digest('hex')};
 const input={revision:1,issuedAt:new Date(now).toISOString(),validUntil:new Date(now+90000).toISOString(),grants:[{entitlementId:eid,billingRevision:1,expiresAt:new Date(now+3600000).toISOString()}]};
 const out=signReplacementXraySnapshot(pin,input,k.privateKey,seed,now);
 assert.ok(verify(null,replacementXraySnapshotTranscript(out),k.publicKey,Buffer.from(out.signature,'base64url')));
 assert.equal(out.grants[0].credential,deriveReplacementXrayCredential(seed,nodeId,eid));
 assert.notEqual(out.grants[0].credential,deriveReplacementXrayCredential(seed,'rebuild-de-fixture173',eid));
 assert.equal(signReplacementXraySnapshot(pin,{...input,revision:2},k.privateKey,seed,now).grants[0].credential,out.grants[0].credential);
 assert.throws(()=>signReplacementXraySnapshot(pin,{...input,grants:[...input.grants,...input.grants]},k.privateKey,seed,now));
 assert.throws(()=>signReplacementXraySnapshot(pin,{...input,validUntil:new Date(now-1).toISOString()},k.privateKey,seed,now));
 assert.deepEqual(await buildReplacementXraySnapshot({query:async(sql,args)=>{assert.ok(sql.includes('replacement_xray_snapshot_next'));assert.deepEqual(args,[nodeId,pin.privateReleaseSha256]);return {rows:[{snapshot:input}]};}},pin,k.privateKey,seed,now),out);
});
