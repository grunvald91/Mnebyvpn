import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign,randomUUID} from 'node:crypto';
import {sealProxySecret} from '../packages/web/src/telegram-proxy-bonus.ts';
import {replacementTelemtReleaseTranscript,replacementTelemtTransportDigest,reconcileReplacementTelemtOne} from '../packages/web/src/replacement-telemt-mirror.ts';
test('Private Telemt mirror reuses existing ciphertext and disables stale grant without publication',async()=>{
 const nodeId='rebuild-de-fixture172',controller=generateKeyPairSync('ed25519'),key='a'.repeat(64),secret='b'.repeat(32);
 const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
 const desc={nodeId,nodeHostKeySha256:'c'.repeat(64),socketPath:'/run/mneby-replacement-telemt/'+nodeId+'.sock'};
 const data={schemaVersion:1 as const,nodeId,stageHostname:nodeId+'.mnebyvpn.site',tlsDomain:'example.org',controllerPublicSha256:sha(controller.publicKey.export({type:'spki',format:'der'})),
 transportSha256:replacementTelemtTransportDigest(desc),reviewRevision:1,privateOnly:true as const,publicActivation:false as const};
 const body=replacementTelemtReleaseTranscript(data),release={...data,signature:sign(null,body,controller.privateKey).toString('base64url')},pin={nodeId,releaseSha256:sha(body),controllerPublicSha256:data.controllerPublicSha256};
 const entitlementId=randomUUID(),username='dns_'+sha(Buffer.from('mnebyvpn:mtproxy:entitlement:v1:'+entitlementId)).slice(0,24),expiresAt=new Date(Date.now()+3600000).toISOString();
 const claim={op:'grant',claimId:randomUUID(),entitlementId,username,secretBox:sealProxySecret(secret,key,entitlementId,username),expiresAt};
 let grants=0,disables=0,calls=0,ack=true;
 const admin={get:async()=>null,ensure:async(u:string,s:string,expiry:Date,force:boolean)=>{grants++;assert.equal(u,username);assert.equal(s,secret);assert.equal(expiry.toISOString(),expiresAt);assert.equal(force,true);return true;},
 disable:async(u:string)=>{disables++;assert.equal(u,username);return true;}};
 const db={query:async(sql:string,args:unknown[])=>{calls++;assert.equal(args[0],nodeId);assert.equal(args[1],pin.releaseSha256);return sql.includes('_claim(')?{rows:[{claim}]}:{rows:[{ack}]};}};
 assert.equal(await reconcileReplacementTelemtOne(db,admin,key,release,pin,controller.publicKey,desc),'mirrored');
 ack=false;assert.equal(await reconcileReplacementTelemtOne(db,admin,key,release,pin,controller.publicKey,desc),'retry');
 assert.equal(grants,2);assert.equal(disables,1);
 await assert.rejects(reconcileReplacementTelemtOne(db,admin,key,{...release,publicActivation:true},pin,controller.publicKey,desc));
 await assert.rejects(reconcileReplacementTelemtOne(db,admin,key,release,pin,controller.publicKey,{...desc,nodeHostKeySha256:'d'.repeat(64)}));
 assert.equal(calls,4);
});
