// 学習（似た鳴き声さがし）: 自分の猫の録音に「正解の状況」を付けて覚え、次の鳴き声を近いものから推定する
// 公開データ CatMeows（21匹・440件）は、特徴のそろえ方（標準化）と方式の選定・精度確認に使っている
import { MEL_DIM } from './analysis.js';

export const LABELS = {
  food: '🍚 ごはん前', door: '🚪 ドア・窓の前', pet: '🤲 撫でている', back: '🏠 帰宅・留守番後', stress: '🏥 病院・知らない場所',
};
export const MIN_PER_LABEL = 3;
const K = 3;
const YAMNET_WEIGHT = 3; // CatMeows での検証で最も当たった重み

// ---------- ベクトル ----------
export function quantize(v) {
  const q = new Uint8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.round(Math.max(0, Math.min(1, v[i])) * 255);
  return q;
}
/** 声色（メル帯域を公開データの平均・ばらつきで標準化）＋ YAMNet・鳴き方の特徴 → 長さ1のベクトル */
export function combine(mel, q, stats) {
  const v = new Float32Array(MEL_DIM + q.length);
  for (let i = 0; i < MEL_DIM; i++) v[i] = (mel[i] - stats.melMean[i]) / stats.melSd[i];
  for (let i = 0; i < q.length; i++) v[MEL_DIM + i] = (q[i] / 255) * YAMNET_WEIGHT;
  let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export async function loadStats(base = './data') {
  return (await fetch(`${base}/model_stats.json`)).json();
}

// ---------- 推定（重み付きk近傍） ----------
export function predict(vec, pool, k = K) {
  if (!pool.length) return null;
  const top = pool.map((p) => ({ p, s: dot(vec, p.vec) })).sort((a, b) => b.s - a.s).slice(0, k);
  const scores = {}; let total = 0;
  for (const { p, s } of top) {
    const w = Math.max(0, s) + 1e-6;
    scores[p.label] = (scores[p.label] || 0) + w; total += w;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  return { label: ranked[0][0], share: ranked[0][1] / total, ranked, topSim: top[0].s };
}

/** 学習に使える状況（3件以上たまった状況）だけで当てる */
export function usablePool(items) {
  const c = counts(items);
  return items.filter((x) => c[x.label] >= MIN_PER_LABEL);
}
export function counts(items) {
  const c = {}; for (const x of items) c[x.label] = (c[x.label] || 0) + 1; return c;
}

/** 1件ずつ抜いて残りで当てる（自分の猫のデータでの精度チェック） */
export function evaluate(items) {
  const pool = usablePool(items);
  const labels = new Set(pool.map((x) => x.label));
  if (labels.size < 2) return null;
  let ok = 0;
  pool.forEach((x, i) => {
    const r = predict(x.vec, pool.filter((_, j) => j !== i));
    if (r && r.label === x.label) ok++;
  });
  const c = counts(pool);
  return { acc: ok / pool.length, n: pool.length, labels: labels.size, majority: Math.max(...Object.values(c)) / pool.length };
}

// ---------- 端末内の保存（IndexedDB） ----------
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('nyango', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('samples', { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('samples', mode);
    const req = fn(t.objectStore('samples'));
    t.oncomplete = () => res(req?.result);
    t.onerror = () => rej(t.error);
  });
}
export const addSample = (label, mel, q) =>
  tx('readwrite', (s) => s.add({ label, at: Date.now(), mel: Array.from(mel), q: Array.from(q) }));
export async function listSamples(stats) {
  const rows = (await tx('readonly', (s) => s.getAll())) || [];
  return rows.map((r) => ({ id: r.id, label: r.label, at: r.at, vec: combine(r.mel, r.q, stats) }));
}
export const deleteSample = (id) => tx('readwrite', (s) => s.delete(id));
export const clearSamples = () => tx('readwrite', (s) => s.clear());

export async function exportSamples() {
  const rows = (await tx('readonly', (s) => s.getAll())) || [];
  return JSON.stringify({ app: 'nyango', version: 2, samples: rows.map(({ label, at, mel, q }) => ({ label, at, mel, q })) });
}
export async function importSamples(text) {
  const data = JSON.parse(text);
  if (data.app !== 'nyango' || !Array.isArray(data.samples)) throw new Error('にゃん語ほんやくの学習データではありません');
  let n = 0;
  for (const s of data.samples) {
    if (!LABELS[s.label] || s.mel?.length !== MEL_DIM || !Array.isArray(s.q)) continue;
    await tx('readwrite', (st) => st.add({ label: s.label, at: s.at, mel: s.mel, q: s.q }));
    n++;
  }
  return n;
}
