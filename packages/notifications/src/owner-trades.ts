import type {Pool} from 'pg';
import {telegramSupportSend,type SupportConfig} from '../../support/src/telegram-relay.ts';

export type TradeKind='ORDER'|'PAID'|'TRIAL';
export type TradeNotice={
  orderId:string;kind:TradeKind;product:'vpn'|'smart_dns'|'bundle';
  provider:string;state:string;title:string|null;amount:number;currency:string;
  durationSeconds:number|null;activated:boolean;attempt:number;eventAt:Date;
};
export interface TradeQueue{
  discover():Promise<number>;
  reserve():Promise<TradeNotice|null>;
  finalize(job:TradeNotice,sent:boolean,delaySeconds:number):Promise<void>;
}
export class PgOwnerTradeQueue implements TradeQueue{
  private readonly pool:Pick<Pool,'query'>;
  constructor(pool:Pick<Pool,'query'>){this.pool=pool;}
  async discover(){
    const r=await this.pool.query('SELECT public.discover_owner_trade_notices() AS n');
    return Number(r.rows[0].n);
  }
  async reserve():Promise<TradeNotice|null>{
    const r=await this.pool.query(`WITH pick AS (
      SELECT n.order_id,n.kind FROM public.owner_trade_notices n
      WHERE ((n.status='PENDING' AND n.next_attempt_at<=clock_timestamp())
        OR (n.status='SENDING' AND n.locked_until<=clock_timestamp()))
        AND (n.kind<>'PAID' OR NOT EXISTS(
          SELECT 1 FROM public.owner_trade_notices prior
          WHERE prior.order_id=n.order_id AND prior.kind='ORDER' AND prior.status<>'SENT'))
      ORDER BY n.event_at,n.order_id,n.kind
      LIMIT 1 FOR UPDATE OF n SKIP LOCKED
    ), claimed AS (
      UPDATE public.owner_trade_notices n SET status='SENDING',attempts=attempts+1,
        locked_until=clock_timestamp()+interval '120 seconds'
      FROM pick WHERE n.order_id=pick.order_id AND n.kind=pick.kind
      RETURNING n.order_id,n.kind,n.attempts,n.event_at
    )
    SELECT c.*,o.product,o.provider,o.state,o.amount_minor,o.currency,
      terms.plan_title,terms.duration_seconds,(t.activated_at IS NOT NULL) AS activated
    FROM claimed c JOIN public.orders o ON o.id=c.order_id
    LEFT JOIN public.order_terms terms ON terms.order_id=o.id
    LEFT JOIN public.trial_grants t ON t.order_id=o.id`);
    if(!r.rows.length)return null;
    const a=r.rows[0];
    const eventAt=new Date(a.event_at),amount=Number(a.amount_minor),attempt=Number(a.attempts);
    const durationSeconds=a.duration_seconds===null?null:Number(a.duration_seconds);
    if(!['ORDER','PAID','TRIAL'].includes(a.kind)||!['vpn','smart_dns','bundle'].includes(a.product)||
      !Number.isSafeInteger(amount)||amount<0||!Number.isSafeInteger(attempt)||attempt<1||
      !Number.isFinite(eventAt.getTime())||!['RUB','XTR'].includes(a.currency)||
      (durationSeconds!==null&&(!Number.isSafeInteger(durationSeconds)||durationSeconds<1)))
      throw Error('Invalid owner trade notice');
    return {orderId:String(a.order_id),kind:a.kind,product:a.product,provider:String(a.provider),
      state:String(a.state),title:a.plan_title===null?null:String(a.plan_title),amount,currency:a.currency,
      durationSeconds,activated:a.activated===true,attempt,eventAt};
  }
  async finalize(job:TradeNotice,sent:boolean,delaySeconds:number){
    await this.pool.query(`UPDATE public.owner_trade_notices
      SET status=CASE WHEN $4::boolean THEN 'SENT' ELSE 'PENDING' END,
      locked_until=NULL,sent_at=CASE WHEN $4::boolean THEN clock_timestamp() ELSE NULL END,
      next_attempt_at=clock_timestamp()+($5::int*interval '1 second')
      WHERE order_id=$1 AND kind=$2 AND attempts=$3 AND status='SENDING'`,
      [job.orderId,job.kind,job.attempt,sent,Math.max(0,Math.min(3600,Math.ceil(delaySeconds)))]);
  }
}
const products={vpn:'VPN',smart_dns:'Smart DNS',bundle:'Общий тариф (VPN + Smart DNS)'};
const providers:Record<string,string>={telegram_stars:'Telegram Stars',prodamus:'Prodamus',yookassa:'ЮKassa',internal_trial:'Пробный доступ'};
const date=(v:Date)=>v.toLocaleString('ru-RU',{timeZone:'Europe/Minsk',dateStyle:'short',timeStyle:'short'});
const status:Record<string,string>={PENDING:'ожидает оплаты',PAID:'оплачен',CANCELLED:'отменён',REFUNDED:'возврат',TRIAL:'пробный доступ'};
export function formatOwnerTradeNotice(job:TradeNotice):string{
  const header=job.kind==='TRIAL'?'🎁 Новый пробный доступ':job.kind==='PAID'?'✅ Оплата подтверждена':'🛒 Новый заказ';
  const lines=[header+' · MNEBYVPN','Тариф: '+products[job.product]];
  const title=job.title?.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,128);
  if(title)lines.push('План: '+title);
  if(job.kind==='TRIAL'){
    lines.push('Стоимость: бесплатно','Статус: '+(job.activated?'активирован':'запрошен, активация в процессе'));
  }else{
    const price=job.currency==='XTR'?job.amount.toLocaleString('ru-RU')+' ⭐':
      (job.amount/100).toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
    lines.push('Сумма: '+price,'Способ оплаты: '+(providers[job.provider]??'Другой'),
      'Статус: '+(status[job.state]??'уточняется'));
  }
  if(job.kind==='TRIAL')lines.push('Период: 24 часа после активации');
  else if(job.durationSeconds)lines.push('Период: '+(job.durationSeconds/86400).toLocaleString('ru-RU',{maximumFractionDigits:2})+' дн.');
  lines.push('Заказ: '+job.orderId,'Событие: '+date(job.eventAt));
  return lines.join('\n');
}
/** Only the existing verified private operator; no caller-supplied chat target. */
export async function processOwnerTradeNotices(
  queue:TradeQueue,config:SupportConfig,send:typeof telegramSupportSend=telegramSupportSend,
):Promise<{discovered:number;sent:number;retried:number}>{
  if(!config.botToken)return {discovered:0,sent:0,retried:0};
  const discovered=await queue.discover();let sent=0,retried=0;
  for(let i=0;i<10;i++){
    const job=await queue.reserve();
    if(!job)break;
    try{
      await send(config,formatOwnerTradeNotice(job),config.operatorId,undefined,{maxAttempts:1});
    }catch{
      await queue.finalize(job,false,Math.min(3600,30*2**Math.min(7,job.attempt-1)));
      retried++;continue;
    }
    await queue.finalize(job,true,0);sent++;
  }
  return {discovered,sent,retried};
}
