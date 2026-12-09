/** Shared release gate for the future website and Telegram BY DNS issuers.
 * Do not enable from the pilot flag. This file does not create persistent grants.
 */
import {
  belarusDnsProfileDigest, isBelarusDnsRoute, type BelarusDnsRoute,
} from '../../../packages/dns-policy/src/belarus-personal-dot-identity.ts';

export type BelarusDnsChannel = 'telegram'|'web';

export const BY_CUSTOMER_DNS_SWITCH='MNEBYDNS_BY_CUSTOMER_ISSUANCE_ENABLED';
export type BelarusDnsReadiness = {
  identity:BelarusDnsRoute;
  checkedAt:number;
  expiresAt:number;
  wildcardTls:boolean;
  sharedPolicy:boolean;
  entitlementStore:boolean;
  sharedQuota:boolean;
  paidBotE2E:boolean;
  paidWebE2E:boolean;
  revokeE2E:boolean;
};
type ActivePurchase={product:'SMART_DNS', entitlementId:string, accountId:string, activeUntil:number, paid:true};
type Issued={hostname:string,digest:string,expiresAt:number,revision:number,route:BelarusDnsRoute};
type IssueInput={channel:BelarusDnsChannel,session:string,entitlementId:string,route:BelarusDnsRoute};
const MAX_PROOF_MS=900_000;
const MIN_SECRET=/^[A-Za-z0-9._~-]{1,2048}$/;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const checks=['wildcardTls','sharedPolicy','entitlementStore','sharedQuota','paidBotE2E','paidWebE2E','revokeE2E'] as const;

export function byCustomerReady(
  flag:unknown, route:BelarusDnsRoute, authenticatedReadiness:BelarusDnsReadiness|null, now=Date.now(),
):boolean {
  const r=authenticatedReadiness;
  return flag==='yes' && isBelarusDnsRoute(route) && r?.identity===route &&
    Number.isSafeInteger(r.checkedAt) && Number.isSafeInteger(r.expiresAt) &&
    r.checkedAt<=now && now<r.expiresAt && r.expiresAt-r.checkedAt<=MAX_PROOF_MS &&
    checks.every(k=>r[k]===true);
}

/** verifyReadiness MUST return a signature-verified read, never client input.
 * lookupPaidPurchase MUST authenticate the channel session and derive owner from it.
 * provisionPaidProfile MUST transactionally re-check and lock the paid entitlement,
 * issue an idempotent grant per entitlement and route. Return after admission on that node.
 * The owner pilot store is not an allowed implementation of these dependencies.
 */
export function createByCustomerIssuer(deps:{
  flag:()=>unknown;
  verifyReadiness:(route:BelarusDnsRoute)=>Promise<BelarusDnsReadiness|null>;
  lookupPaidPurchase:(q:IssueInput)=>Promise<ActivePurchase|null>;
  provisionPaidProfile:(purchase:ActivePurchase,route:BelarusDnsRoute)=>Promise<Issued|null>;
  clock?:()=>number;
}) {
  const clock=deps.clock??Date.now;
  const ready=async(route:BelarusDnsRoute)=>{
    if(!isBelarusDnsRoute(route)||deps.flag()!=='yes')return false;
    try{
      const proof=await deps.verifyReadiness(route);
      return byCustomerReady(deps.flag(),route,proof,clock());
    }
    catch{return false}
  };
  return {
    ready,
    async issue(q:IssueInput):Promise<{hostname:string,expiresAt:number}|null>{
      if((q.channel!=='web'&&q.channel!=='telegram')||!ID.test(q.entitlementId)||
         !MIN_SECRET.test(q.session)||!await ready(q.route))return null;
      try{
        const purchase=await deps.lookupPaidPurchase(q);
        if(!purchase || purchase.product!=='SMART_DNS' || purchase.paid!==true ||
           purchase.entitlementId!==q.entitlementId || !ID.test(purchase.accountId) ||
           !Number.isSafeInteger(purchase.activeUntil) || purchase.activeUntil<=clock())return null;
        const issued=await deps.provisionPaidProfile(purchase,q.route);
        if(!issued || issued.route!==q.route ||
           !Number.isSafeInteger(issued.expiresAt) || issued.expiresAt>purchase.activeUntil ||
           issued.expiresAt<=clock() || !Number.isSafeInteger(issued.revision) || issued.revision<1)return null;
        const expected=belarusDnsProfileDigest(q.route,issued.hostname);
        if(!expected || issued.digest!==expected || !await ready(q.route))return null;
        return {hostname:issued.hostname,expiresAt:issued.expiresAt};
      }catch{return null}
    },
  };
}
