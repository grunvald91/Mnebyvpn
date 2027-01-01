/** Private mirror: preserve canonical encrypted legacy credential and expiry,
 * but never modify canonical source rows, routes or subscriber publication.
 */
import {createHash,verify,createPublicKey,type KeyObject} from 'node:crypto';
import {lstat} from 'node:fs/promises';
import {dirname} from 'node:path';
import {openProxySecret} from './telegram-proxy-bonus.ts';
import {TelemtAdminClient,validateProxyProvisionConfig,type TelemtAdministrator} from './telegram-proxy-provisioning.ts';
import {createTelemtUnixTransport} from './telegram-proxy-unix-transport.ts';
const NODE=/^rebuild-(fi|de)-[a-z0-9]{4,16}$/;
const HEX=/^[a-f0-9]{64}$/;
const USER=/^dns_[a-f0-9]{24}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Release={schemaVersion:1;nodeId:string;stageHostname:string;tlsDomain:string;controllerPublicSha256:string;transportSha256:string;reviewRevision:number;privateOnly:true;publicActivation:false;signature:string};
type Pin={nodeId:string;releaseSha256:string;controllerPublicSha256:string};
type Descriptor={nodeId:string;nodeHostKeySha256:string;socketPath:string};
type Claim={op:'grant'|'revoke';claimId:string;entitlementId:string;username:string;secretBox:string|null;expiresAt:string|null};
type DB={query:(sql:string,args:unknown[])=>Promise<{rows:Record<string,unknown>[]}>};
function require(ok:unknown):asserts ok{if(!ok)throw Error('Private replacement Telemt refused');}
function sha(raw:Buffer){return createHash('sha256').update(raw).digest('hex');}
export function replacementTelemtReleaseTranscript(r:Omit<Release,'signature'>):Buffer{
 return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_TELEMT_PRIVATE_V1',r.schemaVersion,r.nodeId,r.stageHostname,r.tlsDomain,
 r.controllerPublicSha256,r.transportSha256,r.reviewRevision,r.privateOnly,r.publicActivation]),'utf8');
}
export function replacementTelemtTransportDigest(d:Descriptor):string{
 require(NODE.test(d.nodeId)&&HEX.test(d.nodeHostKeySha256)&&d.socketPath==='/run/mneby-replacement-telemt/'+d.nodeId+'.sock');
 return sha(Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_TELEMT_TRANSPORT_V1',1,d.nodeId,d.nodeHostKeySha256,d.socketPath]),'utf8'));
}
export function verifyReplacementTelemtRelease(raw:unknown,pin:Pin,controller:KeyObject,desc:Descriptor):Release{
 require(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).sort().join(',')==='controllerPublicSha256,nodeId,privateOnly,publicActivation,reviewRevision,schemaVersion,signature,stageHostname,tlsDomain,transportSha256');
 const r=raw as Release;
 require(r.schemaVersion===1&&NODE.test(r.nodeId)&&r.nodeId===pin.nodeId&&desc.nodeId===pin.nodeId&&r.stageHostname===r.nodeId+'.mnebyvpn.site'&&
 r.privateOnly===true&&r.publicActivation===false&&Number.isSafeInteger(r.reviewRevision)&&r.reviewRevision>=1&&r.reviewRevision<=1_000_000_000&&
 HEX.test(pin.releaseSha256)&&r.controllerPublicSha256===pin.controllerPublicSha256&&HEX.test(pin.controllerPublicSha256)&&
 controller.type==='public'&&controller.asymmetricKeyType==='ed25519'&&sha(controller.export({type:'spki',format:'der'}))===pin.controllerPublicSha256&&
 r.transportSha256===replacementTelemtTransportDigest(desc)&&sha(replacementTelemtReleaseTranscript(r))===pin.releaseSha256);
 validateProxyProvisionConfig('a'.repeat(64),r.tlsDomain);
 require(typeof r.signature==='string'&&/^[A-Za-z0-9_-]{86}$/.test(r.signature));
 const sig=Buffer.from(r.signature,'base64url');
 require(sig.length===64&&sig.toString('base64url')===r.signature&&verify(null,replacementTelemtReleaseTranscript(r),controller,sig));
 return r;
}
function validatedClaim(raw:unknown):Claim|null{
 if(raw===null)return null;
 require(raw&&typeof raw==='object'&&!Array.isArray(raw)&&Object.keys(raw).sort().join(',')==='claimId,entitlementId,expiresAt,op,secretBox,username');
 const c=raw as Claim;
 require(UUID.test(c.claimId)&&UUID.test(c.entitlementId)&&USER.test(c.username)&&c.username==='dns_'+createHash('sha256').update('mnebyvpn:mtproxy:entitlement:v1:'+c.entitlementId.toLowerCase()).digest('hex').slice(0,24));
 require(c.op==='grant'?typeof c.secretBox==='string'&&c.secretBox.length<=512&&typeof c.expiresAt==='string'&&Number.isFinite(Date.parse(c.expiresAt))&&new Date(c.expiresAt).toISOString()===c.expiresAt:
 c.op==='revoke'&&c.secretBox===null&&c.expiresAt===null);
 return c;
}
/** One claimed private mirror operation. On stale billing ack, immediately
 * disable any just-created user. Never publish, never create a fresh secret.
 */
export async function reconcileReplacementTelemtOne(db:DB,admin:TelemtAdministrator,key:string,release:unknown,pin:Pin,controller:KeyObject,desc:Descriptor):Promise<'idle'|'mirrored'|'revoked'|'retry'>{
 const reviewed=verifyReplacementTelemtRelease(release,pin,controller,desc);
 validateProxyProvisionConfig(key,reviewed.tlsDomain);
 const r=await db.query('SELECT public.replacement_telemt_claim($1,$2) AS claim',[pin.nodeId,pin.releaseSha256]);
 require(r.rows.length===1);
 const claim=validatedClaim(r.rows[0]?.claim);
 if(claim===null)return 'idle';
 if(claim.op==='revoke'){
  if(!await admin.disable(claim.username))return 'retry';
  const ack=await db.query('SELECT public.replacement_telemt_ack($1,$2,$3::uuid,true) AS ack',[pin.nodeId,pin.releaseSha256,claim.claimId]);
  return ack.rows.length===1&&ack.rows[0]?.ack===true?'revoked':'retry';
 }
 let confirmed=false;
 try{
  const secret=openProxySecret(claim.secretBox!,key,claim.entitlementId,claim.username);
  const expiry=new Date(claim.expiresAt!);
  if(expiry.getTime()<=Date.now()||!await admin.ensure(claim.username,secret,expiry,true))return 'retry';
  const ack=await db.query('SELECT public.replacement_telemt_ack($1,$2,$3::uuid,true) AS ack',[pin.nodeId,pin.releaseSha256,claim.claimId]);
  confirmed=ack.rows.length===1&&ack.rows[0]?.ack===true;
  return confirmed?'mirrored':'retry';
 }finally{
  if(!confirmed){try{await admin.disable(claim.username);}catch{/* durable pending claim is retried */}}
 }
}
/** Actual existing pinned transport, only independently reviewed local UDS.
 * External SSH tunnel establishment remains a separately approved step.
 */
export async function makeReplacementTelemtAdmin(release:unknown,pin:Pin,controller:KeyObject,desc:Descriptor,auth:string):Promise<TelemtAdministrator>{
 verifyReplacementTelemtRelease(release,pin,controller,desc);
 const parent=await lstat(dirname(desc.socketPath)),socket=await lstat(desc.socketPath);
 require(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.geteuid?.()&&!(parent.mode&0o077)&&
 socket.isSocket()&&socket.uid===process.geteuid?.()&&!(socket.mode&0o077));
 return new TelemtAdminClient('http://127.0.0.1:9096/',auth,createTelemtUnixTransport(desc.socketPath));
}
