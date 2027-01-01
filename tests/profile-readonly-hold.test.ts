import assert from 'node:assert/strict';
import test from 'node:test';
import {profileReadOnlyMode} from '../apps/service/src/vpn-provisioning-worker.ts';
const held={MNEBYVPN_ENV:'production',MNEBYVPN_PROFILE_READ_ONLY:'yes',
  MNEBYVPN_PROVISIONING_WORKER:'disabled',MNEBYVPN_NODE_WORKER:'enabled'};
test('explicit profile read-only gate allows isolated no-writer runtime',()=>{
  assert.equal(profileReadOnlyMode(held),true);
});
test('read-only gate rejects every enabled writer and wrong environment',()=>{
  for(const [key,value] of [
    ['MNEBYVPN_PROVISIONING_WORKER','enabled'],['MNEBYVPN_NODE_WORKER','disabled'],
    ['MNEBYDNS_SMART_DNS_WORKER','enabled'],['VPN_EXPIRY_REMINDERS_ENABLED','yes'],
    ['VPN_PURCHASE_NOTIFICATIONS_ENABLED','yes'],['MNEBYVPN_ENV','offline-test']
  ])assert.throws(()=>profileReadOnlyMode({...held,[key]:value}));
  assert.throws(()=>profileReadOnlyMode({...held,MNEBYVPN_PROVISIONING_WORKER:undefined}));
});
test('normal worker still requires existing explicit enable',()=>{
  assert.equal(profileReadOnlyMode({MNEBYVPN_ENV:'production',MNEBYVPN_PROVISIONING_WORKER:'enabled'}),false);
  assert.throws(()=>profileReadOnlyMode({MNEBYVPN_ENV:'production'}));
});
