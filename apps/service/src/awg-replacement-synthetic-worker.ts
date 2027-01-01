/** Explicit one-operation synthetic controller entrypoint. Not a service loop,
 * never included in the legacy worker or deployment scripts. */
import {createPrivateKey} from 'node:crypto';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Pool} from 'pg';
import {verifyReplacementNode} from '../../../packages/provisioning/src/awg-replacement-admission.ts';
import {deliverReplacementSynthetic,readProtectedReplacementFile} from '../../../packages/provisioning/src/awg-replacement-synthetic-delivery.ts';

async function main(){
  if(process.getuid?.()!==0||process.argv.length!==5||
    process.env.MNEBYVPN_ENV!=='production'||process.env.MNEBYVPN_AWG_REPLACEMENT_SYNTHETIC!=='enabled'||
    !/^postgres(?:ql)?:\/\//.test(process.env.DATABASE_URL??'')||
    !['grant','revoke'].includes(process.argv[3])||!/^[1-9]\d{0,9}$/.test(process.argv[4]))
    throw Error('Replacement synthetic worker disabled');
  const cfg=JSON.parse(readProtectedReplacementFile(process.argv[2],16384).toString('utf8'));
  if(!cfg||typeof cfg!=='object'||Object.keys(cfg).sort().join(',')!==[
    'review','sshIdentityFile','knownHostsFile','controllerSigningKeyFile'].sort().join(','))
    throw Error('Invalid protected synthetic worker config');
  const node=verifyReplacementNode(cfg.review);
  const secret=readProtectedReplacementFile(cfg.controllerSigningKeyFile,8192);
  let key;
  try{try{key=createPrivateKey(secret);}catch{key=createPrivateKey({key:secret,format:'der',type:'pkcs8'});}}
  finally{secret.fill(0);}
  const db=new Pool({connectionString:process.env.DATABASE_URL,max:1});
  try{
    console.log(JSON.stringify(await deliverReplacementSynthetic(node,
      {sshIdentityFile:cfg.sshIdentityFile,knownHostsFile:cfg.knownHostsFile},db,key,
      process.argv[3] as 'grant'|'revoke',Number(process.argv[4]))));
  }finally{await db.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  main().catch(()=>{console.error('REPLACEMENT_AWG_SYNTHETIC_WORKER_BLOCKED=true');process.exitCode=2;});
}
