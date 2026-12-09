// 鳴き声の音響特徴（長さ・回数・ピッチの上がり下がり）と、意図の推定ロジック
// ブラウザ／Node の両方で動くように、DOM には依存しない

const CAT_LABELS = ['Meow', 'Purr', 'Hiss', 'Caterwaul', 'Cat'];

/** MediaPipe の結果（窓ごとの分類）から、猫関連ラベルの最大スコアと全体の上位ラベルを集計 */
export function aggregateClassification(results) {
  const best = {};
  for (const r of results || []) {
    const cats = r?.classifications?.[0]?.categories || [];
    for (const c of cats) {
      const name = c.categoryName;
      if (!(name in best) || c.score > best[name]) best[name] = c.score;
    }
  }
  const cat = {};
  for (const l of CAT_LABELS) cat[l] = best[l] || 0;
  const top = Object.entries(best).sort((a, b) => b[1] - a[1])[0] || ['Silence', 0];
  return { cat, top: { name: top[0], score: top[1] }, all: best };
}

/** YAMNet の窓ごとの全クラススコア（521個）を、猫らしい窓を重く見て平均する */
export const YAMNET_DIM = 521;
export function yamnetVector(results) {
  const rows = [];
  for (const r of results || []) {
    const v = new Float32Array(YAMNET_DIM);
    for (const c of r?.classifications?.[0]?.categories || []) {
      if (c.index >= 0 && c.index < YAMNET_DIM) v[c.index] = c.score;
    }
    let w = 0;
    for (const c of r?.classifications?.[0]?.categories || []) {
      if (CAT_LABELS.includes(c.categoryName)) w = Math.max(w, c.score);
    }
    rows.push({ v, w });
  }
  const out = new Float32Array(YAMNET_DIM);
  if (!rows.length) return out;
  const catRows = rows.filter((r) => r.w >= 0.1);
  const use = catRows.length ? catRows : rows;
  let tw = 0;
  for (const r of use) {
    const w = catRows.length ? r.w : 1;
    tw += w;
    for (let i = 0; i < YAMNET_DIM; i++) out[i] += r.v[i] * w;
  }
  for (let i = 0; i < YAMNET_DIM; i++) out[i] /= tw;
  return out;
}

/** 学習用の特徴ベクトル（各要素 0〜1）。YAMNet スコアの平方根＋鳴き方の特徴 */
export const ACOUSTIC_WEIGHT = 0.5;
export const VECTOR_DIM = YAMNET_DIM + 6;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
export function buildVector(yv, feat) {
  const v = new Float32Array(VECTOR_DIM);
  for (let i = 0; i < YAMNET_DIM; i++) v[i] = Math.sqrt(Math.max(0, yv[i]));
  const a = [
    clamp01(feat.mainDuration / 2),
    clamp01(feat.callCount / 5),
    feat.meanPitch ? clamp01((feat.meanPitch - 200) / 1000) : 0,
    feat.contour === 'unknown' ? 0.5 : clamp01((feat.slope + 12) / 24),
    clamp01(feat.voicedRatio),
    clamp01(feat.loudness * 2),
  ];
  a.forEach((x, i) => { v[YAMNET_DIM + i] = x * ACOUSTIC_WEIGHT; });
  return v;
}

/** 声色の特徴：16kHz にそろえてからメル帯域（32本）の平均とばらつき → 64個。音量差は打ち消す */
export const MEL_DIM = 64;
function to16k(samples, sr) {
  if (sr === 16000) return samples;
  const r = sr / 16000, n = Math.floor(samples.length / r), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * r), b = Math.max(a + 1, Math.floor((i + 1) * r));
    let s = 0; for (let j = a; j < b; j++) s += samples[j]; out[i] = s / (b - a);
  }
  return out;
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, h = len / 2;
    for (let i = 0; i < n; i += len) for (let j = 0; j < h; j++) {
      const c = Math.cos(ang * j), s = Math.sin(ang * j);
      const vr = re[i + j + h] * c - im[i + j + h] * s, vi = re[i + j + h] * s + im[i + j + h] * c;
      re[i + j + h] = re[i + j] - vr; im[i + j + h] = im[i + j] - vi; re[i + j] += vr; im[i + j] += vi;
    }
  }
}
export function melFeatures(samples, sr) {
  const s = to16k(samples, sr), SR = 16000, N = 1024, hop = 256, B = 32;
  const hz2mel = (f) => 2595 * Math.log10(1 + f / 700), mel2hz = (m) => 700 * (10 ** (m / 2595) - 1);
  const lo = hz2mel(100), hi = hz2mel(8000);
  const edges = Array.from({ length: B + 2 }, (_, i) => mel2hz(lo + (hi - lo) * i / (B + 1)) * N / SR);
  const frames = []; let maxE = 0;
  for (let st = 0; st + N <= s.length; st += hop) {
    const re = new Float64Array(N), im = new Float64Array(N); let e = 0;
    for (let i = 0; i < N; i++) { re[i] = s[st + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); e += s[st + i] ** 2; }
    fft(re, im);
    const m = new Float64Array(B);
    for (let b = 0; b < B; b++) {
      for (let i = Math.floor(edges[b]); i <= Math.ceil(edges[b + 2]) && i < N / 2; i++) {
        const w = i < edges[b + 1] ? (i - edges[b]) / (edges[b + 1] - edges[b]) : (edges[b + 2] - i) / (edges[b + 2] - edges[b + 1]);
        if (w > 0) m[b] += w * (re[i] ** 2 + im[i] ** 2);
      }
      m[b] = Math.log(m[b] + 1e-10);
    }
    frames.push({ m, e }); maxE = Math.max(maxE, e);
  }
  const out = new Float32Array(MEL_DIM);
  if (!frames.length) return out;
  const act = frames.filter((f) => f.e > maxE * 0.05);
  const use = act.length ? act : frames;
  for (let b = 0; b < B; b++) {
    let mu = 0; for (const f of use) mu += f.m[b]; mu /= use.length;
    let v = 0; for (const f of use) v += (f.m[b] - mu) ** 2;
    out[b] = mu; out[B + b] = Math.sqrt(v / use.length);
  }
  let g = 0; for (let b = 0; b < B; b++) g += out[b]; g /= B;
  for (let b = 0; b < B; b++) out[b] -= g;
  return out;
}

/** 自己相関によるピッチ推定（猫の鳴き声の基本周波数 ≒ 200〜1500Hz を想定） */
function detectPitch(frame, sr) {
  const n = frame.length;
  const minLag = Math.floor(sr / 1500);
  const maxLag = Math.min(Math.floor(sr / 200), n - 1);
  let energy = 0;
  for (let i = 0; i < n; i++) energy += frame[i] * frame[i];
  if (energy === 0) return null;
  let bestLag = -1, bestVal = 0;
  const vals = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag + 1; lag++) {
    let s = 0, e1 = 0, e2 = 0;
    for (let i = 0; i < n - lag; i++) {
      s += frame[i] * frame[i + lag];
      e1 += frame[i] * frame[i];
      e2 += frame[i + lag] * frame[i + lag];
    }
    vals[lag] = s / Math.sqrt(e1 * e2 + 1e-12);
  }
  // 最初に閾値を超えた山の頂点を採用（オクターブ誤りを減らす）
  for (let lag = minLag + 1; lag <= maxLag; lag++) {
    if (vals[lag] > 0.55 && vals[lag] >= vals[lag - 1] && vals[lag] >= vals[lag + 1]) {
      bestLag = lag; bestVal = vals[lag];
      // すぐ先にもっと高い山があればそちらへ
      for (let k = lag + 1; k <= Math.min(maxLag, lag + 3); k++) {
        if (vals[k] > bestVal) { bestVal = vals[k]; bestLag = k; }
      }
      break;
    }
  }
  if (bestLag < 0) return null;
  // 放物線補間
  const a = vals[bestLag - 1], b = vals[bestLag], c = vals[bestLag + 1];
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  return { f0: sr / (bestLag + (isFinite(shift) ? shift : 0)), clarity: bestVal };
}

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};
const semitones = (f, ref) => 12 * Math.log2(f / ref);

/** 録音から、鳴き声の区間・長さ・回数・ピッチの変化を抽出 */
export function extractFeatures(samples, sr) {
  const frameLen = 2048, hop = 512;
  const frames = [];
  for (let start = 0; start + frameLen <= samples.length; start += hop) {
    const f = samples.subarray(start, start + frameLen);
    let s = 0;
    for (let i = 0; i < f.length; i++) s += f[i] * f[i];
    frames.push({ t: start / sr, rms: Math.sqrt(s / f.length), f });
  }
  if (!frames.length) return emptyFeatures();

  // 雑音レベル＝静かな側15%点。鳴き続けていても区切れるよう、最大音量の35%を上限にする
  const sortedRms = frames.map((x) => x.rms).sort((a, b) => a - b);
  const noise = sortedRms[Math.floor(sortedRms.length * 0.15)];
  const peakRms = sortedRms[sortedRms.length - 1];
  const gate = Math.max(Math.min(noise * 3, peakRms * 0.35), 0.008);
  const hopSec = hop / sr;

  // 音のある区間をまとめる（120ms 未満の切れ目はつなぐ、80ms 未満の区間は捨てる）
  const segs = [];
  let cur = null, gapFrames = 0;
  frames.forEach((fr, i) => {
    if (fr.rms > gate) {
      if (!cur) cur = { start: i, end: i };
      cur.end = i; gapFrames = 0;
    } else if (cur) {
      gapFrames++;
      if (gapFrames * hopSec > 0.12) { segs.push(cur); cur = null; gapFrames = 0; }
    }
  });
  if (cur) segs.push(cur);
  const calls = segs
    .map((s) => ({ ...s, dur: (s.end - s.start + 1) * hopSec + (frameLen - hop) / sr }))
    .filter((s) => s.dur >= 0.08);
  if (!calls.length) return emptyFeatures();

  // 各区間のピッチ列
  for (const c of calls) {
    c.pitches = [];
    let peak = 0;
    for (let i = c.start; i <= c.end; i++) {
      peak = Math.max(peak, frames[i].rms);
      if (frames[i].rms <= gate) continue;
      const p = detectPitch(frames[i].f, sr);
      if (p) c.pitches.push(p.f0);
    }
    c.peak = peak;
  }

  const main = [...calls].sort((a, b) => b.dur - a.dur)[0];
  const ps = main.pitches;
  let contour = 'unknown', slope = 0;
  if (ps.length >= 4) {
    const third = Math.max(1, Math.floor(ps.length / 3));
    const head = median(ps.slice(0, third));
    const tail = median(ps.slice(-third));
    slope = semitones(tail, head);
    contour = slope > 1.5 ? 'rising' : slope < -1.5 ? 'falling' : 'flat';
  }
  const allPitches = calls.flatMap((c) => c.pitches);
  const voicedRatio = allPitches.length / Math.max(1, calls.reduce((n, c) => n + (c.end - c.start + 1), 0));

  return {
    callCount: calls.length,
    mainDuration: +main.dur.toFixed(2),
    totalDuration: +calls.reduce((t, c) => t + c.dur, 0).toFixed(2),
    meanPitch: Math.round(median(allPitches)) || 0,
    contour,
    slope: +slope.toFixed(1),
    loudness: +Math.max(...calls.map((c) => c.peak)).toFixed(3),
    voicedRatio: +voicedRatio.toFixed(2),
  };
}

function emptyFeatures() {
  return { callCount: 0, mainDuration: 0, totalDuration: 0, meanPitch: 0, contour: 'unknown', slope: 0, loudness: 0, voicedRatio: 0 };
}

// ---- 翻訳フレーズ ----
const PHRASES = {
  hiss: ['それ以上近づかないで！', 'シャーッ！ 今は本気でイヤ！', 'こわい…ほっといて！'],
  caterwaul: ['ここは私のなわばりだー！', 'だれか〜！ 聞こえる〜？', '恋の季節なの…'],
  purr: ['しあわせ〜。このまま撫でてて', 'ここ、落ち着くにゃ…', 'ゴロゴロ…安心してるよ'],
  demand: ['ねえねえ！ 早く早く！', 'まだ？ ずっと待ってるんだけど！', '聞こえてるよね？ ねえってば！'],
  request: ['ねえ、ちょっといい？', 'お願いがあるんだけど…', 'こっち見て〜'],
  complain: ['やだ〜、不満です', 'それ、気に入らないにゃ', 'もう、なんでよ〜'],
  greet: ['あ、どうも', 'おかえり〜', 'いるよ〜'],
  lonely: ['さみしい…どこにいるの？', 'だれか〜、かまって〜', 'ひとりにしないで'],
  talk: ['ちょっと聞いてほしいにゃ', 'あのね、えっとね…', 'ねえ、話しかけてるんだけど'],
};
const CONTEXT_PHRASES = {
  food: { demand: 'ごはん！ ごはんまだ？', request: 'そろそろごはんの時間じゃない？', complain: 'このごはん、気分じゃない…', talk: 'お腹すいたにゃ' },
  door: { demand: '開けて！ 今すぐ開けて！', request: 'ここ、開けてくれる？', complain: 'なんで閉まってるの！', talk: 'あっち側に行きたいにゃ' },
  pet: { complain: 'もう十分！ そこはやめて', request: 'もっと撫でて〜', demand: 'もっと！ 手を止めないで！', talk: 'うれしいにゃ' },
  back: { greet: 'おかえり！ 待ってたよ', request: 'おかえり、遅かったね', demand: 'どこ行ってたの！ 待ってたんだから！', talk: 'さみしかったにゃ' },
  stress: { complain: 'ここイヤ！ 帰りたい！', lonely: 'こわいよ…そばにいて', demand: '出して！ 出して！', talk: '落ち着かないにゃ…' },
};
const INTENT_LABEL = {
  hiss: '警戒・威嚇', caterwaul: 'なわばり・発情のアピール', purr: 'リラックス',
  demand: '強い要求・催促', request: '呼びかけ・お願い', complain: '不満・イヤ',
  greet: 'あいさつ', lonely: 'さみしい・不安', talk: 'おしゃべり',
};

const pick = (arr, seed) => arr[Math.abs(Math.floor(seed)) % arr.length];

/** 分類結果＋音響特徴＋状況から、意図とフレーズを決める */
export function interpret(agg, feat, context = 'none', seed = Date.now(), learnedMood = null) {
  const { cat } = agg;
  const all = agg.all || {};
  const best = (names) => Math.max(0, ...names.map((n) => all[n] || 0));
  const catScore = Math.max(cat.Meow, cat.Purr, cat.Hiss, cat.Caterwaul, cat.Cat);
  // 犬の声・赤ちゃんの泣き声のほうが強いときは猫と判定しない（公開データでのテスト結果から）
  const dogScore = best(['Dog', 'Bark', 'Howl', 'Whimper (dog)', 'Bow-wow', 'Yip']);
  const babyScore = best(['Baby cry, infant cry', 'Crying, sobbing']);
  const growl = all.Growling || 0;
  const reasons = [];

  const petScore = best(['Domestic animals, pets', 'Animal']);
  const weakCat = catScore >= 0.04 && petScore >= 0.2;       // 小さな声・短い声でも「動物の声」で猫らしさが少しあれば拾う
  const growlCat = growl >= 0.3 && growl >= dogScore && petScore >= 0.3; // 猫の「ウーッ」（うなり声）
  const dogWins = dogScore > catScore && catScore < 0.12 && !growlCat;   // 猫らしさがはっきりあれば、犬っぽさより優先
  if ((catScore < 0.1 && !weakCat && !growlCat) || dogWins || babyScore > catScore) {
    return { isCat: false, catScore, topLabel: agg.top.name, reasons };
  }
  const shownScore = Math.max(catScore, growlCat ? growl : 0);

  let intent;
  if (cat.Hiss >= 0.2 && cat.Hiss >= cat.Meow) {
    intent = 'hiss'; reasons.push('「シャー」に近い音を検出');
  } else if (growlCat && growl >= catScore) {
    intent = 'hiss'; reasons.push('「ウーッ」とうなる声を検出');
  } else if (cat.Purr >= 0.2 && cat.Purr >= cat.Meow) {
    intent = 'purr'; reasons.push('ゴロゴロ音を検出');
  } else if (cat.Caterwaul >= 0.4 && feat.mainDuration >= 1.5) {
    intent = 'caterwaul'; reasons.push('長くうなるような鳴き声');
  } else {
    // 「ニャー」系：長さ・回数・ピッチの上下で分ける
    if (feat.callCount === 0) {
      intent = 'talk'; reasons.push('鳴き声の区切りがはっきりしないため、おおまかな判定です');
    } else {
    reasons.push(`鳴いた回数: ${feat.callCount}回`, `いちばん長い鳴き声: ${feat.mainDuration}秒`);
    if (feat.contour !== 'unknown') {
      reasons.push(`音程: ${{ rising: '上がり調子', falling: '下がり調子', flat: '平ら' }[feat.contour]}（${feat.slope > 0 ? '+' : ''}${feat.slope}半音）`);
    }
    if (feat.callCount >= 3) intent = 'demand';
    else if (feat.mainDuration < 0.35) intent = 'greet';
    else if (feat.contour === 'falling' && feat.mainDuration >= 0.6) intent = 'complain';
    else if (feat.meanPitch > 850 && feat.mainDuration >= 0.8) intent = 'lonely';
    else if (feat.contour === 'rising') intent = 'request';
    else if (feat.contour === 'falling') intent = 'complain';
    else intent = 'talk';
    if (feat.meanPitch) reasons.push(`声の高さ: 約${feat.meanPitch}Hz`);
    }
  }

  // 学習した気持ちがあれば、ルールより優先（「シャー」「ゴロゴロ」など音ではっきり分かるものは除く）
  if (learnedMood && PHRASES[learnedMood] && !['hiss', 'purr'].includes(intent)) {
    intent = learnedMood;
    reasons.unshift('教えてもらった鳴き声から気持ちを推定');
  }
  const ctx = CONTEXT_PHRASES[context];
  const meowIntent = !['hiss', 'purr', 'caterwaul'].includes(intent);
  const ctxPhrase = ctx && (ctx[intent] || (meowIntent ? ctx.talk : null));
  const phrase = ctxPhrase || pick(PHRASES[intent], seed);

  const confidence = shownScore >= 0.5 ? '高め' : shownScore >= 0.25 ? 'ふつう' : '低め';
  return { isCat: true, intent, intentLabel: INTENT_LABEL[intent], phrase, confidence, catScore: shownScore, reasons };
}
