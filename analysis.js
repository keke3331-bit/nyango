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
export function interpret(agg, feat, context = 'none', seed = Date.now()) {
  const { cat } = agg;
  const catScore = Math.max(cat.Meow, cat.Purr, cat.Hiss, cat.Caterwaul, cat.Cat);
  const reasons = [];

  if (catScore < 0.12) {
    return { isCat: false, catScore, topLabel: agg.top.name, reasons };
  }

  let intent;
  if (cat.Hiss >= 0.2 && cat.Hiss >= cat.Meow) {
    intent = 'hiss'; reasons.push('「シャー」に近い音を検出');
  } else if (cat.Purr >= 0.2 && cat.Purr >= cat.Meow) {
    intent = 'purr'; reasons.push('ゴロゴロ音を検出');
  } else if (cat.Caterwaul >= 0.2 || (feat.mainDuration > 1.6 && feat.loudness > 0.3)) {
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

  const ctx = CONTEXT_PHRASES[context];
  const phrase = (ctx && ctx[intent]) || pick(PHRASES[intent], seed);
  if (ctx && ctx[intent]) reasons.push('選んだ状況を反映');

  const confidence = catScore >= 0.5 ? '高め' : catScore >= 0.25 ? 'ふつう' : '低め';
  return { isCat: true, intent, intentLabel: INTENT_LABEL[intent], phrase, confidence, catScore, reasons };
}
