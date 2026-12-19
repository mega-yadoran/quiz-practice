// 手で起こしたTSVとサイトのAPIの問題文を照合する。使い方: node verify-transcription.mjs <タグ付けTSV> <remote-hash.txt>
import fs from 'node:fs';
const [tsv, remote] = process.argv.slice(2);
function h(s){let x=0x811c9dc5;for(let i=0;i<s.length;i++){x^=s.charCodeAt(i);x=Math.imul(x,16777619)>>>0;}return x.toString(16);}
const rows = fs.readFileSync(tsv,'utf8').replace(/\r/g,'').split('\n').filter(Boolean).slice(1).map(l=>l.split('\t'));
const rem = new Map(fs.readFileSync(remote,'utf8').trim().split('\n').map(l=>{const [k,hh,r]=l.split(' ');return [k,{hh,r}];}));
let bad=0;
for (const r of rows){ if(r.length!==11){console.log('COLS',r[0],r.length);bad++;continue;}
  const m=rem.get(r[0]); if(!m){console.log('MISSING',r[0]);bad++;continue;}
  if(h(r[10])!==m.hh){console.log('TEXT',r[0]);bad++;}
  const rr = m.r==='null'?'':m.r; if(r[1]!==rr){console.log('RATE',r[0],r[1],rr);bad++;}
}
console.log('rows',rows.length,'remote',rem.size,'bad',bad);
