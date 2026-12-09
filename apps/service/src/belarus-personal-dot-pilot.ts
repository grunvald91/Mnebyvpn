/** An explicit, local-backend-only owner pilot. No public socket, customer
 * issuance, billing, DB or legacy resolver mutation in this entry point. */
import {X509Certificate} from 'node:crypto';
import {constants,readFileSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {isIPv4} from 'node:net';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createBelarusDotListener} from '../../../packages/dns-policy/src/personal-dot-listener.ts';
import {queryVerifiedDotTls} from '../../../packages/dns-policy/src/verified-dot-upstream.ts';
import {pinnedCanaryPolicy} from './personal-dot-canary.ts';

const DIGEST=/^[a-f0-9]{64}$/;
const DAY=86_400_000;
const LIMIT=2048;
const DENIED='DENY_UNKNOWN';

/** An atomic local allowlist of one owner and one synthetic test grant at
 * most. Store digests, not profile names. Re-read on every check for revocation. */
export function lookupBelarusPilotGrant(path:string,clock=Date.now){
  if(!isAbsolute(path))throw Error('Pilot grant path must be absolute');
  return async(digest:string):Promise<string>=>{
    if(!DIGEST.test(digest))return DENIED;
    try{
      const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
      try{
        const stat=await file.stat();
        if(!stat.isFile()||stat.size<2||stat.size>LIMIT||(stat.mode&0o027)!==0)return DENIED;
        const buffer=Buffer.alloc(LIMIT+1);
        let length=0;
        while(length<buffer.length){
          const {bytesRead}=await file.read(buffer,length,buffer.length-length,length);
          if(!bytesRead)break;
          length+=bytesRead;
        }
        if(length!==stat.size||length>LIMIT)return DENIED;
        const grants:unknown=JSON.parse(buffer.toString('utf8',0,length));
        if(!Array.isArray(grants)||grants.length>2)return DENIED;
        const now=clock();
        const seen=new Set<string>();
        let allowed=false;
        for(const grant of grants){
          if(!grant||typeof grant!=='object'||
             Object.keys(grant).sort().join(',')!=='digest,expiresAt,issuedAt'||
             typeof grant.digest!=='string'||!DIGEST.test(grant.digest)||seen.has(grant.digest)||
             !Number.isSafeInteger(grant.issuedAt)||!Number.isSafeInteger(grant.expiresAt)||
             grant.issuedAt<0||grant.expiresAt<=grant.issuedAt||
             grant.expiresAt-grant.issuedAt>DAY)return DENIED;
          seen.add(grant.digest);
          if(grant.digest===digest&&now>=grant.issuedAt&&now<grant.expiresAt)allowed=true;
        }
        return allowed?'ALLOWED_BY_DIRECT':DENIED;
      }finally{await file.close();}
    }catch{return DENIED;}
  };
}
function required(env:NodeJS.ProcessEnv,name:string):string{
  const value=env[name];
  if(!value||value!==value.trim())throw Error('Missing isolated pilot configuration '+name);
  return value;
}
function file(env:NodeJS.ProcessEnv,name:string):Buffer{
  const path=required(env,name);
  if(!isAbsolute(path))throw Error('Pilot file path must be absolute');
  return readFileSync(path);
}
export function configuredBelarusDotRouting(env:NodeJS.ProcessEnv){
  const rawPort=required(env,'MNEBYDNS_BY_PRIVATE_PORT');
  const port=Number(rawPort);
  if(!/^[1-9][0-9]{3,4}$/.test(rawPort)||port<1024||port>65535)
    throw Error('Unsafe BY backend port');
  const cert=file(env,'MNEBYDNS_BY_TLS_CERT_FILE');
  const leaf=new X509Certificate(cert);
  const now=Date.now();
  if(Date.parse(leaf.validFrom)>now||Date.parse(leaf.validTo)<now+6*3_600_000)
    throw Error('BY certificate is not currently valid for staging');
  const ingress=required(env,'MNEBYDNS_BY_VERIFIED_INGRESS_IPV4');
  const origin=required(env,'MNEBYDNS_BY_ORIGIN_DOT_IPV4');
  const originName=required(env,'MNEBYDNS_BY_ORIGIN_DOT_TLS_NAME');
  if(!isIPv4(origin)||origin===ingress||
     originName==='mnebyvpn.site'||originName.endsWith('.mnebyvpn.site')||
     !/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(originName))
    throw Error('BY origin DNS must be independent of mapped routes');
  const classify=pinnedCanaryPolicy(file(env,'MNEBYDNS_BY_ROUTE_POLICY_FILE'),
    required(env,'MNEBYDNS_BY_ROUTE_POLICY_SHA256'));
  return {
    port, host:'127.0.0.1' as const,
    options:{key:file(env,'MNEBYDNS_BY_TLS_KEY_FILE'),cert,
      directIngressIpv4:ingress,classify,queryTimeoutMs:5500,
      ordinary:(wire:Uint8Array,signal?:AbortSignal)=>
        queryVerifiedDotTls({address:origin,servername:originName,port:853},wire,4000,signal)},
  };
}
export function createConfiguredBelarusPilot(env=process.env){
  if(env.MNEBYVPN_ENV!=='production'||env.MNEBYDNS_BY_PILOT_ENABLED!=='yes')
    throw Error('BY owner pilot is disabled');
  const {options,host,port}=configuredBelarusDotRouting(env);
  const server=createBelarusDotListener({...options,
    lookupByDigest:lookupBelarusPilotGrant(required(env,'MNEBYDNS_BY_GRANT_FILE'))});
  return {server,port,host};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const {server,port,host}=createConfiguredBelarusPilot();
    server.on('error',()=>{console.error('BY pilot listener failed');process.exitCode=1;});
    server.listen(port,host,()=>console.info('BY owner pilot backend listening on loopback'));
  }catch{console.error('BY owner pilot did not start');process.exitCode=1;}
}
