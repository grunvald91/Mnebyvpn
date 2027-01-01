/** Claim and acknowledge one current replacement command (never publish). */
import {createPublicKey,sign,verify,type KeyObject} from 'node:crypto';
import type {Pool} from 'pg';
import {awgControllerPayload,normalizeAwgBillingRevision,type SignedAwgLease} from './awg-controller-grants.ts';
import {nodeAwgReceiptPayload,type NodeAwgReceipt} from './awg-controller-outbox.ts';
import {replacementSha,AwgReplacementError} from './awg-replacement-admission.ts';
import {assertReleaseSigner,type VerifiedReplacementRelease} from './awg-replacement-production-release.ts';
import {lockReplacementEntitlement,lockReplacementRelease} from './awg-replacement-production-ledger.ts';

type Db=Pick<Pool,'connect'>;
type Row={id:string;node_id:string;entitlement_id:string;revision:number;release_revision:number;release_sha256:string;
  billing_revision:number|string|null;op:'grant'|'revoke';signed_command:SignedAwgLease;command_sha256:string;
  issued_at:Date;expires_delivery_at:Date;state:string;attempts:number;claimed_at:Date|null;};
type Peer={peer_public_key:string;client_ipv4:string;revision:number;state:string;last_command_sha256:string;expires_at:Date|null;};
const SHA=/^[a-f0-9]{64}$/;
const SIG=/^[A-Za-z0-9_-]{86}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function require(ok:unknown,reason='Replacement outbox refused'):asserts ok{
  if(!ok)throw new AwgReplacementError(reason);
}
function sig(v:unknown):Buffer{
  require(typeof v==='string'&&SIG.test(v));
  const b=Buffer.from(v,'base64url');require(b.length===64&&b.toString('base64url')===v);return b;
}
function millis(d:unknown):number{
  require(d instanceof Date&&Number.isFinite(d.getTime()));return d.getTime();
}
function utc(v:unknown):number{
  require(typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v);return Date.parse(v);
}
function commandOK(r:VerifiedReplacementRelease,o:Row,peer:Peer,signer:KeyObject,now:Date):boolean{
  try{
    const c=o.signed_command,current=millis(now);
    require(o.node_id===r.node.nodeId&&o.release_revision===r.releaseRevision&&o.release_sha256===r.releaseSha256&&
      o.entitlement_id!==r.node.syntheticEntitlementId&&UUID.test(o.entitlement_id)&&c.nodeId===o.node_id&&
      c.entitlementId===o.entitlement_id&&c.revision===o.revision&&c.op===o.op&&
      peer.revision===o.revision&&peer.peer_public_key===c.peerPublicKey&&peer.client_ipv4===c.clientIpv4&&
      peer.last_command_sha256===o.command_sha256&&c.peerPublicKey!==r.node.syntheticPeerPublicKey&&
      c.peerPublicKey!==r.node.serverPublicKey&&c.clientIpv4.startsWith(r.node.prefix+'.')&&
      c.clientIpv4!==r.node.syntheticIpv4&&/^[1-9][0-9]{0,2}$/.test(c.clientIpv4.slice(r.node.prefix.length+1))&&
      Number(c.clientIpv4.slice(r.node.prefix.length+1))>=2&&Number(c.clientIpv4.slice(r.node.prefix.length+1))<=254&&SHA.test(c.nonce)&&SHA.test(o.command_sha256)&&
      replacementSha(awgControllerPayload(c))===o.command_sha256&&
      verify(null,awgControllerPayload(c),createPublicKey(signer),sig(c.signature))&&
      millis(o.issued_at)===utc(c.issuedAt)&&millis(o.expires_delivery_at)===millis(o.issued_at)+40000&&
      utc(c.issuedAt)>=current-35000&&utc(c.issuedAt)<=current+5000&&millis(o.expires_delivery_at)>current&&o.attempts>=0&&o.attempts<8);
    if(c.op==='grant'){
      require(peer.state==='staged'&&normalizeAwgBillingRevision(o.billing_revision)!==null&&
        utc(c.expiresAt)>current&&utc(c.expiresAt)<=utc(c.issuedAt)+r.maxLeaseSeconds*1000&&
        millis(peer.expires_at)===utc(c.expiresAt));
    }else require(c.op==='revoke'&&peer.state==='revoked'&&c.expiresAt===null&&peer.expires_at===null&&o.billing_revision===null);
    return true;
  }catch{return false;}
}
const PROJECTION='id::text,node_id,entitlement_id::text,revision,release_revision,release_sha256,billing_revision,'+
  'op,signed_command,command_sha256,issued_at,expires_delivery_at,state,attempts,claimed_at';
export type ClaimedReplacement={outboxId:string;command:SignedAwgLease};

/** A queued/old claimed command is revalidated against the current release,
 * billing and immutable allocation, in a lock order shared with stage and ack.
 */
export async function claimReplacementCustomerCommand(db:Db,r:VerifiedReplacementRelease,signer:KeyObject,
  now=new Date()):Promise<ClaimedReplacement|null>{
  assertReleaseSigner(r,signer);const current=millis(now);
  const tx=await db.connect();
  try{
    await tx.query('BEGIN');
    const candidates=await tx.query<Row>('SELECT '+PROJECTION+' FROM vpn_awg_replacement_outbox '+
      "WHERE node_id=$1 AND state IN ('queued','claimed') AND expires_delivery_at>$2 AND issued_at>=$3 "+
      "AND (state='queued' OR claimed_at<$4) ORDER BY id LIMIT 1",
      [r.node.nodeId,now,new Date(current-35000),new Date(current-10000)]);
    const candidate=candidates.rows[0];
    if(!candidate){await tx.query('COMMIT');return null;}
    require(candidate.node_id===r.node.nodeId&&(candidate.op==='grant'||candidate.op==='revoke'));
    await lockReplacementRelease(tx,r,now,candidate.op);
    let entitlementExpiry:Date|null=null;
    let approved=true;
    if(candidate.op==='grant'){
      const revision=normalizeAwgBillingRevision(candidate.billing_revision);
      if(revision===null)approved=false;
      else try{entitlementExpiry=await lockReplacementEntitlement(tx,candidate.entitlement_id,now,revision);}
      catch(e){if(e instanceof AwgReplacementError)approved=false;else throw e;}
    }
    const peers=await tx.query<Peer>('SELECT peer_public_key,host(client_ipv4) AS client_ipv4,revision,state,last_command_sha256,expires_at '+
      'FROM vpn_awg_replacement_allocations WHERE node_id=$1 AND entitlement_id=$2 FOR UPDATE',
      [r.node.nodeId,candidate.entitlement_id]);
    const found=await tx.query<Row>('SELECT '+PROJECTION+' FROM vpn_awg_replacement_outbox WHERE node_id=$1 AND id=$2 FOR UPDATE',
      [r.node.nodeId,candidate.id]);
    const row=found.rows[0],peer=peers.rows[0];
    if(!row||row.state!=='queued'&&(row.state!=='claimed'||!(row.claimed_at instanceof Date)||row.claimed_at.getTime()>=current-10000)){
      await tx.query('COMMIT');return null;
    }
    require(row.entitlement_id===candidate.entitlement_id&&row.op===candidate.op&&row.revision===candidate.revision&&
      row.command_sha256===candidate.command_sha256&&row.billing_revision===candidate.billing_revision,'Outbox changed during claim');
    approved=approved&&!!peer&&commandOK(r,row,peer,signer,now)&&
      (row.op==='revoke'||entitlementExpiry!==null&&utc(row.signed_command.expiresAt)<=entitlementExpiry.getTime());
    if(!approved){
      await tx.query("UPDATE vpn_awg_replacement_outbox SET state='stale' WHERE node_id=$1 AND id=$2",[r.node.nodeId,row.id]);
      await tx.query('COMMIT');return null;
    }
    const result=await tx.query("UPDATE vpn_awg_replacement_outbox SET state='claimed',claimed_at=$3,attempts=attempts+1 "+
      'WHERE node_id=$1 AND id=$2',[r.node.nodeId,row.id,now]);
    require(result.rowCount===1);
    await tx.query('COMMIT');
    return {outboxId:row.id,command:row.signed_command};
  }catch(e){await tx.query('ROLLBACK');throw e;}finally{tx.release();}
}

/** Production frame has an additional release-specific signature; a signed
 * legacy/synthetic lease alone cannot authorize this forced-command channel. */
export function productionDeliveryFrameMessage(r:VerifiedReplacementRelease,command:SignedAwgLease):Buffer{
  require(command.nodeId===r.node.nodeId&&command.entitlementId!==r.node.syntheticEntitlementId&&
    command.clientIpv4!==r.node.syntheticIpv4);
  return Buffer.from(JSON.stringify(['MNEBYVPN_REPLACEMENT_AWG_CUSTOMER_FRAME_V1',r.releaseSha256,
    r.releaseRevision,replacementSha(awgControllerPayload(command))]),'ascii');
}
export function signProductionDeliveryFrame(r:VerifiedReplacementRelease,command:SignedAwgLease,signer:KeyObject){
  assertReleaseSigner(r,signer);
  require(verify(null,awgControllerPayload(command),createPublicKey(signer),sig(command.signature)));
  return {schemaVersion:1,releaseSha256:r.releaseSha256,releaseRevision:r.releaseRevision,command,
    frameSignature:sign(null,productionDeliveryFrameMessage(r,command),signer).toString('base64url')};
}
export function verifyProductionReceipt(r:VerifiedReplacementRelease,command:SignedAwgLease,receipt:NodeAwgReceipt,now:Date):void{
  require(receipt&&typeof receipt==='object'&&Object.keys(receipt).sort().join(',')===
    ['nodeId','op','entitlementId','revision','commandSha256','appliedAt','nonce','signature'].sort().join(',')&&
    receipt.nodeId===r.node.nodeId&&receipt.nodeId===command.nodeId&&receipt.entitlementId===command.entitlementId&&
    receipt.op===command.op&&receipt.revision===command.revision&&receipt.commandSha256===replacementSha(awgControllerPayload(command))&&
    SHA.test(receipt.nonce)&&Math.abs(millis(now)-utc(receipt.appliedAt))<=180000&&utc(receipt.appliedAt)>=utc(command.issuedAt)-30000);
  const key=createPublicKey({key:Buffer.from(r.node.nodePublicSpki,'base64url'),format:'der',type:'spki'});
  require(verify(null,nodeAwgReceiptPayload(receipt),key,sig(receipt.signature)));
}
export async function acknowledgeReplacementCustomerCommand(db:Db,r:VerifiedReplacementRelease,
  claimed:ClaimedReplacement,receipt:NodeAwgReceipt,signer:KeyObject,now=new Date()):Promise<{acknowledged:true;published:false}>{
  assertReleaseSigner(r,signer);
  require(verify(null,awgControllerPayload(claimed.command),createPublicKey(signer),sig(claimed.command.signature)));
  verifyProductionReceipt(r,claimed.command,receipt,now);
  require(/^[1-9]\d{0,18}$/.test(claimed.outboxId));
  const tx=await db.connect(),c=claimed.command;
  try{
    await tx.query('BEGIN');
    await lockReplacementRelease(tx,r,now,c.op);
    // Read immutable candidate metadata before locks, then compare under lock.
    const candidate=(await tx.query<Row>('SELECT '+PROJECTION+' FROM vpn_awg_replacement_outbox WHERE node_id=$1 AND id=$2',
      [r.node.nodeId,claimed.outboxId])).rows[0];
    require(candidate&&candidate.entitlement_id===c.entitlementId&&candidate.op===c.op&&candidate.revision===c.revision);
    let expiry:Date|null=null;
    if(c.op==='grant'){
      const billing=normalizeAwgBillingRevision(candidate.billing_revision);require(billing!==null);
      expiry=await lockReplacementEntitlement(tx,c.entitlementId,now,billing);
    }
    const peer=(await tx.query<Peer>('SELECT peer_public_key,host(client_ipv4) AS client_ipv4,revision,state,last_command_sha256,expires_at '+
      'FROM vpn_awg_replacement_allocations WHERE node_id=$1 AND entitlement_id=$2 FOR UPDATE',[r.node.nodeId,c.entitlementId])).rows[0];
    const row=(await tx.query<Row>('SELECT '+PROJECTION+' FROM vpn_awg_replacement_outbox WHERE node_id=$1 AND id=$2 FOR UPDATE',
      [r.node.nodeId,claimed.outboxId])).rows[0];
    require(row&&peer&&row.state==='claimed'&&row.command_sha256===receipt.commandSha256&&
      row.release_revision===r.releaseRevision&&row.release_sha256===r.releaseSha256&&
      row.billing_revision===candidate.billing_revision&&replacementSha(awgControllerPayload(row.signed_command))===receipt.commandSha256&&
      verify(null,awgControllerPayload(row.signed_command),createPublicKey(signer),sig(row.signed_command.signature))&&row.op===c.op&&row.entitlement_id===c.entitlementId&&
      row.revision===c.revision&&peer.revision===c.revision&&peer.last_command_sha256===receipt.commandSha256&&
      peer.peer_public_key===c.peerPublicKey&&peer.client_ipv4===c.clientIpv4&&
      (c.op==='grant'?peer.state==='staged'&&expiry!==null&&utc(c.expiresAt)<=expiry.getTime()&&utc(c.expiresAt)>millis(now):peer.state==='revoked'),
      'Receipt no longer eligible for acknowledgement');
    const digest=replacementSha(nodeAwgReceiptPayload(receipt));
    const a=await tx.query("UPDATE vpn_awg_replacement_allocations SET state=$3,applied_at=$4 WHERE node_id=$1 AND entitlement_id=$2",
      [r.node.nodeId,c.entitlementId,c.op==='grant'?'applied':'revoked',now]);
    const o=await tx.query("UPDATE vpn_awg_replacement_outbox SET state='applied',applied_at=$3,node_receipt_sha256=$4 WHERE node_id=$1 AND id=$2",
      [r.node.nodeId,claimed.outboxId,now,digest]);
    require(a.rowCount===1&&o.rowCount===1);
    await tx.query('COMMIT');return {acknowledged:true,published:false};
  }catch(e){await tx.query('ROLLBACK');throw e;}finally{tx.release();}
}
