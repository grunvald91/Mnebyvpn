/** Explicit independent replacement controller worker. Each instance uses
 * one dedicated PostgreSQL role and protected config; importing never starts.
 * No public ingress, legacy worker changes, or subscriber publication.
 */
import {Pool} from 'pg';
import {createHash,createPrivateKey,createPublicKey,type KeyObject} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {readProtectedReplacementFile} from '../../../packages/provisioning/src/awg-replacement-synthetic-delivery.ts';
import {verifyReplacementNode,type VerifiedReplacementNode} from '../../../packages/provisioning/src/awg-replacement-admission.ts';
import {verifyReplacementProductionRelease} from '../../../packages/provisioning/src/awg-replacement-production-release.ts';
import {reconcileReplacementAwgOnce} from '../../../packages/provisioning/src/awg-replacement-scheduler.ts';
import {buildReplacementDnsSnapshot} from '../../../packages/dns-policy/src/replacement-dns-snapshot.ts';
import {buildReplacementXraySnapshot} from '../../../packages/provisioning/src/replacement-xray-snapshot.ts';
import {recordAppliedXraySnapshot} from '../../../packages/provisioning/src/replacement-xray-publication.ts';
import {deliverPrivateSnapshot} from '../../../packages/provisioning/src/replacement-private-snapshot-transport.ts';
import {listenReplacementMeterUnix} from '../../../packages/dns-policy/src/replacement-dns-meter-unix.ts';
import {makeReplacementTelemtAdmin,reconcileReplacementTelemtOne} from '../../../packages/web/src/replacement-telemt-mirror.ts';
const SHA=/^[a-f0-9]{64}$/;
type Mode='awg'|'dns'|'xray'|'meter'|'telemt';
type Config=Record<string,unknown>;
function require(ok:unknown):asserts ok{if(!ok)throw Error('Replacement private worker refused');}
function exact(v:unknown,fields:string[]):Config{
 require(v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===fields.slice().sort().join(','));
 return v as Config;
}
function string(v:unknown):string{require(typeof v==='string'&&v.length>=1&&v.length<=1024);return v;}
function hash(v:unknown):string{const s=string(v);require(SHA.test(s));return s;}
function key(path:unknown):KeyObject{
 const raw=readProtectedReplacementFile(string(path),8192);
 try{
  let k:KeyObject;try{k=createPrivateKey(raw);}catch{k=createPrivateKey({key:raw,format:'der',type:'pkcs8'});}
  require(k.type==='private'&&k.asymmetricKeyType==='ed25519');return k;
 }finally{raw.fill(0);}
}
function secret(path:unknown):string{
 const raw=readProtectedReplacementFile(string(path),100);
 try{const s=raw.toString('ascii').trim();require(SHA.test(s)&&!/^0{64}$/.test(s));return s;}finally{raw.fill(0);}
}
function controllerPin(node:VerifiedReplacementNode,signer:KeyObject){
 const der=createPublicKey(signer).export({type:'spki',format:'der'});
 require(der.toString('base64url')===node.controllerPublicSpki);
 return createHash('sha256').update(der).digest('hex');
}
export function workerConfig(raw:unknown):{mode:Mode;config:Config}{
 require(raw&&typeof raw==='object'&&!Array.isArray(raw));
 const mode=(raw as Config).mode;
 const common=['mode','nodeReview'];
 if(mode==='awg')return {mode,config:exact(raw,[...common,'controllerSigningKeyFile','productionRelease','expectedReleaseSha256','externalProofSha256','identitySeedFile','sshIdentityFile','knownHostsFile'])};
 if(mode==='dns'||mode==='xray')return {mode,config:exact(raw,[...common,'controllerSigningKeyFile','privateReleaseSha256','snapshotReview','sshIdentityFile','knownHostsFile',...(mode==='xray'?['identitySeedFile']:[])])};
 if(mode==='meter')return {mode,config:exact(raw,[...common,'controllerSigningKeyFile','privateReleaseSha256'])};
 if(mode==='telemt')return {mode,config:exact(raw,[...common,'privateRelease','privateReleaseSha256','transport','credentialKeyFile','apiAuthFile'])};
 throw Error('Unknown private replacement worker mode');
}
async function main(){
 require(process.geteuid?.()===0&&process.env.MNEBYVPN_ENV==='production'&&process.env.MNEBYVPN_PRIVATE_REPLACEMENT_WORKER==='enabled'&&process.argv.length===3);
 const cfg=workerConfig(JSON.parse(readProtectedReplacementFile(process.argv[2],64000).toString('utf8')));
 const node=verifyReplacementNode(cfg.config.nodeReview);
 const url=process.env.DATABASE_URL;require(typeof url==='string'&&url.startsWith('postgresql://'));
 const db=new Pool({connectionString:url,max:cfg.mode==='meter'?8:2,connectionTimeoutMillis:3000,statement_timeout:5000,query_timeout:8000});
 const abort=new AbortController(),stop=()=>abort.abort();process.on('SIGTERM',stop);process.on('SIGINT',stop);
 let interval=5000;
 try{
  let tick:()=>Promise<void>;
  if(cfg.mode==='telemt'){
   const c=cfg.config,ctl=createPublicKey({key:Buffer.from(node.controllerPublicSpki,'base64url'),format:'der',type:'spki'});
   const pin={nodeId:node.nodeId,releaseSha256:hash(c.privateReleaseSha256),controllerPublicSha256:createHash('sha256').update(Buffer.from(node.controllerPublicSpki,'base64url')).digest('hex')};
   const desc=exact(c.transport,['nodeId','nodeHostKeySha256','socketPath']);
   const transport={nodeId:string(desc.nodeId),nodeHostKeySha256:hash(desc.nodeHostKeySha256),socketPath:string(desc.socketPath)};
   const credentialKey=secret(c.credentialKeyFile),authRaw=readProtectedReplacementFile(string(c.apiAuthFile),100);
   let auth:string;try{auth=authRaw.toString('ascii').trim();require(/^Bearer [a-f0-9]{64}$/.test(auth));}finally{authRaw.fill(0);}
   const admin=await makeReplacementTelemtAdmin(c.privateRelease,pin,ctl,transport,auth);
   tick=async()=>{for(let x=0;x<20&&!abort.signal.aborted;x++){const status=await reconcileReplacementTelemtOne(db,admin,credentialKey,c.privateRelease,pin,ctl,transport);if(status==='idle'||status==='retry')break;}};
   interval=15000;
  }else{
   const c=cfg.config,signer=key(c.controllerSigningKeyFile),controllerSha256=controllerPin(node,signer);
   if(cfg.mode==='meter'){
    const pin={nodeId:node.nodeId,countryCode:node.country.toUpperCase() as 'FI'|'DE',releaseSha256:hash(c.privateReleaseSha256),controllerSha256,spki:node.nodePublicSpki,sha256:createHash('sha256').update(Buffer.from(node.nodePublicSpki,'base64url')).digest('hex')};
    const server=await listenReplacementMeterUnix(pin,signer,db);
    try{await new Promise<void>((resolve,reject)=>{server.once('error',reject);if(abort.signal.aborted)resolve();else abort.signal.addEventListener('abort',()=>resolve(),{once:true});});}
    finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
    return;
   }
   const files={sshIdentityFile:string(c.sshIdentityFile),knownHostsFile:string(c.knownHostsFile)};
   if(cfg.mode==='awg'){
    const r=verifyReplacementProductionRelease(node,c.productionRelease,hash(c.externalProofSha256),hash(c.expectedReleaseSha256)),seed=secret(c.identitySeedFile);
    tick=async()=>{for(let x=0;x<20&&!abort.signal.aborted;x++){if(await reconcileReplacementAwgOnce(db,r,files,signer,seed)==='idle')break;}};
   }else{
    const kind=cfg.mode,release=hash(c.privateReleaseSha256),pin={nodeId:node.nodeId,countryCode:node.country.toUpperCase() as 'FI'|'DE',privateReleaseSha256:release,controllerPublicSha256:controllerSha256};
    const seed=kind==='xray'?Buffer.from(secret(c.identitySeedFile),'hex'):null;
    tick=async()=>{
     if(kind==='dns'){
      const snapshot=await buildReplacementDnsSnapshot(db,pin,signer);deliverPrivateSnapshot(node,c.snapshotReview,files,kind,release,snapshot);
     }else{
      const snapshot=await buildReplacementXraySnapshot(db,pin,signer,seed!);const delivered=deliverPrivateSnapshot(node,c.snapshotReview,files,kind,release,snapshot);
      await recordAppliedXraySnapshot(db,snapshot,delivered.receipt,signer,node.nodePublicSpki);
     }
    };interval=20000;
   }
  }
  while(!abort.signal.aborted){
   try{await tick();}catch{console.error('PRIVATE_REPLACEMENT_WORKER_RETRY');}
   try{await sleep(interval,undefined,{signal:abort.signal});}catch{if(!abort.signal.aborted)throw Error('Private replacement worker interrupted');}
  }
 }finally{process.off('SIGTERM',stop);process.off('SIGINT',stop);await db.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 await main().catch(()=>{console.error('PRIVATE_REPLACEMENT_WORKER_STOPPED');process.exitCode=1;});
