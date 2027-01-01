/** One explicit synthetic-only signed delivery over the reviewed replacement's
 * forced SSH command. No customer allocation, outbox mutation or publish path.
 */
import {createPublicKey,randomBytes,sign,verify,type KeyObject} from 'node:crypto';
import {spawnSync,type SpawnSyncReturns} from 'node:child_process';
import {constants,lstatSync,fstatSync,openSync,readSync,closeSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import type {Pool} from 'pg';
import {awgControllerPayload,type SignedAwgLease} from './awg-controller-grants.ts';
import {nodeAwgReceiptPayload,type NodeAwgReceipt} from './awg-controller-outbox.ts';
import {assertVerifiedReplacementNode,replacementSha,verifyReplacementKnownHost,
  verifyReplacementSshIdentity,type VerifiedReplacementNode,AwgReplacementError} from './awg-replacement-admission.ts';

const PREFLIGHT='MNEBYVPN_REPLACEMENT_AWG_DELIVERY_PREFLIGHT_V1\n';
const MAX=16384;
const HASH=/^[a-f0-9]{64}$/;
const SIG=/^[A-Za-z0-9_-]{86}$/;
function require(ok:unknown,reason='Replacement synthetic delivery refused'):asserts ok{
  if(!ok)throw new AwgReplacementError(reason);
}
function record(raw:unknown,fields:string[]):Record<string,unknown>{
  require(raw!==null&&typeof raw==='object'&&!Array.isArray(raw));
  const obj=raw as Record<string,unknown>;
  require(Object.keys(obj).sort().join(',')===fields.slice().sort().join(','));
  return obj;
}
function nowDate(now:Date):number{
  require(now instanceof Date&&Number.isFinite(now.getTime()));return now.getTime();
}
function signature(raw:unknown):Buffer{
  require(typeof raw==='string'&&SIG.test(raw));
  const bytes=Buffer.from(raw,'base64url');
  require(bytes.length===64&&bytes.toString('base64url')===raw);
  return bytes;
}
function decode(out:string):unknown{
  require(typeof out==='string'&&Buffer.byteLength(out)<=MAX&&out.endsWith('\n')&&!out.slice(0,-1).includes('\n'));
  return JSON.parse(out);
}
function lexicalPath(path:string):void{
  require(typeof path==='string'&&path.startsWith('/')&&resolve(path)===path&&
    path.length<=1024&&!/[\r\n\u0000]/.test(path));
}
export function protectedReplacementPath(path:string):string{
  lexicalPath(path);
  for(let parent=dirname(path);;parent=dirname(parent)){
    const st=lstatSync(parent);
    require(st.isDirectory()&&!st.isSymbolicLink()&&st.uid===0&&(st.mode&0o022)===0);
    if(parent==='/')break;
  }
  const st=lstatSync(path);
  require(st.isFile()&&!st.isSymbolicLink()&&st.uid===0&&(st.mode&0o077)===0);
  return path;
}
export function readProtectedReplacementFile(path:string,maximum:number):Buffer{
  protectedReplacementPath(path);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    require(st.isFile()&&st.uid===0&&(st.mode&0o077)===0&&st.nlink===1&&st.size>=1&&st.size<=maximum);
    const data=Buffer.alloc(st.size+1);
    require(readSync(fd,data,0,data.length,0)===st.size);
    return data.subarray(0,st.size);
  }finally{closeSync(fd);}
}
export type ReplacementSshFiles={sshIdentityFile:string;knownHostsFile:string};
export function replacementSyntheticSshArgs(node:VerifiedReplacementNode,files:ReplacementSshFiles):string[]{
  assertVerifiedReplacementNode(node);
  lexicalPath(files.sshIdentityFile);lexicalPath(files.knownHostsFile);
  return ['-F','/dev/null','-T','-o','BatchMode=yes','-o','IdentitiesOnly=yes',
    '-o','PasswordAuthentication=no','-o','KbdInteractiveAuthentication=no','-o','StrictHostKeyChecking=yes',
    '-o','HostKeyAlgorithms=ssh-ed25519','-o','UserKnownHostsFile='+files.knownHostsFile,
    '-o','GlobalKnownHostsFile=/dev/null','-o','UpdateHostKeys=no','-o','HostKeyAlias='+node.endpointHost,
    '-o','HostName='+node.sshIpv4,'-o','ForwardAgent=no','-o','ClearAllForwardings=yes',
    '-o','ControlMaster=no','-o','ProxyCommand=none','-o','LogLevel=ERROR','-o','ConnectTimeout=8',
    '-i',files.sshIdentityFile,'root@'+node.endpointHost,'false'];
}
function checkSigner(node:VerifiedReplacementNode,signer:KeyObject,
  op:'grant'|'revoke',revision:number,now:Date):number{
  assertVerifiedReplacementNode(node);
  require(signer?.type==='private'&&signer.asymmetricKeyType==='ed25519'&&
    createPublicKey(signer).export({format:'der',type:'spki'}).toString('base64url')===node.controllerPublicSpki);
  require((op==='grant'||op==='revoke')&&Number.isSafeInteger(revision)&&revision>=1&&revision<=1_000_000_000);
  return nowDate(now);
}
export function signReplacementSyntheticLease(node:VerifiedReplacementNode,signer:KeyObject,
  op:'grant'|'revoke',revision:number,now:Date):SignedAwgLease{
  const current=checkSigner(node,signer,op,revision,now);
  const unsigned:Omit<SignedAwgLease,'signature'>={nodeId:node.nodeId,op,
    entitlementId:node.syntheticEntitlementId,revision,peerPublicKey:node.syntheticPeerPublicKey,
    clientIpv4:node.syntheticIpv4,expiresAt:op==='grant'?new Date(current+120000).toISOString():null,
    issuedAt:now.toISOString(),nonce:randomBytes(32).toString('hex')};
  return {...unsigned,signature:sign(null,awgControllerPayload(unsigned),signer).toString('base64url')};
}
export function verifyReplacementSyntheticReceipt(node:VerifiedReplacementNode,output:string,
  command:SignedAwgLease,now:Date):NodeAwgReceipt{
  assertVerifiedReplacementNode(node);
  require(command.nodeId===node.nodeId&&command.entitlementId===node.syntheticEntitlementId&&
    command.peerPublicKey===node.syntheticPeerPublicKey&&command.clientIpv4===node.syntheticIpv4&&
    (command.op==='grant'||command.op==='revoke'));
  const result=record(decode(output),['node_id','applied','active_peers','node_receipt','published']);
  require(result.node_id===node.nodeId&&result.applied===true&&result.published===false&&
    result.active_peers===(command.op==='grant'?1:0));
  const r=record(result.node_receipt,['nodeId','op','entitlementId','revision','commandSha256','appliedAt','nonce','signature']);
  require(r.nodeId===command.nodeId&&r.op===command.op&&r.entitlementId===command.entitlementId&&r.revision===command.revision&&
    r.commandSha256===replacementSha(awgControllerPayload(command))&&typeof r.nonce==='string'&&HASH.test(r.nonce)&&
    typeof r.appliedAt==='string'&&Number.isFinite(Date.parse(r.appliedAt))&&new Date(r.appliedAt).toISOString()===r.appliedAt&&
    Math.abs(nowDate(now)-Date.parse(r.appliedAt))<=180000&&Date.parse(r.appliedAt)>=Date.parse(command.issuedAt)-30000);
  const publicKey=createPublicKey({key:Buffer.from(node.nodePublicSpki,'base64url'),format:'der',type:'spki'});
  const receipt=r as unknown as NodeAwgReceipt;
  require(verify(null,nodeAwgReceiptPayload(receipt),publicKey,signature(receipt.signature)));
  return receipt;
}

type Runner=(exe:string,args:string[],options:{input?:string;encoding:'utf8';timeout:number;maxBuffer:number})=>
  Pick<SpawnSyncReturns<string>,'status'|'error'|'stdout'|'stderr'>;
type Db=Pick<Pool,'connect'>;
type Dependencies={runner?:Runner;read?:(path:string,maximum:number)=>Buffer;now?:()=>Date};
export async function deliverReplacementSynthetic(node:VerifiedReplacementNode,files:ReplacementSshFiles,db:Db,
  signer:KeyObject,op:'grant'|'revoke',revision:number,{runner=spawnSync,read=readProtectedReplacementFile,
    now=()=>new Date()}:Dependencies={}):Promise<{nodeId:string;synthetic:true;op:'grant'|'revoke';verifiedReceipt:true;published:false}>{
  // Validate signer and fixed synthetic scope before opening a DB or SSH.
  checkSigner(node,signer,op,revision,now());
  const args=replacementSyntheticSshArgs(node,files);
  verifyReplacementKnownHost(node,read(files.knownHostsFile,4096).toString('ascii'));
  if(read===readProtectedReplacementFile)protectedReplacementPath(files.sshIdentityFile);
  const publicSsh=runner('/usr/bin/ssh-keygen',['-y','-P','','-f',files.sshIdentityFile],
    {encoding:'utf8',timeout:8000,maxBuffer:2048});
  require(publicSsh.status===0&&!publicSsh.error);
  verifyReplacementSshIdentity(node,publicSsh.stdout);
  const client=await db.connect();
  try{
    await client.query('BEGIN READ ONLY');
    const found=await client.query('SELECT 1 FROM entitlements WHERE id=$1::uuid',[node.syntheticEntitlementId]);
    require(found.rows.length===0,'Synthetic identity is a billing entitlement');
    const enrolled=await client.query('SELECT endpoint_host,identity_public_spki,status FROM vpn_node_enrollment_inventory WHERE node_id=$1',[node.nodeId]);
    const row=enrolled.rows[0];
    require(enrolled.rows.length===1&&row?.status==='enrolled'&&row.endpoint_host===node.endpointHost&&
      row.identity_public_spki===node.nodePublicSpki,'Replacement enrollment changed');
    await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  const send=(input:string)=>{
    const result=runner('/usr/bin/ssh',args,{input,encoding:'utf8',timeout:35000,maxBuffer:MAX});
    require(result.status===0&&!result.error);
    return result.stdout;
  };
  const pre=record(decode(send(PREFLIGHT)),['node_id','synthetic_channel','active','published']);
  require(pre.node_id===node.nodeId&&pre.synthetic_channel===true&&pre.active===true&&pre.published===false);
  const command=signReplacementSyntheticLease(node,signer,op,revision,now());
  verifyReplacementSyntheticReceipt(node,send(JSON.stringify(command)+'\n'),command,now());
  return {nodeId:node.nodeId,synthetic:true,op,verifiedReceipt:true,published:false};
}
