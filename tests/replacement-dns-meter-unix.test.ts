import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,randomUUID} from 'node:crypto';
import {parseReplacementMeterFrame,replacementMeterHandler} from '../packages/dns-policy/src/replacement-dns-meter-unix.ts';
import {signReplacementMeterRequest,verifyReplacementMeterDecision,type MeterRequest} from '../packages/dns-policy/src/replacement-dns-meter-rpc.ts';
test('bounded canonical private frame handler refuses malformed or duplicated fields',async()=>{
 const node=generateKeyPairSync('ed25519'),controller=generateKeyPairSync('ed25519'),now=Date.now();
 const keyPin=(key:typeof node.publicKey)=>{const raw=key.export({type:'spki',format:'der'});return {spki:raw.toString('base64url'),sha256:createHash('sha256').update(raw).digest('hex')};};
 const request:MeterRequest={version:1,nodeId:'rebuild-de-meter01',countryCode:'DE',releaseSha256:'a'.repeat(64),op:'reserve',requestId:randomUUID(),tokenSha256:'b'.repeat(64),issuedAt:new Date(now).toISOString(),nonce:'c'.repeat(64)};
 const pin={...keyPin(node.publicKey),nodeId:request.nodeId,countryCode:request.countryCode,releaseSha256:request.releaseSha256,controllerSha256:keyPin(controller.publicKey).sha256};
 let calls=0;
 const handle=replacementMeterHandler(pin,controller.privateKey,{query:async()=>{calls++;return {rows:[{result:'RESERVED'}]};}},()=>now);
 const wire=JSON.stringify(signReplacementMeterRequest(request,node.privateKey,now));
 const reply=await handle(Buffer.from(wire));assert.equal(reply.at(-1),10);
 assert.equal(verifyReplacementMeterDecision(JSON.parse(reply.toString()),request,keyPin(controller.publicKey),now).result,'RESERVED');
 for(const malformed of [Buffer.from(' '+wire),Buffer.from(wire.replace('"version":1,','"version":1,"version":1,')),Buffer.alloc(4097),Buffer.from(wire+'\n'),Buffer.from([255])]){
   assert.throws(()=>parseReplacementMeterFrame(malformed));await assert.rejects(handle(malformed));
 }
 assert.equal(calls,1);
});
