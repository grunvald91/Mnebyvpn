import {createHash} from 'node:crypto';
import {parseBelarusDnsHostname} from './belarus-personal-dot-identity.ts';
import {isIPv4} from 'node:net';
import {
  dnsResponseMatchesQuestion,parseDnsQuestion,servfailDnsResponse,resolveMeteredDnsAnswer,
  type Classifier,type DnsQuestion,type DnsResolver,
} from './personal-dot-gateway-core.ts';

const PROFILE=/^([a-z0-9]{12})\.by\.mnebyvpn\.site$/;
const NODATA_TYPES=new Set([1,28,64,65]);
const ACTIVE='ALLOWED_BY_DIRECT';

/** BY credentials are not accepted by the legacy listener or reused as DE/FI grants. */
export function belarusPersonalDnsDigest(servername:string):string|null{
  const match=PROFILE.exec(servername);
  if(!match||match[0]!==servername)return null;
  return createHash('sha256').update('MNEBYVPN_BY_PERSONAL_DOT_V1\0'+match[1],'ascii').digest('hex');
}

function ipv4Bytes(value:string):Buffer{
  if(!isIPv4(value))throw Error('Expected the verified public ingress IPv4');
  const octets=value.split('.').map(Number);
  const [a,b]=octets;
  if(a<1||a>=224||a===10||a===127||(a===169&&b===254)||
     (a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127))
    throw Error('Expected the verified public ingress IPv4');
  return Buffer.from(octets);
}

type BelarusRoutingOptions = {
  directIngressIpv4:string;
  classify:Classifier;
  ordinary:DnsResolver;
};

function belarusRoute(question:DnsQuestion,classify:Classifier) {
  if(question.name==='googlevideo.com'||question.name.endsWith('.googlevideo.com'))return 'premium';
  return classify(question);
}

function mappedAnswer(question:DnsQuestion,wire:Uint8Array,ipv4:Buffer):Uint8Array{
  const result=Buffer.from(servfailDnsResponse(wire));
  if(!NODATA_TYPES.has(question.type))return result;
  result.writeUInt16BE(result.readUInt16BE(2)&0xfff0,2);
  if(question.type!==1)return result;
  result.writeUInt16BE(1,6);
  // Owner name points at the verified question; TTL is 30 s.
  return Buffer.concat([result,Buffer.from([0xc0,0x0c,0,1,0,1,0,0,0,30,0,4]),ipv4]);
}

/** The owner pilot remains a separate bearer namespace and grant store. */
export function createBelarusPersonalResolver(options:BelarusRoutingOptions&{
  lookupByDigest:(digest:string)=>Promise<string>;
}):(servername:string,wire:Uint8Array,signal?:AbortSignal)=>Promise<Uint8Array>{
  const ipv4=ipv4Bytes(options.directIngressIpv4);
  return async(servername,wire,signal)=>{
    const failure=servfailDnsResponse(wire);
    const digest=belarusPersonalDnsDigest(servername);
    if(!digest||signal?.aborted)return failure;
    try{
      if(await options.lookupByDigest(digest)!==ACTIVE||signal?.aborted)return failure;
      const question=parseDnsQuestion(wire);
      const route=await belarusRoute(question,options.classify);
      let answer:Uint8Array;
      if(route==='premium')answer=mappedAnswer(question,wire,ipv4);
      else if(route==='direct'){
        answer=await options.ordinary(wire,signal);
        if(!dnsResponseMatchesQuestion(wire,answer))return failure;
      }else return failure;
      if(signal?.aborted||await options.lookupByDigest(digest)!==ACTIVE||signal?.aborted)return failure;
      return answer;
    }catch{return failure;}
  };
}

export type BelarusPaidMeter =
  (op:'admit'|'reserve'|'settle'|'release',label:string,id?:string)=>Promise<string>;

/** Only authorizations and accounting go to the central DB. Every DNS
 * answer is constructed or resolved at the German node. */
export function createBelarusCustomerResolver(options:BelarusRoutingOptions&{meter:BelarusPaidMeter}){
  const ipv4=ipv4Bytes(options.directIngressIpv4);
  return async(servername:string,wire:Uint8Array,signal?:AbortSignal):Promise<Uint8Array>=>{
    const failure=servfailDnsResponse(wire);
    const profile=parseBelarusDnsHostname(servername);
    if(profile?.route!=='BY_DIRECT_DE'||signal?.aborted)return failure;
    try{
      const {label}=profile;
      const question=parseDnsQuestion(wire);
      const route=await belarusRoute(question,options.classify);
      if(route==='premium'&&NODATA_TYPES.has(question.type)){
        return await resolveMeteredDnsAnswer(label,wire,
          (label,id)=>options.meter('reserve',label,id),
          (id,success)=>options.meter(success?'settle':'release',label,id),
          async()=>mappedAnswer(question,wire,ipv4),signal);
      }
      if(route!=='direct'||await options.meter('admit',label)!=='ALLOWED'||signal?.aborted)return failure;
      const answer=await options.ordinary(wire,signal);
      if(!dnsResponseMatchesQuestion(wire,answer)||signal?.aborted
        ||await options.meter('admit',label)!=='ALLOWED'||signal?.aborted)return failure;
      return answer;
    }catch{return failure;}
  };
}
