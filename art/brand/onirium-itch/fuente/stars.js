function stars(el,n,seed){let s=seed;const r=()=>(s=(s*16807)%2147483647)/2147483647;
const W=el.clientWidth,H=el.clientHeight;let h='';for(let i=0;i<n;i++){const sz=r()<.85?1.2:2.2;const o=.25+r()*.6;
h+=`<i style="position:absolute;left:${r()*W}px;top:${r()*H}px;width:${sz}px;height:${sz}px;border-radius:50%;background:#fff;opacity:${o}"></i>`}el.innerHTML=h}
