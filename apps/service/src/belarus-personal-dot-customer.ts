import {readFileSync} from 'node:fs';
import {isIPv4} from 'node:net';
import {isAbsolute} from 'node:path';
import {Pool} from 'pg';
import {createBelarusCustomerDotListener} from '../../../packages/dns-policy/src/personal-dot-listener.ts';
import {configuredBelarusDotRouting} from './belarus-personal-dot-pilot.ts';

async function main(){
  if(process.env.MNEBYVPN_ENV!=='production'||process.env.MNEBYDNS_BY_DE_BACKEND_ENABLED!=='yes')
    throw Error('Belarus DE customer DNS backend is disabled');
  const meterFile=process.env.MNEBYDNS_BY_METER_DSN_FILE;
  if(!meterFile||!isAbsolute(meterFile))throw Error('Missing private meter credential');
  const connectionString=readFileSync(meterFile,'utf8').trim();
  const address=new URL(connectionString);
  if(address.protocol!=='postgresql:'||
     !(address.hostname==='127.0.0.1'||(isIPv4(address.hostname)&&address.hostname.startsWith('10.')))||
     !address.port||!address.password||address.search||address.hash)
    throw Error('Invalid private meter address');
  const {options,host,port}=configuredBelarusDotRouting(process.env);
  const db=new Pool({connectionString,max:8,
    connectionTimeoutMillis:1000,statement_timeout:1000,query_timeout:1200});
  db.on('error',()=>console.error('Belarus DE meter connection failed'));
  const probe=await db.query("SELECT public.belarus_de_dns_meter('admit','!',NULL) AS result");
  if(probe.rows[0]?.result!=='DENY_INVALID')throw Error('Unexpected meter response');
  const server=createBelarusCustomerDotListener({...options,
    async meter(op,label,id){
      const result=await db.query('SELECT public.belarus_de_dns_meter($1,$2,$3::uuid) AS result',
        [op,label,id??null]);
      return String(result.rows[0]?.result??'DENY_UNKNOWN');
    },
  });
  server.on('error',()=>{
    console.error('Belarus DE customer DNS listener failed');
    process.exitCode=1;
    void db.end();
  });
  server.listen(port,host,()=>console.info('Belarus DE customer DNS backend listening'));
}

main().catch(()=>{
  console.error('Belarus DE customer DNS backend failed to start');
  process.exitCode=1;
});
