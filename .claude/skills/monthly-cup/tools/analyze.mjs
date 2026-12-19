// マンスリーカップの分析。使い方: node analyze.mjs <タグ付けTSV>（列はSKILL.mdの「タグ付けTSV」）
import fs from 'node:fs';
const rows = fs.readFileSync(process.argv[2],'utf8').replace(/\r/g,'').split('\n').filter(Boolean);
const head = rows.shift().split('\t');
const D = rows.map(l => Object.fromEntries(l.split('\t').map((v,i)=>[head[i],v])));
D.forEach(d=>{ d.set=d.key.split('-')[0]; d.r = d.rate===''?null:+d.rate; d.final=/^F/.test(d.set); d.len=[...d.text.replace(/[（(][^）)]*[）)]/g,'')].length; });
const cnt=(arr,f)=>{const m={};arr.forEach(d=>{const k=f(d);m[k]=(m[k]||0)+1;});return Object.entries(m).sort((a,b)=>b[1]-a[1]);};
const avg=a=>{a=a.filter(x=>x!=null);return a.length?(a.reduce((s,x)=>s+x,0)/a.length).toFixed(1):'-';};
const pct=(n,t)=>(100*n/t).toFixed(0)+'%';
const N=D.length;
console.log('== major'); for(const [k,v] of cnt(D,d=>d.major)) { const g=D.filter(d=>d.major===k); console.log(k,v,pct(v,N),'avgRate',avg(g.map(d=>d.r)),'final',g.filter(d=>d.final).length); }
console.log('== minor top'); console.log(cnt(D,d=>d.major+'/'+d.minor).slice(0,25).map(x=>x.join(':')).join('  '));
console.log('== era'); for(const [k,v] of cnt(D,d=>d.era)) console.log(k,v,pct(v,N),'avg',avg(D.filter(d=>d.era===k).map(d=>d.r)));
console.log('== hook'); for(const [k,v] of cnt(D,d=>d.hook||'-')) console.log(k,v,pct(v,N),'avg',avg(D.filter(d=>(d.hook||'-')===k).map(d=>d.r)));
console.log('== nov'); for(const [k,v] of cnt(D,d=>d.nov||'-')) console.log(k,v,pct(v,N));
console.log('== hook by set'); console.log(cnt(D.filter(d=>d.hook),d=>d.set).map(x=>x.join(':')).join(' '));
const recent = d => ['26','21','11'].includes(d.era) || d.hook;
console.log('modern(era>=2011 or hook)', D.filter(recent).length, 'timeless G', D.filter(d=>d.era==='G').length, 'OLD+1868', D.filter(d=>['OLD','1868'].includes(d.era)).length);
console.log('== difficulty'); const bands=[[80,101,'>=80'],[50,80,'50-80'],[0,50,'<50']]; for(const [lo,hi,n] of bands){const g=D.filter(d=>d.r!=null&&d.r>=lo&&d.r<hi); console.log(n,g.length);}
console.log('== length', (()=>{const l=D.map(d=>d.len).sort((a,b)=>a-b);return [l[0],l[Math.floor(l.length/2)],l[l.length-1], 'mean', avg(l)];})());
console.log('len by set', [...new Set(D.map(d=>d.set))].map(s=>s+':'+avg(D.filter(d=>d.set===s).map(d=>d.len))+'/'+avg(D.filter(d=>d.set===s).map(d=>d.r))).join(' '));
const commas = d => (d.text.replace(/「[^」]*」|『[^』]*』|（[^）]*）|\([^)]*\)/g,'').match(/、/g)||[]).length;
console.log('commas', cnt(D,d=>commas(d)).map(x=>x.join(':')).join(' '));
const pats = {
  '何というでしょう/何と言う': /何と(いう|言う)でしょう/,
  '何でしょう': /は何でしょう？$/,
  '誰でしょう': /誰でしょう？$/,
  'どこでしょう': /どこでしょう？$/,
  '「何〜」部分空欄': /「[^」]*何[^」]*」/,
  'ですが（パラレル）': /ですが、/,
  '共通': /共通/,
  'といえば/いずれも': /といえば|いずれも/,
  '【】注記': /^【/,
  'N択': /択問題/,
  '対比「〜に対して」': /に対して/,
  '例え・ある〜を用いて': /例え|ある[^、]{1,6}を(用|使)/,
  '字数指定（漢字N文字等）': /(漢字|カタカナ)[0-9０-９一二三四]+(文字|字)|漢字[一二1-9１-９]文字/,
  '言語指定（英語で等）': /(英語|フランス語|イタリア語|ドイツ語|ロシア語|韓国語|和製英語|中国語)(で|の|を)/,
  '語源・意味の手がかり': /意味がある|という意味|に由来|由来する|ちなんで|名前の由来/,
  '数字・年号の手がかり': /[0-9０-９]{4}年/,
  '一般に/俗に': /一般に|俗に/,
  '時事語（今年/先月等）': /今年|先月|今月|来月|来年|昨年|今年度|来年度/,
  'ずばり': /ずばり/,
};
console.log('== patterns'); for (const [k,re] of Object.entries(pats)) { const g=D.filter(d=>re.test(d.text)); console.log(k, g.length, pct(g.length,N), 'avg', avg(g.map(d=>d.r))); }
console.log('== answer type');
const atype = d => /誰でしょう/.test(d.text)?'人名':/どこでしょう|都市|都道府県|国はどこ|市はどこ|島はどこ/.test(d.text)?'地名':/(作品|小説|漫画|映画|ドラマ|曲|楽曲|ゲーム|アニメ|シリーズ|童謡)は何でしょう/.test(d.text)?'作品名':/(企業|ブランド|メーカー|チェーン|店|サービス|サイト|クリニック|ソーシャルメディア|ツール)は何でしょう|はどこでしょう/.test(d.text)?'企業・商品':'事物・用語';
for(const [k,v] of cnt(D,atype)) console.log(k,v,pct(v,N),'avg',avg(D.filter(d=>atype(d)===k).map(d=>d.r)));
// yado
const Y = D.filter(d=>!['n','u'].includes(d.me));
console.log('== me asked in own blocks', Y.length, cnt(Y,d=>d.me).map(x=>x.join(':')).join(' '));
console.log('me by major (o / x / s=missed others got / t=through)');
for (const [k] of cnt(Y,d=>d.major)) { const g=Y.filter(d=>d.major===k); const c=s=>g.filter(d=>s.includes(d.me)).length; console.log(k, g.length, 'o',c(['o']),'x',c(['xs','xt']),'s',c(['s']),'t',c(['t'])); }
console.log('me by modernity'); for (const [n,f] of [['modern',recent],['notmodern',d=>!recent(d)]]) { const g=Y.filter(f); const c=s=>g.filter(d=>s.includes(d.me)).length; console.log(n,g.length,'o',c(['o']),'x',c(['xs','xt']),'s',c(['s']),'t',c(['t'])); }
console.log('me by hook'); for (const [n,f] of [['hook',d=>d.hook],['nohook',d=>!d.hook]]) { const g=Y.filter(f); const c=s=>g.filter(d=>s.includes(d.me)).length; console.log(n,g.length,'o',c(['o']),'x',c(['xs','xt']),'s',c(['s']),'t',c(['t'])); }
console.log('me correct answers by rate avg', avg(Y.filter(d=>d.me==='o').map(d=>d.r)), 'missed s avg', avg(Y.filter(d=>d.me==='s').map(d=>d.r)));
console.log('== s list'); Y.filter(d=>d.me==='s').forEach(d=>console.log(d.key,d.major,d.minor,d.era,d.hook,d.r,d.answer));
console.log('== x/t list'); Y.filter(d=>['xs','xt','t'].includes(d.me)).forEach(d=>console.log(d.me,d.key,d.major,d.minor,d.r,d.answer));
const dist = d => d.hook==='M'?'a:2か月以内':(d.hook==='Y'||d.hook==='P')?'b:2か月〜1年半':({'26':'b:2か月〜1年半','21':'c:1〜5年前','11':'d:6〜15年前','01':'e:16〜25年前','81':'f:26〜45年前','46':'g:46〜80年前','1868':'h:80年以上前','OLD':'h:80年以上前','G':'z:時期を問わない'})[d.era];
const m={}; D.forEach(d=>{const k=dist(d); (m[k]=m[k]||[]).push(d.r);});
for (const k of Object.keys(m).sort()) { const a=m[k].filter(x=>x!=null); console.log(k, m[k].length, (100*m[k].length/D.length).toFixed(0)+'%', 'avg', (a.reduce((s,x)=>s+x,0)/a.length).toFixed(1)); }
console.log('== <30%'); D.filter(d=>d.r!=null&&d.r<30).sort((a,b)=>a.r-b.r).forEach(d=>console.log(d.r,d.key,d.major,d.minor,d.era,d.hook,d.answer));
console.log('== nov list', D.filter(d=>d.nov).map(d=>d.answer+'('+d.me+')').join(' / '));
