/** Read-only replacement AWG entry on the EXISTING opaque subscription.
 * Separate signed publication approval, exact bearer DB check, applied ACK,
 * no grants/keys minted during GET, no changes to legacy FI/DE profiles.
 */
import {createHmac,createPrivateKey,createPublicKey,verify,type KeyObject} from 'node:crypto';
import type {Pool} from 'pg';
import {replacementPoolPrefix,replacementSha,AwgReplacementError} from './awg-replacement-admission.ts';
import {awgControllerPayload,normalizeAwgBillingRevision,type SignedAwgLease} from './awg-controller-grants.ts';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{64}$/;
const PKCS8=Buffer.from('302e020100300506032b656e04220420','hex');
const SPKI=Buffer.from('302a300506032b656e032100','hex');
const EDSPKI=Buffer.from('302a300506032b6570032100','hex');
const FIELDS=['schemaVersion','nodeId','endpointHost','endpointPort','awgPool','nodePublicSha256','controllerPublicSha256',
  'serverPublicKeySha256','headerProtectionKeySha256','releaseSha256','externalClientProofSha256',
  'publicationRevision','subscriberPublicationAllowed','signature'];
const CHECKED=new WeakSet<object>();
function require(ok:unknown,reason='Replacement publication refused'):asserts ok{if(!ok)throw new AwgReplacementError(reason);}
function exact(v:unknown,fields:string[]):Record<string,unknown>{
  require(v!==null&&typeof v==='object'&&!Array.isArray(v));
  const r=v as Record<string,unknown>;require(Object.keys(r).sort().join(',')===fields.slice().sort().join(','));return r;
}
function text(v:unknown,re:RegExp):string{require(typeof v==='string'&&re.test(v));return v;}
function b64(v:unknown,n:number,url=false):Buffer{
  const s=text(v,url?/^[A-Za-z0-9_-]+$/:/^[A-Za-z0-9+/]+={0,2}$/),e=url?'base64url':'base64';
  const b=Buffer.from(s,e);require(b.length===n&&b.toString(e)===s);return b;
}
function secret(v:unknown):Buffer{const b=b64(v,32);require(b.some(x=>x!==0));return b;}
function pub(v:unknown):KeyObject{const b=b64(v,44,true);require(b.subarray(0,12).equals(EDSPKI));
  const k=createPublicKey({key:b,format:'der',type:'spki'});require(k.asymmetricKeyType==='ed25519');return k;}
export function replacementPublicationMessage(v:unknown):Buffer{
  const r=exact(v,FIELDS),node=text(r.nodeId,/^rebuild-(fi|de)-[a-z0-9]{4,16}$/);
  require(r.schemaVersion===1&&r.endpointHost===node+'.mnebyvpn.site'&&r.endpointPort===51821&&
    Number.isSafeInteger(r.publicationRevision)&&Number(r.publicationRevision)>=1&&Number(r.publicationRevision)<=1_000_000_000&&r.subscriberPublicationAllowed===true);
  replacementPoolPrefix(r.awgPool);
  const hashes=['nodePublicSha256','controllerPublicSha256','serverPublicKeySha256','headerProtectionKeySha256',
    'releaseSha256','externalClientProofSha256'].map(k=>text(r[k],SHA));
  require(hashes[0]!==hashes[1]);b64(r.signature,64,true);
  return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_AWG_SUBSCRIPTION_PUBLICATION_V1',1,node,r.endpointHost,
    r.endpointPort,r.awgPool,...hashes,r.publicationRevision,true]),'ascii');
}
export type ReplacementPublication=Readonly<{nodeId:string;country:'FI'|'DE';endpointHost:string;endpointPort:51821;
  prefix:string;awgPool:string;nodePublicSha256:string;controllerPublicSpki:string;serverPublicKey:string;
  headerProtectionKey:string;headerProtectionKeySha256:string;releaseSha256:string;externalClientProofSha256:string;
  publicationRevision:number;publicationSha256:string;identitySeedHex:string;}>;
/** This config must be delivered independently to the trusted website; no
 * private controller key, node private key or customer key is accepted. */
export function verifyReplacementPublicationConfig(v:unknown):ReplacementPublication{
  const r=exact(v,['approval','expectedPublicationSha256','controllerPublicSpki','serverPublicKey','headerProtectionKey','identitySeedHex']);
  const a=exact(r.approval,FIELDS),msg=replacementPublicationMessage(a);
  const controller=pub(r.controllerPublicSpki),server=secret(r.serverPublicKey),header=secret(r.headerProtectionKey);
  const seed=text(r.identitySeedHex,SHA);require(!/^0{64}$/.test(seed));
  require(replacementSha(msg)===text(r.expectedPublicationSha256,SHA)&&
    replacementSha(Buffer.from(String(r.controllerPublicSpki),'base64url'))===a.controllerPublicSha256&&
    replacementSha(server)===a.serverPublicKeySha256&&replacementSha(header)===a.headerProtectionKeySha256&&
    verify(null,msg,controller,b64(a.signature,64,true)));
  const nodeId=String(a.nodeId);
  const out:ReplacementPublication=Object.freeze({nodeId,country:nodeId.split('-')[1]==='fi'?'FI':'DE',
    endpointHost:String(a.endpointHost),endpointPort:51821,prefix:replacementPoolPrefix(a.awgPool),awgPool:String(a.awgPool),
    nodePublicSha256:String(a.nodePublicSha256),controllerPublicSpki:String(r.controllerPublicSpki),serverPublicKey:server.toString('base64'),
    headerProtectionKey:header.toString('base64'),headerProtectionKeySha256:String(a.headerProtectionKeySha256),
    releaseSha256:String(a.releaseSha256),externalClientProofSha256:String(a.externalClientProofSha256),
    publicationRevision:Number(a.publicationRevision),publicationSha256:replacementSha(msg),identitySeedHex:seed});
  CHECKED.add(out);return out;
}
/** Disabled is explicit and does not even parse the environment secret. */
export function replacementPublicationsFromEnv(enabled:string|undefined,raw:string|undefined):ReplacementPublication[]{
  if(enabled!=='yes')return [];
  require(typeof raw==='string'&&Buffer.byteLength(raw)<=64000);
  const items=JSON.parse(raw);require(Array.isArray(items)&&items.length>=1&&items.length<=4);
  const configs=items.map(verifyReplacementPublicationConfig);
  require(new Set(configs.map(c=>c.nodeId)).size===configs.length);
  return configs;
}
export function deriveReplacementSubscriptionIdentity(nodeId:string,entitlementId:string,rootSeed:string){
  text(nodeId,/^rebuild-(fi|de)-[a-z0-9]{4,16}$/);text(entitlementId,UUID);text(rootSeed,SHA);
  require(!/^0{64}$/.test(rootSeed));
  const seed=Buffer.from(rootSeed,'hex');
  const raw=createHmac('sha256',seed).update('MNEBYVPN_REPLACEMENT_AWG_INCY_SUB_V1\0','utf8')
    .update(nodeId,'ascii').update('\0','ascii').update(entitlementId,'ascii').digest();
  seed.fill(0);
  const key=createPrivateKey({key:Buffer.concat([PKCS8,raw]),format:'der',type:'pkcs8'});
  const der=createPublicKey(key).export({format:'der',type:'spki'});
  require(der.length===SPKI.length+32&&der.subarray(0,SPKI.length).equals(SPKI));
  const privateKey=raw.toString('base64');raw.fill(0);
  return {privateKey,publicKey:der.subarray(SPKI.length).toString('base64')};
}
type Owner={entitlementId:string;revision:number;expiresAt:Date};
function checked(c:ReplacementPublication):void{require(CHECKED.has(c));}
function date(v:unknown):number{
  require(typeof v==='string'&&Number.isFinite(Date.parse(v)));return Date.parse(v);
}
function render(c:ReplacementPublication,ip:string,privateKey:string):string{
  const address=Number(ip.slice(c.prefix.length+1));
  require(ip===c.prefix+'.'+address&&address>=2&&address<=254&&address!==253&&Number.isInteger(address));
  return ['[Interface]','Address = '+ip+'/32','PrivateKey = '+privateKey,'MTU = 1280','Jc = 0','Jmin = 0','Jmax = 0',
    'S1 = 16','S2 = 16','S3 = 16','S4 = 16','H1 = 1','H2 = 2','H3 = 3','H4 = 4',
    'HeaderProtectionKey = '+c.headerProtectionKey,'RandomTrailers = on','DisableCookies = off','','[Peer]',
    'PublicKey = '+c.serverPublicKey,'Endpoint = '+c.endpointHost+':51821','AllowedIPs = 0.0.0.0/0','PersistentKeepalive = 10',''].join('\n');
}
export function verifiedReplacementSubscriptionLine(c:ReplacementPublication,owner:Owner,row:unknown,
  identity:{privateKey:string;publicKey:string},now=Date.now()):string|null{
  try{
    checked(c);require(UUID.test(owner.entitlementId)&&normalizeAwgBillingRevision(owner.revision)===owner.revision&&
      owner.expiresAt instanceof Date&&owner.expiresAt.getTime()>now&&Number.isFinite(now)&&row&&typeof row==='object');
    const r=row as Record<string,unknown>,cmd=r.signed_command as SignedAwgLease;
    const expectedIdentity=deriveReplacementSubscriptionIdentity(c.nodeId,owner.entitlementId,c.identitySeedHex);
    require(identity.publicKey===expectedIdentity.publicKey&&identity.privateKey===expectedIdentity.privateKey&&
      r.node_id===c.nodeId&&r.endpoint_host===c.endpointHost&&r.listen_port===c.endpointPort&&r.subnet_cidr===c.awgPool&&
      r.server_public_key===c.serverPublicKey&&r.pool_state==='verified'&&r.enrollment_status==='enrolled'&&
      replacementSha(b64(r.identity_public_spki,44,true))===c.nodePublicSha256&&date(r.verified_at)<=now+30000&&
      r.release_state==='approved'&&r.release_sha256===c.releaseSha256&&r.release_publication_enabled===false&&
      r.publication_enabled===true&&r.publication_revision===c.publicationRevision&&r.publication_sha256===c.publicationSha256&&
      r.client_proof_sha256===c.externalClientProofSha256&&r.header_sha256===c.headerProtectionKeySha256&&
      r.allocation_state==='applied'&&r.outbox_state==='applied'&&r.peer_public_key===identity.publicKey&&
      normalizeAwgBillingRevision(r.billing_revision)===owner.revision&&SHA.test(String(r.command_sha256))&&
      r.command_sha256===r.last_command_sha256&&SHA.test(String(r.node_receipt_sha256))&&
      cmd&&cmd.nodeId===c.nodeId&&cmd.op==='grant'&&cmd.entitlementId===owner.entitlementId&&cmd.revision===r.allocation_revision&&
      cmd.peerPublicKey===identity.publicKey&&cmd.clientIpv4===r.client_ipv4&&date(cmd.expiresAt)===date(r.expires_at)&&
      date(r.expires_at)>now&&date(r.expires_at)<=owner.expiresAt.getTime()+1000&&
      replacementSha(awgControllerPayload(cmd))===r.command_sha256&&
      verify(null,awgControllerPayload(cmd),pub(c.controllerPublicSpki),b64(cmd.signature,64,true)));
    const conf=render(c,String(r.client_ipv4),identity.privateKey);
    const label=c.country==='FI'?'🇫🇮 Финляндия (новый узел)':'🇩🇪 Германия (новый узел)';
    return 'amneziawg://'+Buffer.from(conf,'utf8').toString('base64url')+'#'+encodeURIComponent(label);
  }catch{return null;}
}
export async function loadReplacementSubscriptionLine(db:Pick<Pool,'query'>,c:ReplacementPublication,owner:Owner,tokenSha256:string):Promise<string|null>{
  checked(c);
  if(!UUID.test(owner.entitlementId)||!SHA.test(tokenSha256)||normalizeAwgBillingRevision(owner.revision)!==owner.revision||
    !(owner.expiresAt instanceof Date)||!Number.isFinite(owner.expiresAt.getTime()))return null;
  const identity=deriveReplacementSubscriptionIdentity(c.nodeId,owner.entitlementId,c.identitySeedHex);
  const result=await db.query<{material:unknown}>('SELECT public.awg_replacement_subscription_material($1,$2::uuid,$3,$4,$5,$6) AS material LIMIT 2',
    [c.nodeId,owner.entitlementId,tokenSha256,identity.publicKey,owner.revision,owner.expiresAt]);
  if(result.rows.length!==1)return null;
  return verifiedReplacementSubscriptionLine(c,owner,result.rows[0].material,identity);
}
