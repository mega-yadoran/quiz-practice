/// <reference types="node" />
import path from 'node:path';
import { createRequire } from 'node:module';
import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';

export function loadTokenizer(): Promise<Tokenizer<IpadicFeatures>> {
  const dicPath = path.join(path.dirname(createRequire(import.meta.url).resolve('kuromoji/package.json')), 'dict');
  return new Promise((resolve, reject) => kuromoji.builder({ dicPath }).build((err, t) => err ? reject(err) : resolve(t)));
}
