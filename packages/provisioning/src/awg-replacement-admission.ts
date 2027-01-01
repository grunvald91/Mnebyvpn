/**
 * Reviewed replacement AWG node identity, pool and transport contract.
 * This module deliberately cannot authorize production subscriber delivery:
 * the current Nodekit replacement runtime admits only a synthetic identity.
 * Legacy FI217 allocator/delivery and release flags remain unchanged.
 */
import {createHash,createPublicKey,verify,type KeyObject} from 'node:crypto';
import {isIPv4,BlockList} from 'node:net';

const NODE=/^rebuild-(fi|de)-[a-z0-9]{4,16}$/;
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SSH_HEADER=Buffer.from('0000000b7373682d6564323535313900000020','hex');
const SPKI_HEADER=Buffer.from('302a300506032b6570032100','hex');
const BINS=['amneziawg-go','awg','awg-quick'];
const APPROVAL=['schemaVersion','nodeId','endpointHost','nodePublicSha256','controllerPublicSha256',
  'configSha256','serverPublicKeySha256','sourceBinarySha256','awgPool','egressInterface','approvalRevision','signature'];
const REVIEW=['schemaVersion','nodeId','country','endpointHost','endpointPort','sshIpv4','awgPool',
  'nodePublicSpki','controllerPublicSpki','serverPublicKey','hostKeyFingerprint',
  'enrollmentSshSha256','deliverySshPublic','deliverySshSha256','syntheticEntitlementId',
  'syntheticPeerPublicKey','syntheticPeerSha256','reviewedMaterialSha256','reviewedBinaryHashes','runtimeApproval',
  'approvedForSyntheticDelivery','subscriberPublicationAllowed'];
const VERIFIED=new WeakSet<object>();
export class AwgReplacementError extends Error {}
function require(ok:unknown,reason='Replacement node review rejected'):asserts ok{
  if(!ok)throw new AwgReplacementError(reason);
}
function exact(v:unknown,fields:string[]):Record<string,unknown>{
  require(v!==null&&typeof v==='object'&&!Array.isArray(v));
  const record=v as Record<string,unknown>;
  require(Object.keys(record).sort().join(',')===fields.slice().sort().join(','));
  return record;
}
function text(v:unknown,re:RegExp):string{
  require(typeof v==='string'&&re.test(v));return v;
}
export function replacementSha(data:Uint8Array|string):string{
  return createHash('sha256').update(data).digest('hex');
}
function base64(v:unknown,len:number,url=false):Buffer{
  const str=text(v,url?/^[A-Za-z0-9_-]+$/:/^[A-Za-z0-9+/]+={0,2}$/);
  const encoding=url?'base64url':'base64';
  const raw=Buffer.from(str,encoding);
  require(raw.length===len&&raw.toString(encoding)===str);
  return raw;
}
function spki(v:unknown):{raw:Buffer;key:KeyObject}{
  const raw=base64(v,44,true);
  require(raw.subarray(0,12).equals(SPKI_HEADER));
  const key=createPublicKey({key:raw,format:'der',type:'spki'});
  require(key.asymmetricKeyType==='ed25519');
  return {raw,key};
}
function sshBlob(v:unknown):Buffer{
  const str=text(v,/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/);
  const blob=base64(str.split(' ')[1],51);
  require(blob.subarray(0,19).equals(SSH_HEADER));
  return blob;
}
export function replacementPoolPrefix(value:unknown):string{
  const pool=text(value,/^10\.73\.(?:0|[1-9][0-9]{0,2})\.0\/24$/);
  const octet=Number(pool.split('.')[2]);
  require(octet<=255&&octet!==91,'Replacement pool overlaps legacy or is invalid');
  return '10.73.'+octet;
}
function publicAddress(v:unknown):string{
  require(typeof v==='string'&&isIPv4(v));
  const blocked=new BlockList();
  const ranges:[string,number][]=[['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],
    ['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],
    ['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],
    ['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]];
  for(const [ip,bits] of ranges)blocked.addSubnet(ip,bits,'ipv4');
  for(const ip of ['188.120.254.223','89.125.90.101','217.11.167.91'])blocked.addAddress(ip,'ipv4');
  require(!blocked.check(v,'ipv4'),'Replacement address not public');
  return v;
}
function hashMap(v:unknown):Record<string,string>{
  const r=exact(v,BINS);
  return Object.fromEntries(BINS.map(k=>[k,text(r[k],SHA)]));
}
export function replacementRuntimeMessage(v:unknown):Buffer{
  const a=exact(v,APPROVAL);
  const nodeId=text(a.nodeId,NODE);
  require(a.schemaVersion===1&&a.endpointHost===nodeId+'.mnebyvpn.site'&&
    Number.isSafeInteger(a.approvalRevision)&&Number(a.approvalRevision)>=1&&Number(a.approvalRevision)<=1_000_000_000);
  const node=text(a.nodePublicSha256,SHA),controller=text(a.controllerPublicSha256,SHA);
  require(node!==controller);
  const config=text(a.configSha256,SHA),server=text(a.serverPublicKeySha256,SHA);
  const hashes=hashMap(a.sourceBinarySha256);
  replacementPoolPrefix(a.awgPool);
  const iface=text(a.egressInterface,/^[A-Za-z0-9][A-Za-z0-9_.-]{0,14}$/);
  require(!['lo','awg0'].includes(iface));
  base64(a.signature,64,true);
  return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_AWG_RUNTIME_V1',1,nodeId,a.endpointHost,
    node,controller,config,server,BINS.map(k=>hashes[k]),a.awgPool,iface,a.approvalRevision]),'ascii');
}

export type VerifiedReplacementNode=Readonly<{
  nodeId:string;country:'fi'|'de';endpointHost:string;endpointPort:51821;sshIpv4:string;
  awgPool:string;prefix:string;nodePublicSpki:string;controllerPublicSpki:string;
  serverPublicKey:string;hostKeyFingerprint:string;deliverySshSha256:string;
  syntheticEntitlementId:string;syntheticPeerPublicKey:string;syntheticIpv4:string;
  approvalSha256:string;subscriberPublicationAllowed:false;
}>;

/** The review object is assembled only from independently approved Git target,
 * enrollment and synthetic delivery records plus node-attested runtime material.
 * The signature domain and exact byte order match infra Nodekit's verifier.
 */
export function verifyReplacementNode(review:unknown):VerifiedReplacementNode{
  const r=exact(review,REVIEW);
  const nodeId=text(r.nodeId,NODE);
  const country=nodeId.split('-')[1] as 'fi'|'de';
  require(r.schemaVersion===1&&r.country===country&&r.endpointHost===nodeId+'.mnebyvpn.site'&&
    r.endpointPort===51821&&r.approvedForSyntheticDelivery===true&&r.subscriberPublicationAllowed===false);
  const prefix=replacementPoolPrefix(r.awgPool);
  const node=spki(r.nodePublicSpki),controller=spki(r.controllerPublicSpki);
  require(!node.raw.equals(controller.raw));
  const server=base64(r.serverPublicKey,32);
  const peer=base64(r.syntheticPeerPublicKey,32);
  require(server.some(x=>x!==0)&&peer.some(x=>x!==0)&&!server.equals(peer)&&
    replacementSha(peer)===text(r.syntheticPeerSha256,SHA));
  const delivery=sshBlob(r.deliverySshPublic);
  const deliveryHash=text(r.deliverySshSha256,SHA);
  require(replacementSha(delivery)===deliveryHash&&deliveryHash!==text(r.enrollmentSshSha256,SHA)&&
    !delivery.subarray(19).equals(node.raw.subarray(12))&&!delivery.subarray(19).equals(controller.raw.subarray(12)));
  const approval=exact(r.runtimeApproval,APPROVAL);
  const message=replacementRuntimeMessage(approval);
  const independentlyReviewed=hashMap(r.reviewedBinaryHashes);
  const signedHashes=hashMap(approval.sourceBinarySha256);
  const approvalSha256=replacementSha(message);
  require(approval.approvalRevision===1&&approvalSha256===text(r.reviewedMaterialSha256,SHA)&&
    approval.nodeId===nodeId&&approval.endpointHost===r.endpointHost&&approval.awgPool===r.awgPool&&
    approval.nodePublicSha256===replacementSha(node.raw)&&approval.controllerPublicSha256===replacementSha(controller.raw)&&
    approval.serverPublicKeySha256===replacementSha(server)&&BINS.every(k=>signedHashes[k]===independentlyReviewed[k])&&
    verify(null,message,controller.key,base64(approval.signature,64,true)));
  const result:VerifiedReplacementNode=Object.freeze({
    nodeId,country,endpointHost:nodeId+'.mnebyvpn.site',endpointPort:51821,
    sshIpv4:publicAddress(r.sshIpv4),awgPool:prefix+'.0/24',prefix,
    nodePublicSpki:node.raw.toString('base64url'),controllerPublicSpki:controller.raw.toString('base64url'),
    serverPublicKey:server.toString('base64'),hostKeyFingerprint:text(r.hostKeyFingerprint,/^SHA256:[A-Za-z0-9+/]{43}$/),
    deliverySshSha256:deliveryHash,syntheticEntitlementId:text(r.syntheticEntitlementId,UUID),
    syntheticPeerPublicKey:peer.toString('base64'),syntheticIpv4:prefix+'.253',
    approvalSha256,subscriberPublicationAllowed:false,
  });
  VERIFIED.add(result);
  return result;
}
export function assertVerifiedReplacementNode(node:VerifiedReplacementNode):void{
  require(VERIFIED.has(node),'Unverified replacement object');
}
export function assertReplacementPoolRow(node:VerifiedReplacementNode,row:unknown,now:Date):void{
  assertVerifiedReplacementNode(node);
  require(row!==null&&typeof row==='object'&&!Array.isArray(row));
  const p=row as Record<string,unknown>;
  require(p.node_id===node.nodeId&&p.endpoint_host===node.endpointHost&&p.listen_port===node.endpointPort&&
    p.subnet_cidr===node.awgPool&&p.server_public_key===node.serverPublicKey&&p.state==='verified'&&
    p.status==='enrolled'&&p.identity_public_spki===node.nodePublicSpki&&
    now instanceof Date&&Number.isFinite(now.getTime())&&p.verified_at instanceof Date&&
    Number.isFinite(p.verified_at.getTime())&&p.verified_at.getTime()<=now.getTime()+30000,
    'Enrollment or pool differs from reviewed identity');
}

/** Non-mutating plan only. No customer eligibility or publication is implied.
 * Addresses .1/.253 and network/broadcast are reserved; reject foreign or
 * malformed assigned addresses rather than ignoring inconsistent inventory.
 */
export function planReplacementAddress(node:VerifiedReplacementNode,used:unknown):{
  candidateIpv4:string;staged:false;subscriberPublicationAllowed:false;
}{
  assertVerifiedReplacementNode(node);
  require(Array.isArray(used)&&used.length<=252);
  const addresses=new Set<string>();
  for(const item of used){
    require(typeof item==='string'&&item.startsWith(node.prefix+'.'));
    const octet=item.slice(node.prefix.length+1),n=Number(octet);
    require(/^[1-9][0-9]{0,2}$/.test(octet)&&String(n)===octet&&n>=2&&n<=254&&n!==253&&!addresses.has(item),
      'Invalid existing pool allocation');
    addresses.add(item);
  }
  for(let n=2;n<=254;n++){
    if(n===253)continue;
    const candidateIpv4=node.prefix+'.'+n;
    if(!addresses.has(candidateIpv4))return {candidateIpv4,staged:false,subscriberPublicationAllowed:false};
  }
  throw new AwgReplacementError('Replacement pool exhausted');
}

export function verifyReplacementKnownHost(node:VerifiedReplacementNode,raw:string):void{
  assertVerifiedReplacementNode(node);
  require(typeof raw==='string'&&raw.endsWith('\n')&&!raw.slice(0,-1).includes('\n'));
  const parts=raw.slice(0,-1).split(' ');
  require(parts.length===3&&parts[0]===node.endpointHost&&parts[1]==='ssh-ed25519');
  const blob=sshBlob(parts.slice(1).join(' '));
  require('SHA256:'+createHash('sha256').update(blob).digest('base64').replace(/=+$/,'')===node.hostKeyFingerprint);
}
export function verifyReplacementSshIdentity(node:VerifiedReplacementNode,publicOutput:string):void{
  assertVerifiedReplacementNode(node);
  require(typeof publicOutput==='string'&&/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]*)?\n$/.test(publicOutput));
  const blob=sshBlob(publicOutput.trimEnd().split(' ').slice(0,2).join(' '));
  require(replacementSha(blob)===node.deliverySshSha256);
}
