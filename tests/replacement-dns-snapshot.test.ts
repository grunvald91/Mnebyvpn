import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,verify} from 'node:crypto';
import {signReplacementDnsSnapshot,buildReplacementDnsSnapshot,replacementDnsSnapshotTranscript,replacementDnsHostnameDigest}
  from '../packages/dns-policy/src/replacement-dns-snapshot.ts';
test('replacement FI/DE preserve existing bearer digest and sign exact country/node with trial mode',async()=>{
  for(const country of ['FI','DE'] as const){
    const key=generateKeyPairSync('ed25519'),raw=key.publicKey.export({format:'der',type:'spki'}),now=Date.now();
    const pin={nodeId:'rebuild-'+country.toLowerCase()+'-fixture01',countryCode:country,
      controllerPublicSha256:createHash('sha256').update(raw).digest('hex'),privateReleaseSha256:'a'.repeat(64)};
    const host='abc123def456.'+(country==='FI'?'fi':'dns')+'.mnebyvpn.site';
    const digest=replacementDnsHostnameDigest(country,host);
    assert.equal(digest,createHash('sha256').update((country==='FI'?'MNEBYVPN_COUNTRY_DNS_V1\0FI\0':'')+'abc123def456','ascii').digest('hex'));
    const input={revision:1,issuedAt:new Date(now).toISOString(),validUntil:new Date(now+90000).toISOString(),grants:[
      {entitlementId:'cccccccc-cccc-4ccc-8ccc-cccccccccccc',credentialRevision:1,tokenSha256:digest,
        expiresAt:new Date(now+86400000).toISOString(),state:'ACTIVE_TRIAL' as const}]};
    const result=signReplacementDnsSnapshot(pin,input,key.privateKey,now);
    assert.ok(verify(null,replacementDnsSnapshotTranscript(result),key.publicKey,Buffer.from(result.signature,'base64url')));
    const built=await buildReplacementDnsSnapshot({query:async(sql,args)=>{assert.ok(sql.includes('replacement_dns_snapshot_next'));
      assert.deepEqual(args,[pin.nodeId,pin.privateReleaseSha256]);return {rows:[{snapshot:input}]};}},pin,key.privateKey,now);
    assert.deepEqual(built,result);
    assert.throws(()=>signReplacementDnsSnapshot({...pin,countryCode:country==='FI'?'DE':'FI'},input,key.privateKey,now));
    assert.throws(()=>signReplacementDnsSnapshot(pin,{...input,grants:[...input.grants,...input.grants]},key.privateKey,now));
    assert.throws(()=>signReplacementDnsSnapshot(pin,{...input,validUntil:new Date(now-1).toISOString()},key.privateKey,now));
  }
});
