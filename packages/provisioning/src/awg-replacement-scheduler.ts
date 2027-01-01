/** Periodic replacement entitlement reconciliation: existing opaque subscription
 * identity seed, exact current billing and allocation revision, no publication.
 */
import type {Pool} from 'pg';
import type {KeyObject} from 'node:crypto';
import {stageReplacementCustomerCommand} from './awg-replacement-production-ledger.ts';
import {deliverNextReplacementCustomerCommand} from './awg-replacement-production-transport.ts';
import {deriveReplacementSubscriptionIdentity} from './awg-replacement-subscription.ts';
import {assertReleaseSigner,type VerifiedReplacementRelease} from './awg-replacement-production-release.ts';
import type {ReplacementSshFiles} from './awg-replacement-synthetic-delivery.ts';
import {normalizeAwgBillingRevision} from './awg-controller-grants.ts';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function require(ok:unknown):asserts ok{if(!ok)throw Error('Replacement scheduler refused');}
type Intent={op:'grant'|'revoke';entitlementId:string;allocationRevision:number;allocationState:string;billingRevision:number|null};
export function parseReplacementAwgIntent(v:unknown):Intent|null{
 if(v===null)return null;
 require(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')==='allocationRevision,allocationState,billingRevision,entitlementId,op');
 const x=v as Intent;
 require(typeof x.entitlementId==='string'&&UUID.test(x.entitlementId)&&Number.isSafeInteger(x.allocationRevision)&&x.allocationRevision>=0&&x.allocationRevision<=1_000_000_000&&
  (x.allocationRevision===0?x.allocationState==='missing':['staged','applied','revoked'].includes(x.allocationState)));
 require(x.op==='grant'?normalizeAwgBillingRevision(x.billingRevision)===x.billingRevision&&x.billingRevision!==null:x.op==='revoke'&&x.billingRevision===null&&x.allocationRevision>0);
 return x;
}
export async function reconcileReplacementAwgOnce(db:Pick<Pool,'query'|'connect'>,r:VerifiedReplacementRelease,files:ReplacementSshFiles,
 signer:KeyObject,identitySeedHex:string,{stage=stageReplacementCustomerCommand,deliver=deliverNextReplacementCustomerCommand,now=()=>new Date()}={}):Promise<'idle'|'delivered'|'staged'>{
 assertReleaseSigner(r,signer);
 require(/^[a-f0-9]{64}$/.test(identitySeedHex)&&!/^0{64}$/.test(identitySeedHex));
 // Plan revocations/new work first; each staged command is revalidated by
 // transactional ledger/claim, and no customer link is published here.
 const result=await db.query<{intent:unknown}>('SELECT public.awg_replacement_next_intent($1,$2) AS intent',[r.node.nodeId,r.releaseSha256]);
 require(result.rows.length===1);const intent=parseReplacementAwgIntent(result.rows[0]?.intent);
 if(intent){
  require(intent.entitlementId!==r.node.syntheticEntitlementId);
  const base={entitlementId:intent.entitlementId,expectedAllocationRevision:intent.allocationRevision,expectedAllocationState:intent.allocationState};
  if(intent.op==='grant'){
   const identity=deriveReplacementSubscriptionIdentity(r.node.nodeId,intent.entitlementId,identitySeedHex);
   await stage(db,r,{...base,op:'grant',peerPublicKey:identity.publicKey,expectedBillingRevision:intent.billingRevision!},signer,now());
  }else await stage(db,r,{...base,op:'revoke'},signer,now());
 }
 const applied=await deliver(db,r,files,signer,{now});
 return applied.status==='acknowledged'?'delivered':intent?'staged':'idle';
}
