import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveUnifiedCheckout,unifiedAccountOwnsOrder,unifiedEntitlementOwner} from '../packages/web/src/unified-customer-access.ts';
import {loadDashboard} from '../packages/web/src/dashboard.ts';
import {issueSubscriptionLinkForAccount} from '../packages/provisioning/src/subscription-links.ts';

const signedIn='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const legacy='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const emailAccount='cccccccc-cccc-4ccc-8ccc-cccccccccccc';

test('new card order resolves the canonical email account; renewal resolves exact member-owned entitlement',async()=>{
  const db={query:async(sql:string,params:unknown[])=>{
    assert.match(sql,/mnebyvpn_account_canonical_id/);
    assert.match(sql,/mnebyvpn_account_member_ids/);
    assert.deepEqual(params,[signedIn,params[1]]);
    return {rows:params[1]===null?[{account_id:emailAccount,email_address:'verify@example.invalid'}]
      : params[1]===legacy?[{account_id:legacy,email_address:'verify@example.invalid'}]:[]};
  }};
  assert.equal((await resolveUnifiedCheckout(db as never,signedIn))?.accountId,emailAccount);
  assert.equal((await resolveUnifiedCheckout(db as never,signedIn,legacy))?.accountId,legacy);
  assert.equal(await resolveUnifiedCheckout(db as never,signedIn,emailAccount),null);
});

test('both dashboard queries are member-scoped only when enabled and both guard queries are parameterized',async()=>{
  const observed:string[]=[];
  const db={query:async(sql:string,params:unknown[])=>{
    assert.equal(params[0],signedIn);
    observed.push(sql);
    return {rows:[]};
  }};
  await loadDashboard(db as never,signedIn,false,Date.now(),true);
  assert.equal(observed.length,2);
  assert.ok(observed.every(sql=>sql.includes('mnebyvpn_account_member_ids')));
  observed.length=0;
  await loadDashboard(db as never,signedIn);
  assert.ok(observed.every(sql=>!sql.includes('mnebyvpn_account_member_ids')));
  assert.equal(await unifiedAccountOwnsOrder(db as never,signedIn,legacy),false);
  assert.equal(await unifiedEntitlementOwner(db as never,signedIn,legacy),null);
});

test('VPN link mint rechecks member scope, exact legacy ID and current VPN provisioning, including at INSERT',async()=>{
  const observed:string[]=[];
  const date=new Date();
  const db={query:async(sql:string,params:unknown[])=>{
    assert.match(sql,/mnebyvpn_account_member_ids/);
    assert.match(sql,/p\.applied_revision=e\.revision/);
    assert.equal(params[1],legacy);
    observed.push(sql);
    return observed.length===1 ? {rows:[{id:legacy,expires_at:date}]}:{rowCount:0};
  }};
  assert.equal(await issueSubscriptionLinkForAccount(db as never,signedIn,legacy,true),null);
  assert.match(observed[1],/INSERT INTO vpn_subscription_links/);
});
