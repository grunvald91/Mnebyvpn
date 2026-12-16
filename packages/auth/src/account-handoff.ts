import {createHash,createHmac,randomBytes} from 'node:crypto';
import type {Pool} from 'pg';

type Db=Pick<Pool,'query'>;
type Purpose='link'|'checkout';
const kind=(x:unknown):x is Purpose=>x==='link'||x==='checkout';
const plan=(x:unknown):x is string=>typeof x==='string'&&/^[a-z0-9][a-z0-9_-]{0,63}$/.test(x);
export const handoffToken=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const proof=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{22}$/.test(x);
const subject=(x:string)=>/^[1-9][0-9]{0,15}$/.test(x)&&Number.isSafeInteger(Number(x));
const digest=(token:string)=>createHash('sha256').update('mnebyvpn:handoff:v1:').update(token).digest('hex');
const fresh=()=>randomBytes(32).toString('base64url');

export async function beginTelegramHandoff(db:Db,options:{
  telegramUserId:string;purpose:Purpose;planId?:string;
}):Promise<string>{
  if(!subject(options.telegramUserId)||!kind(options.purpose)||
    (options.purpose==='checkout'?!plan(options.planId):options.planId!==undefined))
    throw Error('INVALID_ACCOUNT_HANDOFF');
  const raw=fresh();
  const r=await db.query('SELECT public.mnebyvpn_begin_tg_handoff($1::bigint,$2,$3,$4) AS ok',
    [options.telegramUserId,digest(raw),options.purpose,options.planId??null]);
  if(r.rows[0]?.ok!==true)throw Error('ACCOUNT_HANDOFF_NOT_AVAILABLE');
  return raw;
}

export async function confirmTelegramAccountLink(db:Db,options:{
  telegramUserId:string;code:string;
}):Promise<boolean>{
  if(!subject(options.telegramUserId)||!proof(options.code))return false;
  const r=await db.query('SELECT public.mnebyvpn_confirm_tg_handoff($1::bigint,$2) AS ok',
    [options.telegramUserId,digest(options.code)]);
  return r.rows[0]?.ok===true;
}

type Row={id:string;purpose:Purpose;plan_id:string|null;email_account_id:string|null;
  web_session_hash:string|null;telegram_confirmed_at:Date|null;canonical_id:string|null;telegram_id:string|null};
function details(row:Pick<Row,'purpose'|'plan_id'>){
  return {purpose:row.purpose,...(row.plan_id?{planId:row.plan_id}:{})};
}

export async function openAccountHandoff(db:Db, token:unknown){
  if(!handoffToken(token))return null;
  const browser=fresh();
  const r=await db.query<Pick<Row,'purpose'|'plan_id'>>(
    'UPDATE public.mnebyvpn_account_handoffs SET browser_hash=$2 '+
    'WHERE token_hash=$1 AND browser_hash IS NULL AND cancelled_at IS NULL '+
    'AND expires_at>clock_timestamp() RETURNING purpose,plan_id',[digest(token),digest(browser)]);
  return r.rows[0]?{browser,...details(r.rows[0])}:null;
}

export async function beginWebsiteTelegramEmailLink(db:Db,telegramUserId:string):Promise<string>{
  if(!subject(telegramUserId))throw Error('INVALID_ACCOUNT_HANDOFF');
  const browser=fresh();
  await db.query('INSERT INTO public.mnebyvpn_account_handoffs '+
    "(token_hash,browser_hash,telegram_id,purpose) VALUES($1,$2,$3,'link')",
    [digest(fresh()),digest(browser),telegramUserId]);
  return browser;
}

export async function beginWebsiteTelegramLink(db:Db,options:{
  emailAccountId:string;sessionHash:string;secret:string;
}):Promise<string>{
  const browser=fresh();
  await db.query('INSERT INTO public.mnebyvpn_account_handoffs '+
    '(token_hash,browser_hash,confirm_hash,purpose,email_account_id,web_session_hash) '+
    "VALUES($1,$2,$3,'link',$4,$5)",
    [digest(fresh()),digest(browser),digest(telegramProof(browser,options.secret)),
      options.emailAccountId,options.sessionHash]);
  return browser;
}

export async function beginOAuthAccountLink(db:Db,options:{
  telegramUserId:string;emailAccountId:string;sessionHash:string;
}):Promise<string>{
  if(!subject(options.telegramUserId))throw Error('INVALID_ACCOUNT_HANDOFF');
  const browser=fresh();
  await db.query('INSERT INTO public.mnebyvpn_account_handoffs '+
    '(token_hash,browser_hash,telegram_id,purpose,email_account_id,web_session_hash,telegram_confirmed_at) '+
    "VALUES($1,$2,$3,'link',$4,$5,clock_timestamp())",
    [digest(fresh()),digest(browser),options.telegramUserId,options.emailAccountId,options.sessionHash]);
  return browser;
}

function telegramProof(browser:string,secret:string){
  return createHmac('sha256',secret).update('mnebyvpn:handoff:tg-confirm:v1:').update(browser)
    .digest().subarray(0,16).toString('base64url');
}

export async function bindHandoffEmail(db:Db,browser:unknown,
  emailAccountId:string,sessionHash:string,secret:string):Promise<boolean>{
  if(!handoffToken(browser))return false;
  const r=await db.query(
    'UPDATE public.mnebyvpn_account_handoffs SET email_account_id=$2,web_session_hash=$3,confirm_hash=$4 '+
    'WHERE browser_hash=$1 AND email_account_id IS NULL AND finalized_at IS NULL '+
    'AND cancelled_at IS NULL AND expires_at>clock_timestamp() '+
    'AND EXISTS (SELECT 1 FROM public.accounts a WHERE a.id=$2 AND a.email_address IS NOT NULL) '+
    'AND NOT EXISTS (SELECT 1 FROM public.web_review_login WHERE account_id=$2) '+
    'AND COALESCE(public.mnebyvpn_account_telegram_id($2),telegram_id)=telegram_id RETURNING id',
    [digest(browser),emailAccountId,sessionHash,digest(telegramProof(browser,secret))]);
  return r.rowCount===1;
}

async function live(db:Db,browser:unknown):Promise<Row|null>{
  if(!handoffToken(browser))return null;
  const r=await db.query<Row>('SELECT id,purpose,plan_id,email_account_id,web_session_hash,'+
    'telegram_confirmed_at,canonical_id,telegram_id::text FROM public.mnebyvpn_account_handoffs '+
    'WHERE browser_hash=$1 AND cancelled_at IS NULL AND expires_at>clock_timestamp()',[digest(browser)]);
  return r.rows[0]??null;
}

export async function accountHandoffStatus(db:Db,browser:unknown,
  accountId:string,sessionHash:string,secret:string){
  let row=await live(db,browser);
  if(!row)return {status:'none'};
  if(!row.email_account_id&&row.purpose==='checkout'){
    const resumed=await db.query('SELECT public.mnebyvpn_resume_linked_handoff($1,$2,$3) AS ok',
      [digest(browser as string),sessionHash,accountId]);
    if(resumed.rows[0]?.ok===true)row=await live(db,browser);
    if(!row)return {status:'none'};
  }
  const data=details(row);
  if(!row.email_account_id){
    const checked=await db.query('SELECT public.mnebyvpn_account_telegram_id($1::uuid)::text AS tg',[accountId]);
    const tg=checked.rows[0]?.tg as string|null|undefined;
    return {status:tg&&tg!==row.telegram_id?'account_mismatch':'email_verification_required',...data};
  }
  if(row.email_account_id!==accountId||row.web_session_hash!==sessionHash)
    return {status:'account_mismatch',...data};
  if(row.canonical_id)return {status:'linked',...data};
  if(row.telegram_confirmed_at){
    const access=await db.query('SELECT DISTINCT e.product FROM public.entitlements e '+
      'WHERE e.account_id IN ($1::uuid,(SELECT id FROM public.accounts WHERE telegram_user_id=$2::bigint)) '+
      "AND e.state='ACTIVE' AND e.expires_at>clock_timestamp() ORDER BY e.product",
      [accountId,row.telegram_id]);
    return {status:'ready_to_finish',...data,telegramHint:row.telegram_id?.slice(-4),subscriptions:access.rows.map(x=>({product:String(x.product)}))};
  }
  return {status:'confirm_in_telegram',...data,
    telegramUrl:'https://t.me/MnebyVPN_bot?start=link_'+telegramProof(browser as string,secret)};
}

export async function finalizeAccountHandoff(db:Db,browser:unknown,accountId:string,sessionHash:string){
  if(!handoffToken(browser))return null;
  const r=await db.query('SELECT public.mnebyvpn_finalize_handoff($1,$2,$3) AS id',
    [digest(browser),sessionHash,accountId]);
  if(!r.rows[0]?.id)return null;
  const row=await live(db,browser);
  return row?{status:'linked',...details(row)}:null;
}
export async function cancelAccountHandoff(db:Db,browser:unknown,accountId:string,sessionHash:string){
  if(!handoffToken(browser))return false;
  const r=await db.query(
    'UPDATE public.mnebyvpn_account_handoffs SET cancelled_at=clock_timestamp() '+
    'WHERE browser_hash=$1 AND cancelled_at IS NULL AND expires_at>clock_timestamp() AND ('+
    'email_account_id IS NULL OR (email_account_id=$2 AND web_session_hash=$3)) RETURNING id',
    [digest(browser),accountId,sessionHash]);
  return r.rowCount===1;
}
export async function authorizeHandoffCheckout(db:Db,browser:unknown,accountId:string,
  sessionHash:string,planId:string){
  const row=await live(db,browser);
  if(!row)return null;
  if(row.purpose!=='checkout')return {status:'ordinary'} as const;
  if(!row.canonical_id||row.email_account_id!==accountId||
     row.web_session_hash!==sessionHash||row.plan_id!==planId)return {status:'blocked'} as const;
  return {status:'checkout',accountId:row.canonical_id,requestId:'web:tg:'+row.id} as const;
}
