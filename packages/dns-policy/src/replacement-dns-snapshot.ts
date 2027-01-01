/** Generic signed country snapshot for reviewed replacement nodes.
 * Existing FI/DE credentials remain unchanged; no token plaintext, issuance,
 * public ingress or customer publication.
 */
import {createHash,createPublicKey,sign,type KeyObject} from 'node:crypto';
const NODE=/^rebuild-(fi|de)-[a-z0-9]{4,16}$/;
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Grant={entitlementId:string;credentialRevision:number;tokenSha256:string;expiresAt:string;state:'ACTIVE'|'ACTIVE_TRIAL'|'REVOKED'};
type Input={revision:number;issuedAt:string;validUntil:string;grants:Grant[]};
export type ReplacementDnsSnapshot=Input&{schemaVersion:1;nodeId:string;countryCode:'FI'|'DE';signature:string};
type Pin={nodeId:string;countryCode:'FI'|'DE';controllerPublicSha256:string;privateReleaseSha256:string};
function require(ok:unknown):asserts ok{if(!ok)throw Error('Replacement DNS snapshot refused');}
function instant(v:unknown):number{
  require(typeof v==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)&&
    Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v);return Date.parse(v);
}
export function replacementDnsHostnameDigest(country:'FI'|'DE',host:string):string{
  require(country==='FI'||country==='DE');
  const match=(country==='FI'?/^([a-z0-9]{12})\.fi\.mnebyvpn\.site$/:/^([a-z0-9]{12})\.dns\.mnebyvpn\.site$/).exec(host);
  require(!!match);return createHash('sha256').update((country==='FI'?'MNEBYVPN_COUNTRY_DNS_V1\0FI\0':'')+match[1],'ascii').digest('hex');
}
export function replacementDnsSnapshotTranscript(s:Omit<ReplacementDnsSnapshot,'signature'>):Buffer{
  return Buffer.from(JSON.stringify(['MNEBYVPN_REGIONAL_DNS_SNAPSHOT_V1',s.nodeId,s.countryCode,s.revision,s.issuedAt,s.validUntil,
    s.grants.map(g=>[g.entitlementId,g.credentialRevision,g.tokenSha256,g.expiresAt,g.state])]),'utf8');
}
function checkPin(pin:Pin,key:KeyObject){
  require(NODE.test(pin.nodeId)&&pin.nodeId.split('-')[1].toUpperCase()===pin.countryCode&&
    SHA.test(pin.privateReleaseSha256)&&SHA.test(pin.controllerPublicSha256)&&key.type==='private'&&key.asymmetricKeyType==='ed25519'&&
    createHash('sha256').update(createPublicKey(key).export({format:'der',type:'spki'})).digest('hex')===pin.controllerPublicSha256);
}
export function signReplacementDnsSnapshot(pin:Pin,input:Input,key:KeyObject,now=Date.now()):ReplacementDnsSnapshot{
  checkPin(pin,key);
  require(Number.isSafeInteger(input.revision)&&input.revision>=1&&input.revision<=1_000_000_000&&Number.isSafeInteger(now));
  const issued=instant(input.issuedAt),end=instant(input.validUntil);
  require(now>=issued-15000&&now<=issued+120000&&end>issued&&end<=issued+120000&&end>now&&Array.isArray(input.grants)&&input.grants.length<=2048);
  for(const row of input.grants)require(row&&typeof row==='object'&&!Array.isArray(row)&&
    Object.keys(row).sort().join(',')===['entitlementId','credentialRevision','tokenSha256','expiresAt','state'].sort().join(',')&&
    UUID.test(row.entitlementId)&&Number.isSafeInteger(row.credentialRevision)&&row.credentialRevision>=1&&row.credentialRevision<=1_000_000_000&&
    SHA.test(row.tokenSha256)&&instant(row.expiresAt)<=issued+366*86400000&&['ACTIVE','ACTIVE_TRIAL','REVOKED'].includes(row.state));
  const rows=[...input.grants].sort((a,b)=>a.tokenSha256.localeCompare(b.tokenSha256)),ids=new Set<string>(),tokens=new Set<string>();
  for(const row of rows){require(!ids.has(row.entitlementId)&&!tokens.has(row.tokenSha256));ids.add(row.entitlementId);tokens.add(row.tokenSha256);}
  const data={schemaVersion:1 as const,nodeId:pin.nodeId,countryCode:pin.countryCode,revision:input.revision,
    issuedAt:input.issuedAt,validUntil:input.validUntil,grants:rows.map(g=>({...g}))};
  return {...data,signature:sign(null,replacementDnsSnapshotTranscript(data),key).toString('base64url')};
}
export async function buildReplacementDnsSnapshot(db:{query:(sql:string,args:unknown[])=>Promise<{rows:{snapshot:unknown}[]}>},
  pin:Pin,key:KeyObject,now=Date.now()):Promise<ReplacementDnsSnapshot>{
  checkPin(pin,key);
  const result=await db.query('SELECT public.replacement_dns_snapshot_next($1,$2) AS snapshot',[pin.nodeId,pin.privateReleaseSha256]);
  const raw=result.rows.length===1?result.rows[0].snapshot:undefined;
  require(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).sort().join(',')===['revision','issuedAt','validUntil','grants'].sort().join(','));
  return signReplacementDnsSnapshot(pin,raw as Input,key,now);
}
