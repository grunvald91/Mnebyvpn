/** Private DNS-over-TLS listener factory; it never binds a socket by itself.
 * The caller MUST validate the private bind IP, port, network ACL, wildcard
 * certificate and explicit release gates. Production currently uses the
 * WireGuard-only RU :8856 endpoint; the separate canary has its own port.
 * TLS SNI carries a transferable bearer identity, not device binding.
 */
import {X509Certificate,createHash} from 'node:crypto';
import {connect as connectTcp} from 'node:net';
import {createServer as createTlsServer,type Server as TlsServer} from 'node:tls';
import type {Writable} from 'node:stream';
import type {Pool} from 'pg';
import {
  resolvePersonalDnsWithSettlement,dnsResponseMatchesQuestion,
  parseDnsQuestion,servfailDnsResponse,
  type Classifier,type DnsResolver,
} from './personal-dot-gateway-core.ts';
import {parsePersonalDoTHostname} from './personal-dot-identity.ts';
import {resolveOwnerDnsMessage,type OwnerDnsStatus} from './owner-dns-access.ts';
import {belarusPersonalDnsDigest,createBelarusCustomerResolver,createBelarusPersonalResolver} from './belarus-personal-dot.ts';
import {belarusDnsProfileDigest} from './belarus-personal-dot-identity.ts';

const MAX_DNS=16384;
const MAX_QUEUE=32;
const MAX_BUFFER=(MAX_DNS+2)*MAX_QUEUE;
const MAX_IN_FLIGHT=8;
const MAX_CREDENTIAL_CONNECTIONS=16;
const MAX_AUTH_CACHE=4096;
const AUTH_RECHECK_MS=60000;
const AUTH_OUTAGE_GRACE_MS=90000;
const LABEL_RATE_PER_SEC=30;
const LABEL_BURST=60;
const MAX_TLS_BUFFERED=(MAX_DNS+2)*16;
const TLS_DRAIN_TIMEOUT_MS=3000;

/** A false write() return means backpressure, not a failed write.
 * The frame has already been queued by Node. Resume once 'drain' fires.
 * Keep time and buffered-byte bounds so stalled clients cannot consume
 * unbounded memory. The caller owns closing the socket on failure.
 */
export function writeDnsFrameWithBackpressure(
  writable:Pick<Writable,'write'|'writableLength'|'writable'|'destroyed'|'once'|'off'>,
  frame:Buffer,
  timeoutMs=TLS_DRAIN_TIMEOUT_MS,
):Promise<boolean>{
  if(!writable.writable||writable.destroyed||
     frame.length<2||frame.length>MAX_DNS+2||
     writable.writableLength+frame.length>MAX_TLS_BUFFERED)
    return Promise.resolve(false);
  let written:boolean;
  try{written=writable.write(frame);}catch{return Promise.resolve(false);}
  if(written)return Promise.resolve(true);
  return new Promise(resolve=>{
    let finished=false;
    const finish=(ok:boolean)=>{
      if(finished)return;
      finished=true;
      clearTimeout(timer);
      writable.off('drain',onDrain);
      writable.off('close',onClosed);
      writable.off('error',onClosed);
      resolve(ok&&!writable.destroyed&&writable.writable);
    };
    const onDrain=()=>finish(true);
    const onClosed=()=>finish(false);
    const timer=setTimeout(()=>finish(false),timeoutMs);
    writable.once('drain',onDrain);
    writable.once('close',onClosed);
    writable.once('error',onClosed);
    if(writable.destroyed||!writable.writable)finish(false);
  });
}

type Upstream={host:'127.0.0.1'|'::1';port:number};
function validPort(value:number):boolean{
  return Number.isSafeInteger(value)&&value>=1&&value<=65535;
}

/** One DNS/TCP question per local upstream socket; bound response size, ID,
 * and lifetime. No foreign DNS server, shared proxy or public port contacted.
 */
export function queryLoopbackDnsTcp(
  server:Upstream,query:Uint8Array,deadlineMs=2000,signal?:AbortSignal,
):Promise<Uint8Array>{
  if(!validPort(server.port)||!(server.host==='127.0.0.1'||server.host==='::1')||
     query.length<12||query.length>MAX_DNS)
    return Promise.reject(Error('Invalid local DNS upstream'));
  if(signal?.aborted)return Promise.reject(Error('DNS query aborted'));
  return new Promise<Uint8Array>((resolve,reject)=>{
    let finished=false,received=Buffer.alloc(0);
    const socket=connectTcp({host:server.host,port:server.port});
    const finish=(err?:Error,response?:Buffer)=>{
      if(finished)return;
      finished=true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort',abort);
      socket.destroy();
      if(err)reject(err);else if(response)resolve(response);else reject(Error('No DNS response'));
    };
    const deadline=setTimeout(()=>finish(Error('DNS upstream timeout')),deadlineMs);
    const abort=()=>finish(Error('DNS query aborted'));
    signal?.addEventListener('abort',abort,{once:true});
    if(signal?.aborted){abort();return;}
    socket.on('error',()=>finish(Error('DNS upstream failed')));
    socket.on('close',()=>{if(!finished)finish(Error('DNS upstream closed'));});
    socket.on('connect',()=>{
      const frame=Buffer.alloc(query.length+2);
      frame.writeUInt16BE(query.length,0);
      frame.set(query,2);
      socket.write(frame);
    });
    socket.on('data',(chunk:Buffer)=>{
      if(finished)return;
      if(received.length+chunk.length>MAX_DNS+2){finish(Error('Oversized DNS answer'));return;}
      received=Buffer.concat([received,chunk]);
      if(received.length<2)return;
      const size=received.readUInt16BE(0);
      if(size<12||size>MAX_DNS){finish(Error('Invalid DNS answer length'));return;}
      if(received.length<size+2)return;
      const answer=received.subarray(2,size+2);
      const original=Buffer.from(query.buffer,query.byteOffset,query.byteLength);
      if(received.length!==size+2||!dnsResponseMatchesQuestion(original,answer)){ 
        finish(Error('Unmatched or invalid DNS answer'));return;
      }
      finish(undefined,Buffer.from(answer));
    });
  });
}

export interface PersonalDotListenerOptions {
  ownerLinkStatus?:OwnerDnsStatus;
  key:string|Buffer;
  cert:string|Buffer;
  db:Pick<Pool,'query'>;
  classify:Classifier;
  mapped:DnsResolver;
  direct:DnsResolver;
  queryTimeoutMs?:number;
  /** Optional in-memory limits; never a substitute for a trusted ingress ACL. */
  now?:()=>number;
}

type BelarusDotListenerOptions=Pick<PersonalDotListenerOptions,'key'|'cert'|'now'|'queryTimeoutMs'>
  & Parameters<typeof createBelarusPersonalResolver>[0];

/** Separate socket/cert and independent credential namespace. Never attach a
 * BY credential to the legacy resolver or enable this from a legacy flag. */
export function createBelarusDotListener(o:BelarusDotListenerOptions):TlsServer{
  return createBoundedDotListener({mode:'by',options:o});
}
type BelarusCustomerDotListenerOptions=Pick<PersonalDotListenerOptions,'key'|'cert'|'now'|'queryTimeoutMs'>
  & Parameters<typeof createBelarusCustomerResolver>[0];

export function createBelarusCustomerDotListener(o:BelarusCustomerDotListenerOptions):TlsServer{
  return createBoundedDotListener({mode:'by-customer',options:o});
}
export function createPersonalDotListener(o:PersonalDotListenerOptions):TlsServer{
  return createBoundedDotListener({mode:'legacy',options:o});
}
function createBoundedDotListener(input:
  {mode:'legacy';options:PersonalDotListenerOptions}
  |{mode:'by';options:BelarusDotListenerOptions}
  |{mode:'by-customer';options:BelarusCustomerDotListenerOptions}):TlsServer{
  const o=input.options;
  const legacy=input.mode==='legacy'?input.options:null;
  const belarusResolver=input.mode==='by'?createBelarusPersonalResolver(input.options):
    input.mode==='by-customer'?createBelarusCustomerResolver(input.options):null;
  const zone=legacy?'dns.mnebyvpn.site':'by.mnebyvpn.site';
  const timeout=o.queryTimeoutMs??2500;
  if(!Number.isSafeInteger(timeout)||timeout<100||timeout>10000)
    throw Error('Invalid query deadline');
  const cert=new X509Certificate(o.cert);
  // Checking two hard-coded sample SNI names is insufficient: a certificate
  // listing only those exact SANs would pass but fail for real subscriber keys.
  const hasWildcard=cert.subjectAltName?.split(', ').some(
    san=>san.trim()==='DNS:*.'+zone);
  if(!hasWildcard||!cert.checkHost('aaaaaaaaaaaa.'+zone)||!cert.checkHost('bbbbbbbbbbbb.'+zone))
    throw Error('TLS certificate must contain the personal DNS wildcard SAN');
  const now=o.now??Date.now;
  // Positive-only 60s identity cache: avoid a DB existence check on every DNS
  // message while retaining all per-premium-query reserve/settle operations.
  // Recheck upon the next request after 60s; never extend validity on a hit.
  // During a DB outage, a verified identity may use DIRECT-only for 90s from
  // the last successful lookup; cached identity NEVER authorizes premium use.
  // Revocation of direct-only use takes effect no later than next recheck.
  // Cache stores only SHA-256 key digests, never plaintext bearer names.
  const authCache=new Map<string,number>();
  const labelRates=new Map<string,{tokens:number,last:number}>();
  // TLS clients forwarded by Nginx stream often all have loopback source IP.
  // Limit *per credential*, not by that shared proxy socket source.
  const credentialConnections=new Map<string,number>();
  const trim=<T>(map:Map<string,T>)=>{
    while(map.size>MAX_AUTH_CACHE){const old=map.keys().next().value;
      if(old===undefined)break;map.delete(old);}
  };
  const server=createTlsServer({
    key:o.key,cert:o.cert,minVersion:'TLSv1.2',handshakeTimeout:8000,
    requestCert:false,
  },socket=>{
    const name=socket.servername||'';
    const label=legacy?parsePersonalDoTHostname(name):null;
    const digest=legacy?(label?createHash('sha256').update(label).digest('hex'):null)
      :input.mode==='by-customer'?belarusDnsProfileDigest('BY_DIRECT_DE',name):belarusPersonalDnsDigest(name);
    if(!digest){socket.destroy();return;}
    const credential=digest;
    const connected=credentialConnections.get(credential)??0;
    if(connected>=MAX_CREDENTIAL_CONNECTIONS){socket.destroy();return;}
    credentialConnections.set(credential,connected+1);
    const activeSignals=new Set<AbortController>();
    type AuthResult={ok:boolean;offlineDirectOnly:boolean};
    let buffer=Buffer.alloc(0),inFlight=0,closed=false;
    let ownerLink:boolean|undefined;
    let authCheck:Promise<AuthResult>|null=null;
    let writeChain:Promise<void>=Promise.resolve();
    const pending:Buffer[]=[];
    const stop=()=>{
      if(closed)return;
      closed=true;pending.length=0;buffer=Buffer.alloc(0);
      for(const controller of activeSignals)controller.abort();
      activeSignals.clear();
      const count=credentialConnections.get(credential)??1;
      if(count<=1)credentialConnections.delete(credential);
      else credentialConnections.set(credential,count-1);
      socket.destroy();
    };
    socket.setTimeout(300000,stop);
    socket.on('error',stop);
    socket.on('close',stop);
    async function verifyAuth(current:number):Promise<AuthResult>{
      if(!legacy||!label){stop();return{ok:false,offlineDirectOnly:false};}
      if(ownerLink===undefined&&legacy.ownerLinkStatus){
        // Probe once per TLS connection for regular customer identities.
        // A failed lookup cannot fall through to an unmetered route.
        const status=await legacy.ownerLinkStatus(label);
        if(status!=='UNKNOWN'&&status!=='ALLOWED'&&status!=='ALLOWED_SMART_DNS'){
          stop();return{ok:false,offlineDirectOnly:false};
        }
        ownerLink=status==='ALLOWED'||status==='ALLOWED_SMART_DNS';
      }
      const verifiedAt=authCache.get(credential);
      // Auth-cache hits skip only the credential existence check. Premium
      // DNS messages still reserve and settle quota individually below.
      if(ownerLink){
        // Owner links have their own per-message expiry checks below.
        return{ok:true,offlineDirectOnly:false};
      }
      if(verifiedAt!==undefined&&current>=verifiedAt&&
         current-verifiedAt<AUTH_RECHECK_MS){
        authCache.delete(credential);
        authCache.set(credential,verifiedAt); // LRU touch, not sliding TTL
        return{ok:true,offlineDirectOnly:false};
      }
      try{
        // All connections, including direct routes, must initially be
        // recognized. Failed/revoked identities are NEVER cached.
        const {rows}=await legacy.db.query(
          'SELECT recognize_personal_dns_credential($1) AS known',[label]);
        if(rows.length!==1||rows[0].known!==true){
          authCache.delete(credential);stop();return{ok:false,offlineDirectOnly:false};
        }
        authCache.delete(credential);
        authCache.set(credential,current);
        trim(authCache);
        return{ok:true,offlineDirectOnly:false};
      }catch{
        // Old positive status permits DIRECT-only DNS temporarily,
        // never paid/mapped answers during an authorization DB outage.
        if(verifiedAt===undefined||current<verifiedAt||
           current-verifiedAt>=AUTH_OUTAGE_GRACE_MS){
          authCache.delete(credential);stop();return{ok:false,offlineDirectOnly:false};
        }
        return{ok:true,offlineDirectOnly:true};
      }
    }
    function ensureAuthorized(current:number):Promise<AuthResult>{
      if(closed)return Promise.resolve({ok:false,offlineDirectOnly:false});
      if(!authCheck){
        authCheck=verifyAuth(current).finally(()=>{authCheck=null;});
      }
      return authCheck;
    }
    async function resolveLegacy(request:Buffer,offlineDirectOnly:boolean,signal:AbortSignal):Promise<Uint8Array>{
      if(!legacy||!label)return servfailDnsResponse(request);
      if(ownerLink&&legacy.ownerLinkStatus)
        return resolveOwnerDnsMessage(label,request,legacy.ownerLinkStatus,legacy.classify,legacy.mapped,legacy.direct,signal);
      if(offlineDirectOnly){
        // Recent recognition permits ordinary DNS during a short DB outage,
        // never an unmetered origin address for a premium domain.
        try{
          if(await legacy.classify(parseDnsQuestion(request))==='direct')
            return legacy.direct(request,signal);
        }catch{/* an unknown policy is never a safe direct route */}
        return servfailDnsResponse(request);
      }
      return resolvePersonalDnsWithSettlement(name,request,legacy.classify,
        async(token,id)=>{
          const r=await legacy.db.query(
            'SELECT reserve_personal_dns_query($1,$2::uuid) AS verdict',[token,id]);
          return String(r.rows[0]?.verdict??'DENY_UNKNOWN');
        },
        async(id,success)=>{
          const r=await legacy.db.query(
            'SELECT finish_personal_dns_query($1::uuid,$2) AS verdict',[id,success]);
          return String(r.rows[0]?.verdict??'DENY_UNKNOWN');
        },legacy.mapped,legacy.direct,signal);
    }
    async function processRequest(request:Buffer,current:number):Promise<void>{
      try{
        // BY has no legacy recognition cache or authorized-origin grace.
        // Its own resolver makes scoped admission checks before and after each query.
        const auth=legacy?await ensureAuthorized(current):{ok:true,offlineDirectOnly:false};
        if(closed||!auth.ok)return;
        let deadline:NodeJS.Timeout|undefined;
        const controller=new AbortController();
        activeSignals.add(controller);
        let answer:Uint8Array;
        try{
          const work=belarusResolver
            ?belarusResolver(name,request,controller.signal)
            :resolveLegacy(request,auth.offlineDirectOnly,controller.signal);
          answer=await Promise.race([
            work,
            new Promise<never>((_,reject)=>{
              deadline=setTimeout(()=>{
                controller.abort();
                reject(Error('DNS query deadline exceeded'));
              },timeout);
            }),
          ]);
        }finally{
          if(deadline)clearTimeout(deadline);
          activeSignals.delete(controller);
        }
        if(closed)return;
        if(answer.byteLength<12||answer.byteLength>MAX_DNS){stop();return;}
        const output=Buffer.from(answer);
        if(!dnsResponseMatchesQuestion(request,output)){
          stop();return;
        }
        const framed=Buffer.alloc(output.length+2);
        framed.writeUInt16BE(output.length,0);
        output.copy(framed,2);
        // Serialize frame writes while keeping upstream lookups concurrent;
        // a genuinely stalled client is disconnected after a short deadline.
        writeChain=writeChain.then(async()=>{
          if(closed)return;
          if(!await writeDnsFrameWithBackpressure(socket,framed))stop();
        }).catch(()=>stop());
        await writeChain;
      }catch{stop();}
      finally{
        inFlight--;
        drainPending();
      }
    }
    function drainPending():void{
      while(!closed&&inFlight<MAX_IN_FLIGHT&&pending.length){
        const request=pending.shift()!;
        // Per-secret token bucket limits abuse even behind a shared
        // loopback reverse proxy (where source IP is not the handset IP).
        const current=now();
        const prev=labelRates.get(credential);
        const available=Math.min(LABEL_BURST,
          (prev?.tokens??LABEL_BURST)+
            Math.max(0,current-(prev?.last??current))*LABEL_RATE_PER_SEC/1000);
        if(available<1){stop();return;}
        labelRates.delete(credential);
        labelRates.set(credential,{tokens:available-1,last:current});
        trim(labelRates);
        inFlight++;
        void processRequest(request,current);
      }
    }
    socket.on('data',(chunk:Buffer)=>{
      if(closed)return;
      if(buffer.length+chunk.length>MAX_BUFFER){stop();return;}
      buffer=Buffer.concat([buffer,chunk]);
      while(!closed&&buffer.length>=2){
        const n=buffer.readUInt16BE(0);
        if(n<17||n>MAX_DNS){stop();return;}
        if(buffer.length<n+2)break;
        if(pending.length+inFlight>=MAX_QUEUE){stop();return;}
        pending.push(Buffer.from(buffer.subarray(2,n+2)));
        buffer=buffer.subarray(n+2);
      }
      drainPending();
    });
  });
  server.maxConnections=256;
  return server;
}
