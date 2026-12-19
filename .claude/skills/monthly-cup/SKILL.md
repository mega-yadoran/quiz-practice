---
name: monthly-cup
description: スアールのマンスリーカップなど毎月の大会への対策。参加後の公開問題の取り込み用CSV化と傾向分析、次回大会や時事限定大会の予想問題づくりを行う。「大会の問題をCSVにして分析して」「来月の大会の予想問題を作って」のような依頼で使う。
---

# マンスリーカップ対策（毎月の運用）

毎月の流れは「A. 参加した大会の問題を取り込んで分析する」→「B. 次回大会の予想問題を作る」→「C. ユーザーの採点・指摘を反映する」。この手順書は毎月の結果で育てる前提で、末尾の「傾向メモ」「フィードバック記録」を更新する。

## 0. 読むもの

- [docs/QUESTION_AUTHORING.md](../../../docs/QUESTION_AUTHORING.md) と [docs/QUESTION_GENERATION_PROMPT.md](../../../docs/QUESTION_GENERATION_PROMPT.md)（作問するとき）。
- 直近の分析：`outputs/suahl-monthly-YYYYMM/README.md`（例：[2026年11月](../../../outputs/suahl-monthly-202611/README.md)）。
- 末尾の「傾向メモ」と「フィードバック記録」。

作業ファイルは `.wrangler/quiz-data/runs/<YYYYMMDD>-<名前>/` に置く（Git対象外）。成果物は `outputs/<名前>/` に置き、コミットはユーザーの指示があるときだけ行う。大会の問題・個人の成績は公開リポジトリに入れない前提で扱う。

## A. 参加した大会の問題を取り込んで分析する

### A1. 公開問題を読む

公開問題ページ（例：`https://suahl-net.com/questions/13`）と結果詳細（例：`https://suahl-net.com/events/575/detail`）は**ログインが必要**。アプリ内ブラウザ（ユーザーがログイン済み）で開き、JavaScriptで読む。curlでは `can_view: false` になり本文が取れない。

1. 問題ページを開き、ページ内で `/api/released-questions/<ID>` を取得する。

   ```js
   const j = await (await fetch('/api/released-questions/13', {headers:{Accept:'application/json'}})).json(); window.__rq = j;
   window.__lines = []; j.sets.forEach((s,si)=>{ window.__lines.push('## '+si+' '+s.name+' '+s.question_count);
     s.questions.forEach(q=>window.__lines.push([q.no,q.question_id,q.asked?1:0,q.correct_count,q.wrong_count,q.correct_rate,q.question_text.replace(/\n/g,' '),q.answers.join(' ／ ')].join('\t'))); });
   window.__lines.length
   ```

   続けて `window.__lines.slice(0, 100).join('\n')` のように100行ずつ読む。`correct_rate` はマンスリーカップ全参加者の集計で、その大会で出題されていない問題も含む。
2. 結果詳細ページでは、各ブロックの正誤表をセルのclassで読む（`grid-cell--correct`＝正解、`grid-cell--wrong`＝誤答、`is-unasked`＝未出題、スルー行の印＝誰も正解せず）。

   ```js
   (function(){ return Array.from(document.querySelectorAll('table')).filter(t=>t.querySelector('.grid-name')).map((t,ti)=>{
     const rows=Array.from(t.querySelectorAll('tr')).filter(r=>r.querySelector('.grid-cell')); const n=rows[0].querySelectorAll('.grid-cell').length; const qs=[];
     for(let i=0;i<n;i++){ const c=[],w=[]; let un=false, thr=false; rows.forEach(r=>{ const name=r.querySelector('.grid-name')?.textContent.trim(); const cell=r.querySelectorAll('.grid-cell')[i]; if(!cell) return;
       if(cell.classList.contains('is-unasked')) un=true; if(cell.classList.contains('grid-cell--correct')) c.push(name); else if(cell.classList.contains('grid-cell--wrong')) w.push(name); else if(cell.querySelector('i')) thr=true; });
       qs.push((i+1)+(un?'U':'')+(thr?'T':'')+' o['+c+'] x['+w+']'); } return '## '+ti+'\n'+qs.join('\n'); }).join('\n'); })()
   ```

   ブロックとセットの対応は、ユーザーの正解した問題の答えで照合する（2026年11月は「2R B（2nd A）」セットがSDCの2R Aブロック、FBセットはSDCで未使用だった）。
3. **ブラウザからローカルへの直接転送はできない**（localhostへのfetchはブラウザが遮断、クリップボードはフォーカスがなく失敗）。読んだ内容を下の「タグ付けTSV」として手で書き起こす。

### A2. タグ付けTSVを作り、原文と照合する

列（タブ区切り、1行目は見出し）：

| 列 | 内容 |
| --- | --- |
| `key` | セット略号-番号（例：`R3A-15`、決勝は `FA-04` のように `F` で始める） |
| `rate` | 全体正解率。記録なしは空欄 |
| `me` | 自分の結果：`o` 正解、`xs` 誤答（他者正解）、`xt` 誤答（スルー）、`s` 押さず他者正解、`t` 押さずスルー、`u` 未出題、`n` 別ブロック |
| `major` `minor` | abcの分類（`scripts/quiz-pool/genres.json`）。「地理/中国・四国地方」のような足りない区分は追加してよい |
| `era` | 答えの話題の中心時期：`26`（その年）、`21`（2021〜25）、`11`、`01`、`81`（1981〜2000）、`46`（1946〜80）、`1868`、`OLD`（それ以前）、`G`（時期を問わない） |
| `hook` | 時事の前フリ：`M`（大会の2か月以内）、`Y`（その年のそれ以前・翌年の予定）、`P`（前年）、空欄 |
| `nov` | 開催月ネタ：`N`（その月の行事・記念日・命日など）、`S`（季節）、空欄（列名は月によらず `nov` のまま） |
| `answer` `aliases` | 正解（読み仮名や原語の注記を外す）と別解（`|`区切り）。「何〇〇」と一部を問う問題は空欄部分を正解、全体を別解にする |
| `text` | 問題文。原文のまま（誤字も直さない） |

書き起こしの誤りは、ブラウザで問題文のハッシュを出して照合する。

```js
(async()=>{ const j=await (await fetch('/api/released-questions/13',{headers:{Accept:'application/json'}})).json(); const codes=['R1','R2C','R2B','R2A','R3C','R3B','R3A','R4','FC','FB','FA'];
  const h=s=>{let x=0x811c9dc5;for(let i=0;i<s.length;i++){x^=s.charCodeAt(i);x=Math.imul(x,16777619)>>>0;}return x.toString(16);};
  return j.sets.flatMap((s,si)=>s.questions.map(q=>codes[si]+'-'+String(q.no).padStart(2,'0')+' '+h(q.question_text)+' '+q.correct_rate)).join('\n'); })()
```

結果を `remote-hash.txt` に保存し、`node .claude/skills/monthly-cup/tools/verify-transcription.mjs <TSV> remote-hash.txt` で `bad 0` を確認する（2026年11月は310問すべて一致）。`codes` はその月のセット名に合わせて書き換える。

### A3. 取り込み用CSVにする

`config.json` を作って変換する。

```json
{ "collection": "スアールマンスリーカップ 2026年11月", "idPrefix": "suahl-202611", "sourceUrl": "https://suahl-net.com/questions/13",
  "eventLabel": "SDC（2026-11-23）", "setNames": { "R1": "1R", "FA": "FA" }, "blocks": { "R1": "1R", "FA": "A決勝", "FB": null },
  "hintFix": { "R3C-21": { "remove": ["座=ざ"] } } }
```

```powershell
node .claude/skills/monthly-cup/tools/suahl-to-csv.mjs <TSV> outputs/suahl-monthly-YYYYMM/suahl-monthly-YYYYMM.csv <config.json>
```

- 本文の「漢字（かな）」は自動で読み指定に移る。前の漢字まで拾う誤り（`伊東輝悦=てるよし` など）や、同じ字が別の読みで出る語（`座=ざ` と「座る」）は `hintFix` で直す。英字の固有名（VTuber・HIKAKINなど）は `add` で足す。
- `shared/csv.ts` で解析し、件数・エラー0・書き出しと再解析の一致を確かめる。作問リンタは自作問題向けの基準なので、大会の原文は直さない。

### A4. 分析する

```powershell
node .claude/skills/monthly-cup/tools/analyze.mjs <TSV>
```

ジャンル・小ジャンル、時期（大会日からの距離）、時事、開催月ネタ、正解率の帯、文字数、読点数、構文の型、答えの種類、自分の結果（ジャンル別・時事有無）、30%未満の問題を出す。レポートは `outputs/suahl-monthly-YYYYMM/README.md` に、CSVの説明→出題傾向→対策→自分の結果→「周辺も覚えると得なテーマ」の順で書く。ユーザーは**自分の得意不得意より傾向と対策を重視**する。

- 「押さずに他の人が正解」は易しい問題での速さ負けが多い（2026年11月は平均正解率84%）。知識不足の判断にはスルーと誤答を使う。
- 前月分のレポートと比べ、変わった点を「傾向メモ」に追記する。

## B. 予想問題を作る

### B1. 配分を決める

傾向メモの最新の配分を目安にする。2026年11月の実績では、生活26%・言葉12%・芸能10%・科学10%・地理9%・漫画アニメゲーム8%・公民7%・スポーツ6%、教養系（日本史・世界史・文学・芸術）は計12%。時事は14%（大会の前月・前々月が中心）、開催月ネタは8%、正解率80%以上の基礎問題が半分。

時事限定大会（例：「2026年の時事」）は、ニュースそのものを答えにする問題と、ニュースを前フリに定番の答えを問う問題を混ぜる（スアールの時事の約4割は後者）。

- **大会名と日付は最初にユーザーへ確認する。** マンスリーカップ（全ジャンル）とスアール2026カップのような特別大会を取り違えやすい。2026年12月は、マンスリーカップが12月17〜21日、2026カップが12月26〜27日にあった。
- 予想問題は、時事と開催月ネタを実績より厚くしてよい。予想が当たりやすいのはこの2つで、一般知識は予想しにくいため。2026年12月の予想問題は、時事34%・12月ネタ15%にした。
- 前回の予想問題の再掲は、メモに `[再掲：<元ID接頭辞>]` と書いて区別する。取り込み済みのユーザーには、同じ問題が別IDで重複する。

### B1a. 話題の新しさの締め切りを決める

前回大会で最も新しかった話題と開催日の距離から決める。

- 2026年11月大会（11月23日開催）の最新の話題は、次の2種類だった。
  - 結果を知らないと答えられない話題：11月3日（20日前）。ゴジラ新作の公開、アメリカ中間選挙。
  - 予定どおりの行事で、答えが前から分かるもの：11月19日（4日前）。APEC首脳会議の開催地・深圳。
- そのため、12月18日の大会では2026年11月30日までの出来事に絞った。12月に入ってからの結果（M-1、流行語大賞の受賞語、今年の漢字）は入れない。予定行事でも、結果ではなく答えが前から決まっているもの（開催地、周年、ノミネート）だけを使う。
- 毎月、前回大会の最新の話題を「傾向メモ」に記録し、この距離を更新する。

### B2. 題材を集める

- 時事は Wikipedia の年の記事が網羅的：`npm run quiz:pool -- facts YYYY年の日本 --chars 200000`、`facts YYYY年 --chars 120000`。月ごとの節と、末尾の文化・スポーツ・周年の節が使える。事件・逮捕・判決などは `grep -v` で除いてから読む。主要大会は個別記事（W杯・五輪の日本選手団など）を同じ `facts` にまとめて渡す。
- 表（メダリスト一覧など）は本文に出ないので WebSearch で補う。
- **年の記事には未来の日付や裏付けの弱い記述が混ざる**（2026-11-25時点で「11月29日」の項目があった）。出典付きで複数の記事が一致するものを使い、迷うものは外す。
- 開催月ネタは「その月の行事・記念日・命日・旬・季節の天文現象」を一覧にしてから選ぶ。
- 過去の大会と同じ答えは避ける：`outputs/suahl-monthly-*/` のCSVの答えと照合する。

### B3. 書く

指示書に従い、次のスアール型を混ぜる：前フリ1〜2個＋決め手、「何〇〇」と答えの一部を問う形、共通項（「A、B、Cに共通する」）、「〜に対して」の対比、「ある〇〇を用いて」、言語指定（英語で・和製英語で）、少数の「ずばり」・パラレル（「Aは〜ですが、Bは？」）。

- 時間は西暦で書く（作問ガイドG1）。スアールの「先月（2026年10月）」は「2026年10月」と書く。
- 場所の答えも「どこ」ではなく「何」で問う（スアールは「どこ」を使うが、作問ガイドを優先）。
- 下書きは `draft.tsv`（列：`major minor answer aliases src hints note text`）。`src` は `config.sources` のキー、URL、`wp:記事名`（日本語版Wikipediaへ展開）を `|` 区切り。メモには `[時事]` `[12月]` のような区分のタグを付けて、README の集計に使う。
- タブの混入を避けるため、下書きは JS の配列（`[major, minor, answer, aliases, src, hints, note, text]`）で書いて TSV に変換してもよい（2026年12月の `.wrangler/quiz-data/runs/20261216-monthly-202612/build-draft.mjs`）。
- 答えの字面が出やすい型：「〜の滝」「〜運河」「〜流星群」「〜ウイルス」のように答えの末尾が一般語のときは、問いの結びを「瀑布」「水路」「天文現象」「病原体」などに言い換える。問題文で紹介した別名（「ひりょうず」「ふく」）は別解に入れない。

```powershell
node .claude/skills/monthly-cup/tools/draft-to-csv.mjs <draft.tsv> <出力CSV> <config.json>
npm run lint:questions -- <出力CSV> --profile suahl
```

- `--profile suahl` は読み上げ45〜90字・読点2個までを許す（2026年11月の310問の10〜90%点が47〜89字、読点2個が36%）。答えに含まれる一般カテゴリ語（空港・高校など）や必要な固有名の重なりは、理由付きで `<CSV名>.lint-allow.json` に登録する。
- 文字数の確認：`npx tsx .claude/skills/monthly-cup/tools/length-stats.ts <CSV>`。2026年11月のスアールは中央値67字・25%点56字・75%点78字。

### B4. 事実確認して渡す

- 作問とは別に1問ずつ、出典（Wikipedia本文・報道）と照らす。自分の知識で足した手がかり（監督名・対戦相手など）は特に WebSearch で確認する。
- `outputs/<名前>/` に CSV・除外ファイル・README（答えを伏せた問題一覧）を置く。

## C. フィードバックを反映する

ユーザーの採点・指摘は「フィードバック記録」に日付付きで残す。作問全般に効く指摘は作問ガイドにも反映する。1回の指摘を絶対の規則にしない。

## 傾向メモ

### 2026年11月（SDC - スアールデビューカップ、2026-11-23、310問）

- 生活が26%と突出し、企業・商品・ブランド・美容が約1割。ロゴ・マスコット・CMを手がかりにする問題が多い。答えの種類では企業・商品名の平均正解率が58%で最も低い。
- 文末は「何でしょう」51%、「何という」21%、「誰」10%、「どこ」5%。「何〇〇」型は平均正解率82%と易しい。
- 時事は14%で、4R（30問中9問）と決勝に集中。そのうち9〜10月の話題が24問で、大会当月より前月・前々月が多い。
- 最も新しい話題：結果が要るものは11月3日（開催20日前）、予定行事の開催地は11月19日（4日前）。
- 開催月（11月）の話題が25問（8%）：行事・記念日・命日・季節。毎月の固定テーマとみてよい。
- 差がつくのは1〜15年前の現代的な話題と、2か月以上前のその年の時事（平均53〜60%）。平成前半までのポップカルチャーは80%前後と易しい。
- 詳細：[outputs/suahl-monthly-202611/README.md](../../../outputs/suahl-monthly-202611/README.md)

## フィードバック記録

- 2026-11-25：「2026年の時事」限定大会向けに予想100問を作成（`outputs/jiji2026-100-20261125/`）。ユーザーの採点・指摘待ち。
- 2026-12-16：2026年12月18日のマンスリーカップ向けに予想200問を作成（`outputs/suahl-yosou-202612/`）。締め切りは2026年11月30日、時事68問・12月ネタ29問・前回からの再掲29問。読み上げ字数の中央値は61字でスアールより6字短い。ユーザーの採点・指摘待ち。
  - 指摘：最初は対象をスアール2026カップと取り違えた。ユーザーが「マンスリーカップ、12月18日」と訂正した（→B1に大会確認を追加）。
  - 指摘：新しすぎる話題（例：M-1のファイナリスト）は除いてほしい（→B1aを追加）。

## 改善候補

- 公開問題の書き起こしが手作業。ブラウザからローカルへ渡す手段が見つかれば置き換える。
- 読み指定（readingHints）は `codex/speech-readings` の機能で、本番が対応するまで取り込み時に無視される。
- 分析の時期・時事・開催月のタグは手で付けている。月をまたいで基準がぶれないよう、迷った例をここに追記する。
