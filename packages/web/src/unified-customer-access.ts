import type {Pool} from 'pg';

type Db=Pick<Pool,'query'>;

/** Contract: caller is already authenticated; renewal ownership remains on the
 * exact original entitlement. Fresh orders use the canonical email account.
 * Never use an email supplied in the checkout body. */
export async function resolveUnifiedCheckout(db:Db,accountId:string,renewalTarget?:string):
Promise<{accountId:string;email:string|null}|null>{
  const {rows}=await db.query<{account_id:string;email_address:string|null}>(
    `WITH payer AS (
        SELECT id,email_address FROM accounts
        WHERE id=public.mnebyvpn_account_canonical_id($1::uuid)
      )
      SELECT payer.id::text AS account_id,payer.email_address
      FROM payer WHERE $2::uuid IS NULL
      UNION ALL
      SELECT e.account_id::text,payer.email_address
      FROM payer JOIN entitlements e ON e.id=$2::uuid
      WHERE e.account_id IN (SELECT public.mnebyvpn_account_member_ids($1::uuid))`,
    [accountId,renewalTarget??null],
  );
  return rows.length===1 ? {accountId:rows[0].account_id,email:rows[0].email_address} : null;
}

export async function unifiedAccountOwnsOrder(db:Db,accountId:string,orderId:string):Promise<boolean>{
  const {rows}=await db.query<{allowed:boolean}>(
    `SELECT EXISTS(SELECT 1 FROM orders WHERE id=$2::uuid
      AND account_id IN (SELECT public.mnebyvpn_account_member_ids($1::uuid))) AS allowed`,
    [accountId,orderId],
  );
  return rows.length===1&&rows[0].allowed===true;
}

export async function unifiedEntitlementOwner(db:Db,accountId:string,entitlementId:string):Promise<string|null>{
  const {rows}=await db.query<{account_id:string}>(
    `SELECT account_id::text FROM entitlements WHERE id=$2::uuid
      AND account_id IN (SELECT public.mnebyvpn_account_member_ids($1::uuid))`,
    [accountId,entitlementId],
  );
  return rows.length===1 ? rows[0].account_id : null;
}
