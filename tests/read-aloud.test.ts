import { describe, expect, it } from 'vitest';
import { annotateReadings, readAloudMoveSchema, resumeAt, sortIds } from '../shared/read-aloud';

describe('readings written after words', () => {
  it('adds readings to kanji and foreign words', () => {
    expect(annotateReadings('人間時代は狛治という名前だった、破壊殺という血鬼術を操る鬼は誰？', '狛治=はくじ|血鬼術=けっきじゅつ')).toBe('人間時代は狛治（はくじ）という名前だった、破壊殺という血鬼術（けっきじゅつ）を操る鬼は誰？');
    expect(annotateReadings('2019年11月に公開されたadieuの『ナラタージュ』', 'adieu=アデュー')).toBe('2019年11月に公開されたadieu（アデュー）の『ナラタージュ』');
  });
  it('annotates a repeated word once and keeps readings already in the text', () => {
    expect(annotateReadings('富良野塾と富良野と富良野', '富良野塾=ふらのじゅく|富良野=ふらの')).toBe('富良野塾（ふらのじゅく）と富良野（ふらの）と富良野');
    expect(annotateReadings('立川談洲（たてかわだんす）と山﨑(やまざき)、山﨑', '立川談洲=たてかわだんす|山﨑=やまざき')).toBe('立川談洲（たてかわだんす）と山﨑(やまざき)、山﨑');
    expect(annotateReadings('作品（表の表紙）の表', '表=ひょう')).toBe('作品（表の表紙）の表（ひょう）');
  });
  it('skips blanks, symbols and kana, and drops pitch marks', () => {
    expect(annotateReadings('〇〇には±とヱヴァ、世界〇〇展、箸', '〇〇=まるまる|±=プラスマイナス|ヱヴァ=エヴァ|世界〇〇展=せかいまるまるてん|箸=^は!し')).toBe('〇〇には±とヱヴァ、世界〇〇展（せかいまるまるてん）、箸（はし）');
  });
  it('prefers the question over the shared dictionary', () => {
    expect(annotateReadings('表とBabbage', '表=ひょう', [{ term: '表', reading: 'おもて' }, { term: 'Babbage', reading: 'バベッジ' }])).toBe('表（ひょう）とBabbage（バベッジ）');
    expect(annotateReadings('読みのない文', '')).toBe('読みのない文');
  });
});
describe('order and progress', () => {
  it('sorts numbers in IDs by value', () => {
    expect(sortIds(['q-10', 'q-2', 'q-1', 'p02-1', 'p01-10', 'p01-9'])).toEqual(['p01-9', 'p01-10', 'p02-1', 'q-1', 'q-2', 'q-10']);
    expect(sortIds(['1', '01', '001'])).toEqual(['001', '01', '1']);
  });
  it('resumes at the same place after questions change', () => {
    const at = (ids: string[], question_id: string, completed = 0) => resumeAt(ids, { question_id, completed });
    expect(at(['q-1', 'q-2', 'q-10'], 'q-2')).toEqual({ index: 1, completed: false, progress: 1 });
    expect(at(['q-1', 'q-10'], 'q-2')).toEqual({ index: 1, completed: false, progress: 1 });
    expect(at(['q-1'], 'q-2')).toEqual({ index: 0, completed: false, progress: 0 });
    expect(at(['q-1', 'q-2'], 'q-2', 1)).toEqual({ index: 1, completed: true, progress: 2 });
    expect(at(['q-1', 'q-2', 'q-3'], 'q-2', 1)).toEqual({ index: 2, completed: false, progress: 2 });
    expect(at([], 'q-2', 1).progress).toBe(0);
  });
  it('rejects invalid positions', () => {
    for (const position of [0, -1, 1.5]) expect(readAloudMoveSchema.safeParse({ collection: '', position }).success).toBe(false);
  });
});
