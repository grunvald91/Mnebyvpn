/** Distinct customer-delivery release, never a subscription publication gate.
 * The new replacement node's peerless runtime and synthetic transport are
 * insufficient to authorize a paid entitlement. Only a separately reviewed
 * external proof + independently signed release can enable this path.
 */
import {createPublicKey,verify,type KeyObject} from 'node:crypto';
import {assertVerifiedReplacementNode,replacementSha,type VerifiedReplacementNode,
  AwgReplacementError} from './awg-replacement-admission.ts';

const FIELDS=['schemaVersion','nodeId','endpointHost','endpointPort','awgPool','nodePublicSha256',
  'controllerPublicSha256','runtimeApprovalSha256','externalE2eProofSha256','productionSshPublic',
  'productionSshSha256','releaseRevision','maxLeaseSeconds','customerDeliveryApproved',
  'subscriberPublicationAllowed','signature'];
const SHA=/^[a-f0-9]{64}$/;
const VERIFIED=new WeakSet<object>();
const SSH_HEADER=Buffer.from('0000000b7373682d6564323535313900000020','hex');
function require(ok:unknown,reason='Replacement production release rejected'):asserts ok{
  if(!ok)throw new AwgReplacementError(reason);
}
function exact(v:unknown):Record<string,unknown>{
  require(v!==null&&typeof v==='object'&&!Array.isArray(v));
  const r=v as Record<string,unknown>;
  require(Object.keys(r).sort().join(',')===FIELDS.slice().sort().join(','));return r;
}
function hash(v:unknown):string{require(typeof v==='string'&&SHA.test(v));return v;}
function b64(v:unknown,n:number,url=false):Buffer{
  require(typeof v==='string'&&(url?/^[A-Za-z0-9_-]+$/:/^[A-Za-z0-9+/]+={0,2}$/).test(v));
  const encoding=url?'base64url':'base64',b=Buffer.from(v,encoding);
  require(b.length===n&&b.toString(encoding)===v);return b;
}
function productionBlob(v:unknown):Buffer{
  require(typeof v==='string'&&/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/.test(v));
  const b=b64(v.split(' ')[1],51);require(b.subarray(0,19).equals(SSH_HEADER));return b;
}

export function productionReleaseMessage(value:unknown):Buffer{
  const r=exact(value);
  require(r.schemaVersion===1&&typeof r.nodeId==='string'&&/^rebuild-(fi|de)-[a-z0-9]{4,16}$/.test(r.nodeId)&&
    r.endpointHost===r.nodeId+'.mnebyvpn.site'&&r.endpointPort===51821&&
    typeof r.awgPool==='string'&&/^10\.73\.(?:0|[1-9][0-9]{0,2})\.0\/24$/.test(r.awgPool)&&
    Number(r.awgPool.split('.')[2])<=255&&Number(r.awgPool.split('.')[2])!==91&&
    Number.isSafeInteger(r.releaseRevision)&&Number(r.releaseRevision)>=1&&Number(r.releaseRevision)<=1_000_000_000&&
    r.maxLeaseSeconds===604800&&r.customerDeliveryApproved===true&&r.subscriberPublicationAllowed===false);
  const ssh=productionBlob(r.productionSshPublic);
  require(replacementSha(ssh)===hash(r.productionSshSha256));
  const identities=[r.nodePublicSha256,r.controllerPublicSha256,r.runtimeApprovalSha256,r.externalE2eProofSha256].map(hash);
  require(identities[0]!==identities[1]);
  b64(r.signature,64,true);
  return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_AWG_CUSTOMER_DELIVERY_V1',1,r.nodeId,
    r.endpointHost,r.endpointPort,r.awgPool,...identities,r.productionSshSha256,
    r.releaseRevision,r.maxLeaseSeconds,true,false]),'ascii');
}

export type VerifiedReplacementRelease=Readonly<{
  node:VerifiedReplacementNode;releaseRevision:number;releaseSha256:string;externalE2eProofSha256:string;
  productionSshSha256:string;maxLeaseSeconds:604800;subscriberPublicationAllowed:false;
}>;

/** The expectedProof and expectedRelease digest come from the independently
 * reviewed release record, not from the supplied signed object itself. */
export function verifyReplacementProductionRelease(node:VerifiedReplacementNode,value:unknown,
  expectedProof:string,expectedRelease:string):VerifiedReplacementRelease{
  assertVerifiedReplacementNode(node);
  const r=exact(value),message=productionReleaseMessage(r);
  const nodeRaw=Buffer.from(node.nodePublicSpki,'base64url'),controllerRaw=Buffer.from(node.controllerPublicSpki,'base64url');
  const blob=productionBlob(r.productionSshPublic),productionHash=hash(r.productionSshSha256);
  require(r.nodeId===node.nodeId&&r.endpointHost===node.endpointHost&&r.endpointPort===node.endpointPort&&
    r.awgPool===node.awgPool&&r.nodePublicSha256===replacementSha(nodeRaw)&&
    r.controllerPublicSha256===replacementSha(controllerRaw)&&r.runtimeApprovalSha256===node.approvalSha256&&
    r.externalE2eProofSha256===hash(expectedProof)&&replacementSha(message)===hash(expectedRelease)&&
    productionHash!==node.deliverySshSha256&&productionHash!==node.enrollmentSshSha256&&
    !blob.subarray(19).equals(nodeRaw.subarray(12))&&!blob.subarray(19).equals(controllerRaw.subarray(12)));
  const signer=createPublicKey({key:controllerRaw,format:'der',type:'spki'});
  require(verify(null,message,signer,b64(r.signature,64,true)));
  const release:VerifiedReplacementRelease=Object.freeze({node,releaseRevision:Number(r.releaseRevision),
    releaseSha256:replacementSha(message),externalE2eProofSha256:hash(expectedProof),productionSshSha256:productionHash,
    maxLeaseSeconds:604800,subscriberPublicationAllowed:false});
  VERIFIED.add(release);
  return release;
}
export function assertVerifiedReplacementRelease(r:VerifiedReplacementRelease):void{
  require(VERIFIED.has(r),'Unverified replacement customer-delivery release');
}
export function assertReleaseSigner(r:VerifiedReplacementRelease,key:KeyObject):void{
  assertVerifiedReplacementRelease(r);
  require(key?.type==='private'&&key.asymmetricKeyType==='ed25519'&&
    createPublicKey(key).export({format:'der',type:'spki'}).toString('base64url')===r.node.controllerPublicSpki);
}

export function verifyProductionSshIdentity(r:VerifiedReplacementRelease,publicOutput:string):void{
  assertVerifiedReplacementRelease(r);
  require(typeof publicOutput==='string'&&/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [^\r\n]*)?\n$/.test(publicOutput));
  const b=productionBlob(publicOutput.trimEnd().split(' ').slice(0,2).join(' '));
  require(replacementSha(b)===r.productionSshSha256);
}
