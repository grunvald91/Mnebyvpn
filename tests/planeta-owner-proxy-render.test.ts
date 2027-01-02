import test from 'node:test';
import assert from 'node:assert/strict';
import {renderOwnerRouteOverlay} from '../ops/render-planeta-owner-proxy-routes.ts';
import {ownerProxyReleaseReady,bonusReleaseReady,parseOwnerProxyRoutes} from '../packages/web/src/telegram-proxy-bonus.ts';
const receipt={
  schemaVersion:1,profile:'verified-ru-primary',ruHost:'tg-ru.servgo.ru',ruPort:443,
  directHost:'89.125.90.101',directPort:9446,tlsDomain:'xapi.ozon.ru',
  ownerWireVerified:true,wrongSecretRejected:true,directFallbackVerified:true,ownerRevokerVerified:true,
  regularPublicActivation:false,verifiedReceiptSha256:'a'.repeat(64),
};
test('reviewed route-only overlay is deterministic and never enables public or creates credentials',()=>{
  const patch=renderOwnerRouteOverlay(receipt);
  assert.deepEqual(Object.keys(patch).sort(),['MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON','MNEBYVPN_OFFLINE_MTPROXY_RU_E2E_VERIFIED']);
  assert.deepEqual(parseOwnerProxyRoutes(patch.MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON),[
    {route:'ru',host:'tg-ru.servgo.ru',port:443},{route:'direct',host:'89.125.90.101',port:9446}]);
  assert.equal(ownerProxyReleaseReady(patch),false,'overlay alone is insufficient');
  assert.equal(bonusReleaseReady(patch),false);
  const previous={MNEBYVPN_OFFLINE_MTPROXY_ISSUE_ENABLED:'yes',MNEBYVPN_OFFLINE_MTPROXY_ROUTES_VERIFIED:'yes',MNEBYVPN_OFFLINE_MTPROXY_REVOKER_VERIFIED:'yes',WEB_DNS_MT_PROXY_BONUS_KEY:'b'.repeat(64)};
  assert.equal(ownerProxyReleaseReady({...previous,...patch}),true);
  assert.equal(bonusReleaseReady({...previous,...patch}),false);
  const rollback=renderOwnerRouteOverlay({schemaVersion:1,profile:'direct-only-rollback'});
  assert.equal(ownerProxyReleaseReady({...previous,...rollback}),true);
  assert.deepEqual(parseOwnerProxyRoutes(rollback.MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON),[{route:'direct',host:'89.125.90.101',port:9446}]);
});
test('refuse missing receipt, old endpoint, wrong port/SNI, public request, extra inputs',()=>{
  for(const bad of [{...receipt,ruHost:'188.120.254.223'},{...receipt,ruHost:'62.173.154.194'},{...receipt,ruPort:9446},{...receipt,tlsDomain:'www.google.com'},{...receipt,ownerWireVerified:false},{...receipt,wrongSecretRejected:false},{...receipt,directFallbackVerified:false},{...receipt,ownerRevokerVerified:false},{...receipt,verifiedReceiptSha256:'0'.repeat(64)},{...receipt,regularPublicActivation:true},{...receipt,WEB_DNS_MT_PROXY_BONUS_ENABLED:'yes'}]){
    assert.throws(()=>renderOwnerRouteOverlay(bad),/OWNER_ROUTE_OVERLAY_REFUSED/);
  }
  assert.throws(()=>renderOwnerRouteOverlay({schemaVersion:1,profile:'verified-ru-primary'}),/REFUSED/);
});
