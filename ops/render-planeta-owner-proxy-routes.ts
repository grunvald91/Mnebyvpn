#!/usr/bin/env node
// Offline non-secret route overlay, not a deploy or a live proof. Independently
// verify the referenced operator receipt before approval; the renderer cannot
// assert wire/entitlement validity or authorize public issuance.
import {readFileSync,lstatSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
const direct={route:'direct',host:'89.125.90.101',port:9446};
const ru={route:'ru',host:'tg-ru.servgo.ru',port:443};
const routeName='MNEBYVPN_OFFLINE_MTPROXY_ROUTES_JSON';
const flagName='MNEBYVPN_OFFLINE_MTPROXY_RU_E2E_VERIFIED';
const fields=['schemaVersion','profile','ruHost','ruPort','directHost','directPort','tlsDomain','ownerWireVerified','wrongSecretRejected','directFallbackVerified','ownerRevokerVerified','regularPublicActivation','verifiedReceiptSha256'];
function sameKeys(value:unknown,expected:string[]):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===[...expected].sort().join(',');}
function require(ok:unknown):asserts ok{if(!ok)throw Error('OWNER_ROUTE_OVERLAY_REFUSED');}
export function renderOwnerRouteOverlay(input:unknown):Record<typeof routeName|typeof flagName,string>{
  if(sameKeys(input,['schemaVersion','profile'])&&input.schemaVersion===1&&input.profile==='direct-only-rollback'){
    return {[routeName]:JSON.stringify([direct]),[flagName]:'no'};
  }
  require(sameKeys(input,fields)&&input.schemaVersion===1&&input.profile==='verified-ru-primary');
  require(input.ruHost===ru.host&&input.ruPort===ru.port&&input.directHost===direct.host&&input.directPort===direct.port&&input.tlsDomain==='xapi.ozon.ru');
  require(input.ownerWireVerified===true&&input.wrongSecretRejected===true&&input.directFallbackVerified===true&&input.ownerRevokerVerified===true&&input.regularPublicActivation===false);
  require(typeof input.verifiedReceiptSha256==='string'&&/^[a-f0-9]{64}$/.test(input.verifiedReceiptSha256)&&!/^0+$/.test(input.verifiedReceiptSha256));
  return {[routeName]:JSON.stringify([ru,direct]),[flagName]:'yes'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    require(process.argv.length===3);
    const f=lstatSync(process.argv[2]);require(f.isFile()&&!f.isSymbolicLink()&&f.size<=4096);
    const input=JSON.parse(readFileSync(process.argv[2],'utf8'));
    console.log(JSON.stringify(renderOwnerRouteOverlay(input),null,2));
  }catch{console.error('OWNER_ROUTE_OVERLAY_REFUSED');process.exitCode=2;}
}
