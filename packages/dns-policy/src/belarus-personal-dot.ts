import {createHash} from 'node:crypto';
import {isIPv4} from 'node:net';
import {
  dnsResponseMatchesQuestion,parseDnsQuestion,servfailDnsResponse,
  type Classifier,type DnsResolver,
} from './personal-dot-gateway-core.ts';

const PROFILE=/^([a-z0-9]{12})\.by\.mnebyvpn\.site$/;
const NODATA_TYPES=new Set([1,28,64,65]);
const ACTIVE='ALLOWED_BY_DIRECT';
const YOUTUBE_FAMILIES=['youtube.com','googlevideo.com','ytimg.com','youtube-nocookie.com','youtu.be'];
const YOUTUBE_EXACT=new Set(['youtubei.googleapis.com','youtube.googleapis.com','yt3.ggpht.com','yt3.googleusercontent.com']);
function isYoutube(name:string):boolean{
  const host=name.toLowerCase();
  return YOUTUBE_EXACT.has(host)||YOUTUBE_FAMILIES.some(s=>host===s||host.endsWith('.'+s));
}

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

/** For the isolated BY listener only. The admission store must look up this
 * digest with BY scope and return ALLOWED_BY_DIRECT only for active grants.
 * The pinned production ingress is supplied by the release, never by SNI or DNS. */
export function createBelarusPersonalResolver(options:{
  directIngressIpv4:string;
  classify:Classifier;
  youtubeDirect?:boolean;
  ordinary:DnsResolver;
  lookupByDigest:(digest:string)=>Promise<string>;
}):(servername:string,wire:Uint8Array,signal?:AbortSignal)=>Promise<Uint8Array>{
  const ipv4=ipv4Bytes(options.directIngressIpv4);
  return async(servername,wire,signal)=>{
    const failure=Buffer.from(servfailDnsResponse(wire));
    const digest=belarusPersonalDnsDigest(servername);
    if(!digest||signal?.aborted)return failure;
    try{
      if(await options.lookupByDigest(digest)!==ACTIVE||signal?.aborted)return failure;
      const question=parseDnsQuestion(wire);
      const isVideo=question.name==='googlevideo.com'||question.name.endsWith('.googlevideo.com');
      const route=options.youtubeDirect===true&&isYoutube(question.name)?'direct':isVideo?'premium':await options.classify(question);
      let answer:Uint8Array;
      if(route==='premium'){
        // Refuse other record types rather than hand back origin aliases or hints.
        if(!NODATA_TYPES.has(question.type))return failure;
        const nodata=Buffer.from(failure);
        nodata.writeUInt16BE(nodata.readUInt16BE(2)&0xfff0,2);
        if(question.type===1){
          nodata.writeUInt16BE(1,6);
          // Owner name points at the verified question; TTL is 30 s.
          answer=Buffer.concat([nodata,Buffer.from([0xc0,0x0c,0,1,0,1,0,0,0,30,0,4]),ipv4]);
        }else answer=nodata;
      }else if(route==='direct'){
        answer=await options.ordinary(wire,signal);
        if(!dnsResponseMatchesQuestion(wire,answer))return failure;
      }else return failure;
      if(signal?.aborted||await options.lookupByDigest(digest)!==ACTIVE||signal?.aborted)return failure;
      return answer;
    }catch{return failure;}
  };
}
