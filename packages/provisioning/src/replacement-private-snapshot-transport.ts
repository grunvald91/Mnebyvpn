/** Private signed snapshot transport; no public listener, route switch or
 * publication. Dedicated SSH identity and exact node receipt.
 */
import {spawnSync,type SpawnSyncReturns} from 'node:child_process';
import {createPublicKey,verify} from 'node:crypto';
import {assertVerifiedReplacementNode,verifyReplacementKnownHost,replacementSha,type VerifiedReplacementNode} from './awg-replacement-admission.ts';
import {protectedReplacementPath,readProtectedReplacementFile,replacementSyntheticSshArgs,type ReplacementSshFiles} from './awg-replacement-synthetic-delivery.ts';
import {replacementDnsSnapshotTranscript,type ReplacementDnsSnapshot} from '../../dns-policy/src/replacement-dns-snapshot.ts';
import {replacementXraySnapshotTranscript,type ReplacementXraySnapshot} from './replacement-xray-snapshot.ts';
type Review={schemaVersion:1;nodeId:string;stageHostname:string;sshPublic:string;sshSha256:string;allowedKinds:['dns','xray'];approvedForPrivateSnapshotDelivery:true;subscriberPublicationAllowed:false};
type Snapshot=ReplacementDnsSnapshot|ReplacementXraySnapshot;
type Runner=(exe:string,args:string[],options:{input?:string;encoding:'utf8';timeout:number;maxBuffer:number})=>Pick<SpawnSyncReturns<string>,'status'|'error'|'stdout'|'stderr'>;
const MAX=710000,SHA=/^[a-f0-9]{64}$/;
function require(ok:unknown):asserts ok{if(!ok)throw Error('Replacement private snapshot delivery refused');}
function sig(v:unknown):Buffer{
 require(typeof v==='string'&&/^[A-Za-z0-9_-]{86}$/.test(v));const b=Buffer.from(v,'base64url');require(b.length===64&&b.toString('base64url')===v);return b;
}
export function snapshotDeliveryReview(node:VerifiedReplacementNode,v:unknown,productionSshSha256?:string):Review{
 assertVerifiedReplacementNode(node);
 require(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='allowedKinds,approvedForPrivateSnapshotDelivery,nodeId,schemaVersion,sshPublic,sshSha256,stageHostname,subscriberPublicationAllowed');
 const r=v as Review;
 require(r.schemaVersion===1&&r.nodeId===node.nodeId&&r.stageHostname===node.endpointHost&&r.approvedForPrivateSnapshotDelivery===true&&
 r.subscriberPublicationAllowed===false&&Array.isArray(r.allowedKinds)&&r.allowedKinds.join(',')==='dns,xray'&&SHA.test(r.sshSha256)&&
 r.sshSha256!==node.enrollmentSshSha256&&r.sshSha256!==node.deliverySshSha256&&r.sshSha256!==productionSshSha256&&/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}$/.test(r.sshPublic));
 const blob=Buffer.from(r.sshPublic.split(' ')[1],'base64'),prefix=Buffer.from('0000000b7373682d6564323535313900000020','hex');
 require(blob.length===51&&blob.toString('base64')===r.sshPublic.split(' ')[1]&&blob.subarray(0,19).equals(prefix)&&replacementSha(blob)===r.sshSha256&&
 !blob.subarray(19).equals(Buffer.from(node.nodePublicSpki,'base64url').subarray(12))&&!blob.subarray(19).equals(Buffer.from(node.controllerPublicSpki,'base64url').subarray(12)));
 return r;
}
export function snapshotReceiptTranscript(r:Record<string,unknown>):Buffer{
 return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_PRIVATE_SNAPSHOT_RECEIPT_V1',1,r.nodeId,r.kind,r.privateReleaseSha256,r.revision,r.snapshotSha256,r.appliedAt]),'ascii');
}
export function deliverPrivateSnapshot(node:VerifiedReplacementNode,review:unknown,files:ReplacementSshFiles,kind:'dns'|'xray',
 releaseSha256:string,snapshot:Snapshot,{runner=spawnSync,read=readProtectedReplacementFile,now=Date.now,productionSshSha256}:
 {runner?:Runner;read?:(path:string,max:number)=>Buffer;now?:()=>number;productionSshSha256?:string}={}):{delivered:true;revision:number;receiptSha256:string;receipt:Record<string,unknown>;publicActivation:false}{
 const r=snapshotDeliveryReview(node,review,productionSshSha256);
 require(SHA.test(releaseSha256)&&snapshot.nodeId===node.nodeId&&snapshot.countryCode===node.country.toUpperCase()&&r.allowedKinds.includes(kind)&&
 Number.isSafeInteger(snapshot.revision)&&snapshot.revision>=1&&snapshot.revision<=1_000_000_000&&Date.parse(snapshot.validUntil)>now()&&Date.parse(snapshot.issuedAt)<=now()+15000);
 let transcript:Buffer;
 if(kind==='xray'){
  require('privateReleaseSha256' in snapshot&&snapshot.privateReleaseSha256===releaseSha256);
  transcript=replacementXraySnapshotTranscript(snapshot);
 }else{
  require(!('privateReleaseSha256' in snapshot));
  transcript=replacementDnsSnapshotTranscript(snapshot);
 }
 const ctl=createPublicKey({key:Buffer.from(node.controllerPublicSpki,'base64url'),format:'der',type:'spki'});
 require(verify(null,transcript,ctl,sig(snapshot.signature)));
 verifyReplacementKnownHost(node,read(files.knownHostsFile,4096).toString('ascii'));
 if(read===readProtectedReplacementFile)protectedReplacementPath(files.sshIdentityFile);
 const pub=runner('/usr/bin/ssh-keygen',['-y','-P','','-f',files.sshIdentityFile],{encoding:'utf8',timeout:8000,maxBuffer:2048});
 require(pub.status===0&&!pub.error&&pub.stdout.trim().split(' ').slice(0,2).join(' ')===r.sshPublic);
 const frame=JSON.stringify({schemaVersion:1,nodeId:node.nodeId,kind,privateReleaseSha256:releaseSha256,snapshot})+'\n';
 require(Buffer.byteLength(frame)<=MAX);
 const reply=runner('/usr/bin/ssh',replacementSyntheticSshArgs(node,files),{input:frame,encoding:'utf8',timeout:18000,maxBuffer:16384});
 require(reply.status===0&&!reply.error&&typeof reply.stdout==='string'&&reply.stdout.endsWith('\n')&&!reply.stdout.slice(0,-1).includes('\n'));
 const ack=JSON.parse(reply.stdout);
 require(ack&&typeof ack==='object'&&!Array.isArray(ack)&&Object.keys(ack).sort().join(',')==='appliedAt,kind,nodeId,privateReleaseSha256,revision,schemaVersion,signature,snapshotSha256'&&
 ack.schemaVersion===1&&ack.nodeId===node.nodeId&&ack.kind===kind&&ack.privateReleaseSha256===releaseSha256&&ack.revision===snapshot.revision&&
 ack.snapshotSha256===replacementSha(transcript)&&typeof ack.appliedAt==='string'&&Number.isFinite(Date.parse(ack.appliedAt))&&new Date(ack.appliedAt).toISOString()===ack.appliedAt&&Math.abs(now()-Date.parse(ack.appliedAt))<=30000);
 const publicKey=createPublicKey({key:Buffer.from(node.nodePublicSpki,'base64url'),format:'der',type:'spki'});
 const receipt=snapshotReceiptTranscript(ack);require(verify(null,receipt,publicKey,sig(ack.signature)));
 return {delivered:true,revision:snapshot.revision,receiptSha256:replacementSha(receipt),receipt:ack,publicActivation:false};
}
