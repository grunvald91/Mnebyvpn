/** New per-node Xray identity. A protected dedicated HMAC seed derives
 * stable UUIDs without importing old-host state or persisting plaintext bearer
 * secrets in Git. Snapshot only, no customer publication.
 */
import {createHash,createHmac,createPublicKey,sign,type KeyObject} from 'node:crypto';
const NODE=/^rebuild-(fi|de)-[a-z0-9]{4,16}$/;
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Pin={nodeId:string;countryCode:'FI'|'DE';privateReleaseSha256:string;controllerPublicSha256:string};
type SourceGrant={entitlementId:string;billingRevision:number;expiresAt:string};
type Source={revision:number;issuedAt:string;validUntil:string;grants:SourceGrant[]};
type Grant=SourceGrant&{credential:string};
export type ReplacementXraySnapshot=Omit<Source,'grants'>&{schemaVersion:1;nodeId:string;countryCode:'FI'|'DE';privateReleaseSha256:string;grants:Grant[];signature:string};
function require(ok:unknown):asserts ok{if(!ok)throw Error('Replacement Xray snapshot refused');}
function time(value:unknown):number{
 require(typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value);return Date.parse(value);
}
export function deriveReplacementXrayCredential(seed:Buffer,nodeId:string,entitlementId:string):string{
 require(Buffer.isBuffer(seed)&&seed.length===32&&NODE.test(nodeId)&&UUID.test(entitlementId));
 const raw=createHmac('sha256',seed).update(JSON.stringify(['MNEBYVPN_REPLACEMENT_XRAY_CREDENTIAL_V1',nodeId,entitlementId]),'utf8').digest().subarray(0,16);
 raw[6]=(raw[6]&15)|64;raw[8]=(raw[8]&63)|128;const hex=raw.toString('hex');return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}
export function replacementXraySnapshotTranscript(s:Omit<ReplacementXraySnapshot,'signature'>):Buffer{
 return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_XRAY_SNAPSHOT_V1',1,s.nodeId,s.countryCode,s.privateReleaseSha256,s.revision,s.issuedAt,s.validUntil,
 s.grants.map(g=>[g.entitlementId,g.billingRevision,g.credential,g.expiresAt])]),'utf8');
}
function check(pin:Pin,key:KeyObject){
 require(NODE.test(pin.nodeId)&&pin.nodeId.split('-')[1].toUpperCase()===pin.countryCode&&SHA.test(pin.privateReleaseSha256)&&SHA.test(pin.controllerPublicSha256)&&key.type==='private'&&key.asymmetricKeyType==='ed25519'&&
 createHash('sha256').update(createPublicKey(key).export({type:'spki',format:'der'})).digest('hex')===pin.controllerPublicSha256);
}
export function signReplacementXraySnapshot(pin:Pin,input:Source,key:KeyObject,seed:Buffer,now=Date.now()):ReplacementXraySnapshot{
 check(pin,key);require(Number.isSafeInteger(input.revision)&&input.revision>=1&&input.revision<=1_000_000_000&&Number.isSafeInteger(now));
 const start=time(input.issuedAt),end=time(input.validUntil);
 require(start<=now+15000&&now<=start+120000&&end>now&&end>start&&end<=start+120000&&Array.isArray(input.grants)&&input.grants.length<=2048);
 const ids=new Set<string>(),credentials=new Set<string>(),rows:Grant[]=[];
 for(const grant of input.grants){
  require(grant&&typeof grant==='object'&&!Array.isArray(grant)&&Object.keys(grant).sort().join(',')==='billingRevision,entitlementId,expiresAt'&&UUID.test(grant.entitlementId)&&
   Number.isSafeInteger(grant.billingRevision)&&grant.billingRevision>=1&&grant.billingRevision<=1_000_000_000&&time(grant.expiresAt)>start&&time(grant.expiresAt)<=start+100*86400000+1000);
  const credential=deriveReplacementXrayCredential(seed,pin.nodeId,grant.entitlementId);require(!ids.has(grant.entitlementId)&&!credentials.has(credential));
  ids.add(grant.entitlementId);credentials.add(credential);rows.push({...grant,credential});
 }
 rows.sort((a,b)=>a.entitlementId.localeCompare(b.entitlementId));
 const data={schemaVersion:1 as const,nodeId:pin.nodeId,countryCode:pin.countryCode,privateReleaseSha256:pin.privateReleaseSha256,revision:input.revision,issuedAt:input.issuedAt,validUntil:input.validUntil,grants:rows};
 return {...data,signature:sign(null,replacementXraySnapshotTranscript(data),key).toString('base64url')};
}
export async function buildReplacementXraySnapshot(db:{query:(sql:string,args:unknown[])=>Promise<{rows:{snapshot:unknown}[]}>},pin:Pin,key:KeyObject,seed:Buffer,now=Date.now()){
 check(pin,key);
 const res=await db.query('SELECT public.replacement_xray_snapshot_next($1,$2) AS snapshot',[pin.nodeId,pin.privateReleaseSha256]);
 const value=res.rows.length===1?res.rows[0]?.snapshot:null;
 require(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')==='grants,issuedAt,revision,validUntil');
 return signReplacementXraySnapshot(pin,value as Source,key,seed,now);
}
