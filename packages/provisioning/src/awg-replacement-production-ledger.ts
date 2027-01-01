/** Transactional replacement-only entitlement allocator and signed outbox.
 * The legacy FI worker never reads these tables. This module never deploys,
 * sends SSH, changes a release row or publishes subscriptions.
 */
import {randomBytes,sign,type KeyObject} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {awgControllerPayload,normalizeAwgBillingRevision,type SignedAwgLease} from './awg-controller-grants.ts';
import {assertReplacementPoolRow,planReplacementAddress,replacementSha,AwgReplacementError} from './awg-replacement-admission.ts';
import {assertReleaseSigner,type VerifiedReplacementRelease} from './awg-replacement-production-release.ts';

type Db=Pick<Pool,'connect'>;
type Tx=PoolClient;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const KEY=/^[A-Za-z0-9+/]{43}=$/;
type Allocation={peer_public_key:string;client_ipv4:string;revision:number;state:string;};
function require(ok:unknown,reason='Replacement ledger refused'):asserts ok{
  if(!ok)throw new AwgReplacementError(reason);
}
function clock(now:Date):number{
  require(now instanceof Date&&Number.isFinite(now.getTime()));return now.getTime();
}
function peerKey(v:string):boolean{
  if(typeof v!=='string'||!KEY.test(v))return false;
  const b=Buffer.from(v,'base64');return b.length===32&&b.toString('base64')===v&&b.some(x=>x!==0);
}
function address(r:VerifiedReplacementRelease,ip:string):boolean{
  if(typeof ip!=='string'||!ip.startsWith(r.node.prefix+'.'))return false;
  const n=Number(ip.slice(r.node.prefix.length+1));
  return Number.isInteger(n)&&n>=2&&n<=254&&n!==253&&ip===r.node.prefix+'.'+n;
}
export async function lockReplacementRelease(tx:Tx,r:VerifiedReplacementRelease,now:Date,op:'grant'|'revoke'):Promise<void>{
  const rowResult=await tx.query('SELECT * FROM public.awg_replacement_lock_release($1)',[r.node.nodeId]);
  require(rowResult.rows.length===1,'Reviewed replacement release missing');
  const p=rowResult.rows[0];
  const current=clock(now);
  require(p.release_revision===r.releaseRevision&&p.release_sha256===r.releaseSha256&&
    p.runtime_approval_sha256===r.node.approvalSha256&&p.release_proof_sha256===r.externalE2eProofSha256&&
    p.external_e2e_proof_sha256===r.externalE2eProofSha256&&p.production_ssh_sha256===r.productionSshSha256&&
    p.subscriber_publication_enabled===false&&p.approved_at instanceof Date&&
    Number.isFinite(p.approved_at.getTime())&&p.approved_at.getTime()<=current+30000&&
    (p.release_state==='approved'||op==='revoke'&&p.release_state==='revoked'),'Replacement release drift or disabled');
  // A signed revoke may remove a peer from a degraded/disabled pool while
  // the enrolled node identity still matches; a grant requires verified state.
  if(op==='revoke'&&['degraded','disabled'].includes(p.state)){
    require(p.node_id===r.node.nodeId&&p.endpoint_host===r.node.endpointHost&&p.listen_port===r.node.endpointPort&&
      p.subnet_cidr===r.node.awgPool&&p.server_public_key===r.node.serverPublicKey&&
      p.status==='enrolled'&&p.identity_public_spki===r.node.nodePublicSpki);
  }else assertReplacementPoolRow(r.node,p,now);
}
export async function lockReplacementEntitlement(tx:Tx,id:string,now:Date,expected:number):Promise<Date>{
  const found=await tx.query('SELECT * FROM public.awg_replacement_lock_entitlement($1::uuid)',[id]);
  const e=found.rows[0],current=clock(now);
  require(found.rows.length===1&&e.id===id&&e.product==='vpn'&&e.state==='ACTIVE'&&
    normalizeAwgBillingRevision(e.revision)===expected&&e.starts_at instanceof Date&&
    Number.isFinite(e.starts_at.getTime())&&e.starts_at.getTime()<=current&&e.expires_at instanceof Date&&
    Number.isFinite(e.expires_at.getTime())&&e.expires_at.getTime()>current,'Entitlement not current and active');
  return e.expires_at;
}
type Grant={op:'grant';entitlementId:string;peerPublicKey:string;expectedBillingRevision:number;
  expectedAllocationRevision?:number;expectedAllocationState?:string;};
type Revoke={op:'revoke';entitlementId:string;expectedAllocationRevision?:number;expectedAllocationState?:string;};
export async function stageReplacementCustomerCommand(db:Db,r:VerifiedReplacementRelease,input:Grant|Revoke,
  signer:KeyObject,now=new Date()):Promise<{command:SignedAwgLease;staged:true;published:false}>{
  assertReleaseSigner(r,signer);
  const current=clock(now);
  require(UUID.test(input.entitlementId)&&input.entitlementId!==r.node.syntheticEntitlementId&&
    (input.op==='grant'||input.op==='revoke'));
  if(input.op==='grant')require(peerKey(input.peerPublicKey)&&input.peerPublicKey!==r.node.syntheticPeerPublicKey&&
    input.peerPublicKey!==r.node.serverPublicKey&&normalizeAwgBillingRevision(input.expectedBillingRevision)===input.expectedBillingRevision);
  const tx=await db.connect();
  try{
    await tx.query('BEGIN');
    // Consistent lock order for stage, claim, ack (release -> entitlement -> allocation -> outbox).
    await lockReplacementRelease(tx,r,now,input.op);
    const expiry=input.op==='grant'?await lockReplacementEntitlement(tx,input.entitlementId,now,input.expectedBillingRevision):null;
    const existing=await tx.query<Allocation>(
      'SELECT peer_public_key,host(client_ipv4) AS client_ipv4,revision,state '+
      'FROM vpn_awg_replacement_allocations WHERE node_id=$1 AND entitlement_id=$2 FOR UPDATE',
      [r.node.nodeId,input.entitlementId]);
    require(existing.rows.length<=1);
    const old=existing.rows[0];
    if(input.expectedAllocationRevision!==undefined||input.expectedAllocationState!==undefined)
      require(input.expectedAllocationRevision===0&&input.expectedAllocationState==='missing'?!old:old?.revision===input.expectedAllocationRevision&&old?.state===input.expectedAllocationState,'Stale allocation');
    let peer:string,ip:string;
    if(old){
      require(peerKey(old.peer_public_key)&&old.peer_public_key!==r.node.syntheticPeerPublicKey&&address(r,old.client_ipv4)&&
        Number.isSafeInteger(old.revision)&&old.revision>=1);
      peer=old.peer_public_key;ip=old.client_ipv4;
      if(input.op==='grant')require(peer===input.peerPublicKey,'Key rotation is separate');
    }else{
      require(input.op==='grant','Unknown replacement revocation');
      const used=await tx.query<{client_ipv4:string}>(
        'SELECT host(client_ipv4) AS client_ipv4 FROM vpn_awg_replacement_allocations WHERE node_id=$1 FOR UPDATE',[r.node.nodeId]);
      peer=input.peerPublicKey;ip=planReplacementAddress(r.node,used.rows.map(x=>x.client_ipv4)).candidateIpv4;
    }
    const revision=(old?.revision??0)+1;
    require(Number.isSafeInteger(revision)&&revision<=1_000_000_000);
    const end=expiry?new Date(Math.min(expiry.getTime(),current+r.maxLeaseSeconds*1000)):null;
    const unsigned:Omit<SignedAwgLease,'signature'>={nodeId:r.node.nodeId,op:input.op,entitlementId:input.entitlementId,
      revision,peerPublicKey:peer,clientIpv4:ip,expiresAt:end?.toISOString()??null,issuedAt:now.toISOString(),nonce:randomBytes(32).toString('hex')};
    const bytes=awgControllerPayload(unsigned),command={...unsigned,signature:sign(null,bytes,signer).toString('base64url')};
    const hash=replacementSha(bytes),state=input.op==='grant'?'staged':'revoked';
    if(old){
      const result=await tx.query('UPDATE vpn_awg_replacement_allocations SET revision=$3,expires_at=$4,state=$5,'+
        'last_signed_at=$6,last_command_sha256=$7,applied_at=NULL WHERE node_id=$1 AND entitlement_id=$2',
        [r.node.nodeId,input.entitlementId,revision,end,state,now,hash]);
      require(result.rowCount===1);
    }else await tx.query('INSERT INTO vpn_awg_replacement_allocations(node_id,entitlement_id,peer_public_key,client_ipv4,'+
        'revision,expires_at,state,last_signed_at,last_command_sha256) VALUES($1,$2,$3,$4::inet,$5,$6,$7,$8,$9)',
        [r.node.nodeId,input.entitlementId,peer,ip,revision,end,state,now,hash]);
    await tx.query('INSERT INTO vpn_awg_replacement_outbox(node_id,entitlement_id,revision,release_revision,release_sha256,'+
      'billing_revision,op,signed_command,command_sha256,issued_at,expires_delivery_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)',
      [r.node.nodeId,input.entitlementId,revision,r.releaseRevision,r.releaseSha256,
        input.op==='grant'?input.expectedBillingRevision:null,input.op,JSON.stringify(command),hash,now,new Date(current+40000)]);
    await tx.query('COMMIT');
    return {command,staged:true,published:false};
  }catch(e){await tx.query('ROLLBACK');throw e;}finally{tx.release();}
}
