// 取り込み用CSVの読み上げ字数（リンタと同じ数え方）と読点数の分布を出す。使い方: npx tsx .claude/skills/monthly-cup/tools/length-stats.ts <CSV>
import fs from 'node:fs';
import { parseQuestionsCsv } from '../../../../shared/csv';
import { spokenLength, quotedMask } from '../../../../scripts/quiz-lint/rules';
const { questions } = parseQuestionsCsv(fs.readFileSync(process.argv[2],'utf8'));
const L = questions.map(q=>spokenLength(q).length).sort((a,b)=>a-b); const p=(x:number)=>L[Math.floor(x*(L.length-1))];
const C:Record<number,number>={}; for (const q of questions){ const m=quotedMask(q.text); let c=0; for(let i=0;i<q.text.length;i++) if(q.text[i]==='、'&&!m[i]) c++; C[c]=(C[c]||0)+1; }
console.log('p10',p(.1),'p25',p(.25),'p50',p(.5),'p75',p(.75),'p90',p(.9),'min',L[0],'max',L[L.length-1],'commas',C);
