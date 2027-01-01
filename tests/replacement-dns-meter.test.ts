import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,randomUUID} from 'node:crypto';
import {signReplacementMeterRequest,handleReplacementMeterRequest,verifyReplacementMeterDecision,type MeterRequest} from '../packages/dns-policy/src/replacement-dns-meter-rpc.ts';
test('replacement metering binds release, enrolled node, country, controller and decision',async()=>{
  const node=generateKeyPairSync('ed25519'), controller=generateKeyPairSync('ed25519');
  const pin=(key:typeof node.publicKey)=>{const raw=key.export({type:'spki',format:'der'});return {spki:raw.toString('base64url'),sha256:createHash('sha256').update(raw).digest('hex')};};
  const now=Date.now();
  for(const country of ['FI','DE'] as const){
    const r:MeterRequest={version:1,nodeId:'rebuild-'+country.toLowerCase()+'-meter01',countryCode:country,releaseSha256:'b'.repeat(64),
      op:'reserve',requestId:randomUUID(),tokenSha256:'d'.repeat(64),issuedAt:new Date(now).toISOString(),nonce:'a'.repeat(64)};
    const n={...pin(node.publicKey),nodeId:r.nodeId,countryCode:country,releaseSha256:r.releaseSha256,controllerSha256:pin(controller.publicKey).sha256};
    let calls=0;
    const db={query:async(sql:string,args:unknown[])=>{calls++;assert.ok(sql.includes('replacement_dns_meter_verified_apply'));assert.deepEqual(args,[r.nodeId,country,r.releaseSha256,r.op,r.requestId,r.tokenSha256,n.sha256,r.nonce,r.issuedAt]);return {rows:[{result:'RESERVED'}]};}};
    const wire=signReplacementMeterRequest(r,node.privateKey,now);
    const result=await handleReplacementMeterRequest(wire,n,controller.privateKey,db,()=>now);
    assert.equal(verifyReplacementMeterDecision(result,r,pin(controller.publicKey),now).result,'RESERVED');
    await assert.rejects(handleReplacementMeterRequest(wire,{...n,releaseSha256:'c'.repeat(64)},controller.privateKey,db,()=>now));
    await assert.rejects(handleReplacementMeterRequest({...wire,tokenSha256:'e'.repeat(64)},n,controller.privateKey,db,()=>now));
    await assert.rejects(handleReplacementMeterRequest(wire,n,node.privateKey,db,()=>now));
    await assert.rejects(handleReplacementMeterRequest(wire,n,controller.privateKey,db,()=>now+16000));
    assert.equal(calls,1);
    assert.throws(()=>verifyReplacementMeterDecision(result,{...r,requestId:randomUUID()},pin(controller.publicKey),now));
  }
});
