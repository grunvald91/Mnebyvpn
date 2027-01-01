/** Replacement Xray publication is independent from private runtime. A member
 * needs current opaque subscription, signed node snapshot ACK and controller
 * member assertion. Raw per-node UUID is derived from a protected seed.
 */
import {createHash,createPublicKey,sign,verify,type KeyObject} from 'node:crypto';
import {deriveReplacementXrayCredential,replacementXraySnapshotTranscript,type ReplacementXraySnapshot} from './replacement-xray-snapshot.ts';
import {snapshotReceiptTranscript} from './replacement-private-snapshot-transport.ts';
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const NODE=/^rebuild-(fi|de)-[a-z0-9]{4,16}$/;
const PUBFIELDS=['schemaVersion','nodeId','endpointHost','wsPort','wsPath','realityPort','realityPublicKey','realityShortId','nodePublicSha256','controllerPublicSha256','privateReleaseSha256','externalProofSha256','subscriberPublicationAllowed','signature'];
const MEMBERFIELDS=['schemaVersion','nodeId','privateReleaseSha256','revision','snapshotSha256','validUntil','entitlementId','billingRevision','credentialSha256','expiresAt','signature'];
const RECEIPTFIELDS=['schemaVersion','nodeId','kind','privateReleaseSha256','revision','snapshotSha256','appliedAt','signature'];
type RecordObject=Record<string,unknown>;
type DB={query:(sql:string,args:unknown[])=>Promise<{rows:RecordObject[]}>};
function require(ok:unknown):asserts ok{if(!ok)throw Error('Replacement Xray publication refused');}
function exact(v:unknown,keys:string[]):RecordObject{require(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===keys.slice().sort().join(','));return v as RecordObject;}
function sha(raw:Buffer|string):string{return createHash('sha256').update(raw).digest('hex');}
function text(v:unknown,re:RegExp):string{require(typeof v==='string'&&re.test(v));return v;}
function sig(v:unknown):Buffer{const s=text(v,/^[A-Za-z0-9_-]{86}$/),raw=Buffer.from(s,'base64url');require(raw.length===64&&raw.toString('base64url')===s);return raw;}
function pub(v:unknown):KeyObject{
 const s=text(v,/^[A-Za-z0-9_-]{59}$/),raw=Buffer.from(s,'base64url');
 require(raw.length===44&&raw.toString('base64url')===s&&raw.subarray(0,12).equals(Buffer.from('302a300506032b6570032100','hex')));
 return createPublicKey({key:raw,format:'der',type:'spki'});
}
function instant(v:unknown):number{require(typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v);return Date.parse(v);}
export function xrayPublicationTranscript(v:unknown):Buffer{
 const r=exact(v,PUBFIELDS),nodeId=text(r.nodeId,NODE);
 require(r.schemaVersion===1&&r.endpointHost===nodeId+'.mnebyvpn.site'&&r.wsPort===8443&&r.wsPath==='/mnebyvpn-vpn/ws'&&r.realityPort===2053&&r.subscriberPublicationAllowed===true);
 const publicKey=text(r.realityPublicKey,/^[A-Za-z0-9_-]{43}$/);const raw=Buffer.from(publicKey,'base64url');require(raw.length===32&&raw.toString('base64url')===publicKey&&raw.some(x=>x!==0));
 const sid=text(r.realityShortId,/^[a-f0-9]{16}$/),hashes=['nodePublicSha256','controllerPublicSha256','privateReleaseSha256','externalProofSha256'].map(k=>text(r[k],SHA));
 require(hashes[0]!==hashes[1]);sig(r.signature);
 return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_XRAY_SUBSCRIPTION_PUBLICATION_V1',1,nodeId,r.endpointHost,8443,r.wsPath,2053,publicKey,sid,...hashes,true]),'ascii');
}
export function memberTranscript(r:RecordObject):Buffer{
 return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_XRAY_MEMBER_ACK_V1',1,r.nodeId,r.privateReleaseSha256,r.revision,r.snapshotSha256,r.validUntil,r.entitlementId,r.billingRevision,r.credentialSha256,r.expiresAt]),'ascii');
}
export async function recordAppliedXraySnapshot(db:DB,snapshot:ReplacementXraySnapshot,receipt:unknown,controller:KeyObject,nodePublicSpki:string,now=Date.now()):Promise<void>{
 const ack=exact(receipt,RECEIPTFIELDS),digest=sha(replacementXraySnapshotTranscript(snapshot));
 require(ack.schemaVersion===1&&ack.nodeId===snapshot.nodeId&&ack.kind==='xray'&&ack.privateReleaseSha256===snapshot.privateReleaseSha256&&ack.revision===snapshot.revision&&ack.snapshotSha256===digest&&
 Math.abs(now-instant(ack.appliedAt))<=30000&&instant(snapshot.validUntil)>now&&controller.type==='private'&&controller.asymmetricKeyType==='ed25519'&&
 verify(null,replacementXraySnapshotTranscript(snapshot),createPublicKey(controller),sig(snapshot.signature))&&verify(null,snapshotReceiptTranscript(ack),pub(nodePublicSpki),sig(ack.signature)));
 const members=snapshot.grants.map(g=>{
  const r={schemaVersion:1,nodeId:snapshot.nodeId,privateReleaseSha256:snapshot.privateReleaseSha256,revision:snapshot.revision,snapshotSha256:digest,
    validUntil:snapshot.validUntil,entitlementId:g.entitlementId,billingRevision:g.billingRevision,credentialSha256:sha(g.credential),expiresAt:g.expiresAt};
  return {...r,signature:sign(null,memberTranscript(r),controller).toString('base64url')};
 });
 const out=await db.query('SELECT public.replacement_xray_record_applied_snapshot($1,$2,$3,$4,$5::timestamptz,$6::jsonb,$7::jsonb) AS recorded',
 [snapshot.nodeId,snapshot.privateReleaseSha256,snapshot.revision,digest,snapshot.validUntil,JSON.stringify(ack),JSON.stringify(members)]);
 require(out.rows.length===1&&out.rows[0]?.recorded===true);
}
type Publication=Readonly<{nodeId:string;country:'FI'|'DE';endpointHost:string;realityPublicKey:string;realityShortId:string;nodePublicSha256:string;controllerPublicSpki:string;privateReleaseSha256:string;externalProofSha256:string;publicationSha256:string;seedHex:string}>;
const CHECKED=new WeakSet<object>();
export function verifyXrayPublicationConfig(v:unknown):Publication{
 const c=exact(v,['approval','expectedPublicationSha256','controllerPublicSpki','identitySeedHex']),r=exact(c.approval,PUBFIELDS),message=xrayPublicationTranscript(r);
 const controller=pub(c.controllerPublicSpki),seed=text(c.identitySeedHex,SHA);
 require(!/^0{64}$/.test(seed)&&sha(message)===text(c.expectedPublicationSha256,SHA)&&sha(controller.export({type:'spki',format:'der'}))===r.controllerPublicSha256&&verify(null,message,controller,sig(r.signature)));
 const nodeId=String(r.nodeId);
 const out=Object.freeze({nodeId,country:nodeId.split('-')[1].toUpperCase() as 'FI'|'DE',endpointHost:String(r.endpointHost),realityPublicKey:String(r.realityPublicKey),realityShortId:String(r.realityShortId),nodePublicSha256:String(r.nodePublicSha256),controllerPublicSpki:String(c.controllerPublicSpki),privateReleaseSha256:String(r.privateReleaseSha256),externalProofSha256:String(r.externalProofSha256),publicationSha256:sha(message),seedHex:seed});
 CHECKED.add(out);return out;
}
export function replacementXrayPublicationsFromEnv(enabled:string|undefined,raw:string|undefined):Publication[]{
 if(enabled!=='yes')return [];
 require(typeof raw==='string'&&Buffer.byteLength(raw)<=64000);const values=JSON.parse(raw);require(Array.isArray(values)&&values.length>=1&&values.length<=4);
 const out=values.map(verifyXrayPublicationConfig);require(new Set(out.map(x=>x.nodeId)).size===out.length);return out;
}
type Owner={entitlementId:string;revision:number;expiresAt:Date};
export function replacementXrayLines(c:Publication,owner:Owner,material:unknown,now=Date.now()):string[]{
 try{
  require(CHECKED.has(c)&&UUID.test(owner.entitlementId)&&Number.isSafeInteger(owner.revision)&&owner.revision>=1&&owner.expiresAt instanceof Date&&owner.expiresAt.getTime()>now);
  const m=exact(material,['nodePublicSpki','releaseSha256','publicationSha256','externalProofSha256','receipt','assertion']);
  const node=pub(m.nodePublicSpki),controller=pub(c.controllerPublicSpki);
  require(sha(node.export({type:'spki',format:'der'}))===c.nodePublicSha256&&m.releaseSha256===c.privateReleaseSha256&&m.publicationSha256===c.publicationSha256&&m.externalProofSha256===c.externalProofSha256);
  const ack=exact(m.receipt,RECEIPTFIELDS),member=exact(m.assertion,MEMBERFIELDS);
  const seed=Buffer.from(c.seedHex,'hex');let credential:string;try{credential=deriveReplacementXrayCredential(seed,c.nodeId,owner.entitlementId);}finally{seed.fill(0);}
  require(ack.schemaVersion===1&&ack.kind==='xray'&&ack.nodeId===c.nodeId&&ack.privateReleaseSha256===c.privateReleaseSha256&&
    Number.isSafeInteger(ack.revision)&&Number(ack.revision)>=1&&text(ack.snapshotSha256,SHA)&&instant(ack.appliedAt)<=now+30000&&
    verify(null,snapshotReceiptTranscript(ack),node,sig(ack.signature)));
  require(member.schemaVersion===1&&member.nodeId===c.nodeId&&member.privateReleaseSha256===c.privateReleaseSha256&&member.revision===ack.revision&&member.snapshotSha256===ack.snapshotSha256&&
    member.entitlementId===owner.entitlementId&&member.billingRevision===owner.revision&&member.credentialSha256===sha(credential)&&
    instant(member.validUntil)>now&&instant(member.validUntil)<=now+120000&&instant(member.expiresAt)>now&&instant(member.expiresAt)<=owner.expiresAt.getTime()+1000&&
    verify(null,memberTranscript(member),controller,sig(member.signature)));
  const label=c.country==='FI'?'🇫🇮 Финляндия (новый узел)':'🇩🇪 Германия (новый узел)';
  const ws=new URLSearchParams({encryption:'none',security:'tls',type:'ws',host:c.endpointHost,sni:c.endpointHost,path:'/mnebyvpn-vpn/ws'});
  const real=new URLSearchParams({encryption:'none',security:'reality',type:'tcp',flow:'xtls-rprx-vision',sni:'www.cloudflare.com',fp:'chrome',pbk:c.realityPublicKey,sid:c.realityShortId,spx:'/'});
  return ['vless://'+credential+'@'+c.endpointHost+':2053?'+real+'#'+encodeURIComponent(label+' REALITY'),'vless://'+credential+'@'+c.endpointHost+':8443?'+ws+'#'+encodeURIComponent(label+' WebSocket')];
 }catch{return [];}
}
export async function loadReplacementXrayLines(db:DB,c:Publication,owner:Owner,tokenSha256:string):Promise<string[]>{
 if(!CHECKED.has(c)||!UUID.test(owner.entitlementId)||!SHA.test(tokenSha256))return [];
 const seed=Buffer.from(c.seedHex,'hex');let credential:string;try{credential=deriveReplacementXrayCredential(seed,c.nodeId,owner.entitlementId);}finally{seed.fill(0);}
 const out=await db.query('SELECT public.replacement_xray_subscription_material($1,$2::uuid,$3,$4,$5) AS material',[c.nodeId,owner.entitlementId,tokenSha256,c.publicationSha256,sha(credential)]);
 return out.rows.length===1?replacementXrayLines(c,owner,out.rows[0]?.material):[];
}
