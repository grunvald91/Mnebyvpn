'use strict';
(() => {
const cv=document.getElementById('network-animation'),ctx=cv.getContext('2d');
if(!ctx)return;
const home=document.querySelector('.home-dashboard'),view=document.getElementById('home');
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
function shouldAnimate(){return document.visibilityState==='visible'&&!view.classList.contains('hidden')&&home.classList.contains('is-active')&&!reduced.matches;}
const IMG_W=941,IMG_H=1672;
// Координаты узлов на исходном world.webp (941×1672).
const N=[[432,565],[544,500],[640,533],[720,490],[810,510],[920,539],[710,580],[864,616],[592,622]];
const L=[[0,4],[1,5],[2,6],[0,8],[3,7],[1,8],[4,7],[0,6],[2,5]];
let glow=0,w=0,h=0,dpr=1,raf=0,scale=1,dx=0,dy=0;
function computeTransform(){
  const vw=view.clientWidth||window.innerWidth||440;
  const vh=view.clientHeight||window.innerHeight||520;
  w=cv.clientWidth||vw;h=cv.clientHeight||vh;
  scale=Math.max(vw/IMG_W,vh/IMG_H);
  dx=(vw-IMG_W*scale)/2;
  const minDy=vh-IMG_H*scale;
  // Stitch framing: object-position 50% 6% so upper rocky opening sits cleanly inside view.
  dy=Math.max(minDy,Math.min(0,(vh-IMG_H*scale)*0.06));
  view.style.backgroundSize=`${(IMG_W*scale).toFixed(1)}px ${(IMG_H*scale).toFixed(1)}px`;
  view.style.backgroundPosition=`${dx.toFixed(1)}px ${dy.toFixed(1)}px`;
}
function resize(){dpr=Math.min(2,devicePixelRatio||1);computeTransform();cv.width=w*dpr;cv.height=h*dpr;ctx.setTransform(dpr,0,0,dpr,0,0)}
window.addEventListener('resize',resize);resize();
function bez(a,b,t,lift){const mx=(a[0]+b[0])/2,my=(a[1]+b[1])/2-lift,u=1-t;
  return[u*u*a[0]+2*u*t*mx+t*t*b[0],u*u*a[1]+2*u*t*my+t*t*b[1]]}
function frame(ms){
  raf=0;
  if (!shouldAnimate()) { glow=0; ctx.clearRect(0,0,w,h); return; }
  const on=true,t=ms/1000,s=scale;
  glow+=((on?1:0)-glow)*.05;
  ctx.clearRect(0,0,w,h);
  if(glow>.01){
    ctx.globalCompositeOperation='lighter';ctx.lineCap='round';
    L.forEach((l,i)=>{let A=N[l[0]],B=N[l[1]];if(i%2)[A,B]=[B,A];
      const d=Math.hypot(A[0]-B[0],A[1]-B[1]),lift=d*.3,cyc=(t*(.3+.03*(i%3))+i*.19)%1.6,head=Math.min(cyc,1),fade=cyc>1?Math.max(0,1-(cyc-1)/.6):1;
      let prev=null;
      for(let k=0;k<=40;k++){const u=k/40,p=bez(A,B,u,lift),lit=u<=head,tr=lit?.3+.7*Math.pow(u/Math.max(head,.01),2):0;
        if(prev){ctx.strokeStyle=`rgba(60,230,255,${(lit?tr*fade:.09)*glow})`;ctx.lineWidth=(lit?1.4+1.6*tr:1)*s*1.4;ctx.shadowColor='#27e6ff';ctx.shadowBlur=lit?12*fade:0;
          ctx.beginPath();ctx.moveTo(prev[0]*s+dx,prev[1]*s+dy);ctx.lineTo(p[0]*s+dx,p[1]*s+dy);ctx.stroke()}
        prev=p}
      if(cyc<=1){const p=bez(A,B,head,lift);ctx.shadowBlur=20;ctx.fillStyle=`rgba(210,252,255,${glow})`;ctx.beginPath();ctx.arc(p[0]*s+dx,p[1]*s+dy,3.2*s*1.4,0,7);ctx.fill()}
    });
    N.forEach((p,i)=>{const a=.55+.45*Math.sin(t*3+i*1.7);ctx.shadowBlur=14;ctx.fillStyle=`rgba(120,240,255,${a*glow})`;ctx.beginPath();ctx.arc(p[0]*s+dx,p[1]*s+dy,3*s*1.4,0,7);ctx.fill()});
    ctx.shadowBlur=0;ctx.globalCompositeOperation='source-over'}
  raf=requestAnimationFrame(frame)}

function sync(){if(!view.classList.contains('hidden'))resize();if(shouldAnimate()){if(!raf)raf=requestAnimationFrame(frame);}else{if(raf)cancelAnimationFrame(raf);raf=0;glow=0;ctx.clearRect(0,0,w,h);}}
new MutationObserver(sync).observe(home,{attributes:true,attributeFilter:['class']});
new MutationObserver(sync).observe(view,{attributes:true,attributeFilter:['class']});
document.addEventListener('visibilitychange',sync);reduced.addEventListener('change',sync);sync();
})();
