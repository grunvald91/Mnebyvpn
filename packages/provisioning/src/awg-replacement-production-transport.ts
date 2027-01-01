/** Dedicated per-node production outbox delivery through release-bound forced
 * SSH. No fallback to old hosts or synthetic key; ACK never publishes users. */
import {spawnSync,type SpawnSyncReturns} from 'node:child_process';
import type {Pool} from 'pg';
import type {KeyObject} from 'node:crypto';
import type {NodeAwgReceipt} from './awg-controller-outbox.ts';
import {verifyReplacementKnownHost,AwgReplacementError} from './awg-replacement-admission.ts';
import {assertReleaseSigner,verifyProductionSshIdentity,type VerifiedReplacementRelease} from './awg-replacement-production-release.ts';
import {protectedReplacementPath,readProtectedReplacementFile,replacementSyntheticSshArgs,type ReplacementSshFiles}
  from './awg-replacement-synthetic-delivery.ts';
import {claimReplacementCustomerCommand,signProductionDeliveryFrame,verifyProductionReceipt,acknowledgeReplacementCustomerCommand}
  from './awg-replacement-production-outbox.ts';
const MAX=16384;
const PREFLIGHT='MNEBYVPN_REPLACEMENT_AWG_CUSTOMER_PREFLIGHT_V1\n';
type Runner=(exe:string,args:string[],options:{input?:string;encoding:'utf8';timeout:number;maxBuffer:number})=>
  Pick<SpawnSyncReturns<string>,'status'|'error'|'stdout'|'stderr'>;
function require(ok:unknown,reason='Replacement production transport refused'):asserts ok{
  if(!ok)throw new AwgReplacementError(reason);
}
function decode(out:string,fields:string[]):Record<string,unknown>{
  require(typeof out==='string'&&Buffer.byteLength(out)<=MAX&&out.endsWith('\n')&&!out.slice(0,-1).includes('\n'));
  const r=JSON.parse(out);
  require(r&&typeof r==='object'&&!Array.isArray(r)&&Object.keys(r).sort().join(',')===fields.slice().sort().join(','));
  return r;
}
export async function deliverNextReplacementCustomerCommand(db:Pick<Pool,'connect'>,r:VerifiedReplacementRelease,
  files:ReplacementSshFiles,signer:KeyObject,{runner=spawnSync,read=readProtectedReplacementFile,now=()=>new Date()}:
  {runner?:Runner;read?:(path:string,max:number)=>Buffer;now?:()=>Date}={}):Promise<
  {status:'idle'}|{status:'acknowledged';published:false;outboxId:string}>{
  assertReleaseSigner(r,signer);
  const args=replacementSyntheticSshArgs(r.node,files); // same hardened route; separate pinned key below
  verifyReplacementKnownHost(r.node,read(files.knownHostsFile,4096).toString('ascii'));
  if(read===readProtectedReplacementFile)protectedReplacementPath(files.sshIdentityFile);
  const pub=runner('/usr/bin/ssh-keygen',['-y','-P','','-f',files.sshIdentityFile],{encoding:'utf8',timeout:8000,maxBuffer:2048});
  require(pub.status===0&&!pub.error);
  verifyProductionSshIdentity(r,pub.stdout);
  const send=(input:string)=>{
    const res=runner('/usr/bin/ssh',args,{input,encoding:'utf8',timeout:18000,maxBuffer:MAX});
    require(res.status===0&&!res.error);return res.stdout;
  };
  // Verify remote release before claiming the 40-second one-use outbox command.
  const pre=decode(send(PREFLIGHT),['node_id','customer_delivery_channel','release_sha256','release_revision','active','published']);
  require(pre.node_id===r.node.nodeId&&pre.customer_delivery_channel===true&&pre.release_sha256===r.releaseSha256&&
    pre.release_revision===r.releaseRevision&&pre.active===true&&pre.published===false);
  const claimed=await claimReplacementCustomerCommand(db,r,signer,now());
  if(!claimed)return {status:'idle'};
  const frame=JSON.stringify(signProductionDeliveryFrame(r,claimed.command,signer))+'\n';
  require(Buffer.byteLength(frame)<=8192);
  const result=decode(send(frame),['node_id','applied','active_peers','node_receipt','published']);
  require(result.node_id===r.node.nodeId&&result.applied===true&&result.published===false&&
    Number.isSafeInteger(result.active_peers)&&Number(result.active_peers)>=0&&Number(result.active_peers)<=512&&
    (claimed.command.op==='revoke'||Number(result.active_peers)>0));
  const receipt=result.node_receipt as NodeAwgReceipt;
  verifyProductionReceipt(r,claimed.command,receipt,now());
  await acknowledgeReplacementCustomerCommand(db,r,claimed,receipt,signer,now());
  return {status:'acknowledged',published:false,outboxId:claimed.outboxId};
}
