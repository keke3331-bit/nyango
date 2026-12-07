// CatMeows から「声色の標準化に使う平均・ばらつき」と「学習方式の精度」を計算して data/model_stats.json に書き出す
// 事前に tools/build_vectors.html で data/catmeows_vec.* を作っておくこと
// 実行: node tools/build_stats.mjs
import fs from 'fs';
import { melFeatures, MEL_DIM } from '../analysis.js';
import { combine, predict } from '../learn.js';

const meta = JSON.parse(fs.readFileSync('data/catmeows.json'));
const raw = fs.readFileSync('data/catmeows.bin');
const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2);
const vm = JSON.parse(fs.readFileSync('data/catmeows_vec.json'));
const vb = fs.readFileSync('data/catmeows_vec.bin');
const MAP = { F: 'food', B: 'pet', I: 'stress' };

const mels = meta.items.map((it) => {
  const s = new Float32Array(it.n);
  for (let j = 0; j < it.n; j++) s[j] = pcm[it.o + j] / 32768;
  return melFeatures(s, meta.sr);
});
const melMean = new Array(MEL_DIM).fill(0), melSd = new Array(MEL_DIM).fill(0);
for (const m of mels) m.forEach((x, j) => { melMean[j] += x / mels.length; });
for (const m of mels) m.forEach((x, j) => { melSd[j] += (x - melMean[j]) ** 2 / mels.length; });
for (let j = 0; j < MEL_DIM; j++) melSd[j] = Math.sqrt(melSd[j]) || 1;
const stats = { melMean, melSd };

const items = meta.items.map((it, i) => ({
  label: MAP[it.c], cat: it.cat,
  vec: combine(mels[i], vb.subarray(i * vm.dim, (i + 1) * vm.dim), stats),
}));

// 同じ猫の中で学習した場合（＝自分の猫専用で学習したときの目安）
let ok = 0, n = 0, maj = 0;
const byCat = {};
for (const x of items) (byCat[x.cat] = byCat[x.cat] || []).push(x);
for (const arr of Object.values(byCat)) {
  if (new Set(arr.map((a) => a.label)).size < 2) continue;
  const c = {}; arr.forEach((a) => { c[a.label] = (c[a.label] || 0) + 1; });
  maj += Math.max(...Object.values(c));
  arr.forEach((x, i) => { n++; if (predict(x.vec, arr.filter((_, j) => j !== i)).label === x.label) ok++; });
}
// ほかの猫のデータだけで学習した場合
let ok2 = 0;
for (const x of items) if (predict(x.vec, items.filter((p) => p.cat !== x.cat), 7).label === x.label) ok2++;
const cnt = {}; items.forEach((x) => { cnt[x.label] = (cnt[x.label] || 0) + 1; });

const out = {
  melMean: melMean.map((x) => +x.toFixed(5)), melSd: melSd.map((x) => +x.toFixed(5)),
  benchmark: {
    sameCat: +(ok / n).toFixed(3), sameCatMajority: +(maj / n).toFixed(3),
    otherCats: +(ok2 / items.length).toFixed(3), otherCatsMajority: +(Math.max(...Object.values(cnt)) / items.length).toFixed(3),
    clips: items.length, cats: Object.keys(byCat).length,
  },
  source: meta.source, license: meta.license,
};
fs.writeFileSync('data/model_stats.json', JSON.stringify(out));
console.log(out.benchmark);
