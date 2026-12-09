# にゃん語ほんやく（PWA）

## しくみ
- 鳴き声の種類（Meow / Purr / Hiss / Caterwaul）: Google の音声分類モデル YAMNet（MediaPipe Audio Classifier, models/yamnet.tflite を同梱）を端末内で実行
- 気持ち（口調）の推定: 鳴いた回数・長さ・音程の上がり下がり・声の高さから analysis.js のルールで決定
- 状況の推定（学習）: 録音後に「正解の状況」をタップすると、その鳴き声の特徴（声色64個＋YAMNetスコア521個＋鳴き方6個）を端末内 IndexedDB に保存。
  各状況3件以上・2状況以上たまると、似た鳴き声の近い順（k=3）で状況を推定する（learn.js）
- 録音そのものは保存・送信しない。保存するのは数値化した特徴だけ

## 公開データ CatMeows の使い方
CatMeows（Ludovico, Ntalampiras, Presti, Cannas, Battini, Mattiello, CC BY 4.0, doi:10.5281/zenodo.4008297）21匹・440件を使って
- 声色の特徴をそろえる基準（平均・ばらつき）を計算
- 特徴の組み合わせと重みを、精度で比較して決定
- 結果（data/model_stats.json）: 同じ猫の声で学習 76%（当てずっぽう60%）／ほかの猫の声だけ 44%（当てずっぽう50%）
  → 他の猫の声は自分の猫の推定に役立たないため、推定には使わず「自分の猫の声」で学習する設計にした

再生成の手順:
1. Actions「CatMeows学習データの準備」で data/catmeows.bin/json を作成
2. tools/build_vectors.html をブラウザで開いて実行 → data/catmeows_vec.bin/json
3. `node tools/build_stats.mjs` → data/model_stats.json

## 公開手順（GitHub Pages）
1. GitHub で新しいリポジトリ（例: nyango）を作り、このフォルダの中身をそのまま push
2. Settings → Pages → Branch: main / (root) を選んで Save
3. 数分後に https://<ユーザー名>.github.io/nyango/ が開ける
4. Android の Chrome で開き、「ホーム画面に追加」→ アプリとして起動
   ※ マイクは HTTPS でないと使えないため、ファイルを直接開くのではなく必ず公開URLで

## Google Play 公開（あとで）
PWABuilder（https://www.pwabuilder.com）に公開URLを入れると、Play 用の Android パッケージ（TWA）を生成できる。
Play Console 登録料（25ドル・初回のみ）と、assetlinks.json の設置が必要。

## ファイル
- index.html … 画面と録音・表示
- learn.js … 学習データの保存・推定・的中率チェック
- analysis.js … 音響特徴の抽出と翻訳ルール（フレーズを変えたいときはここの PHRASES / CONTEXT_PHRASES）
- sw.js … オフライン対応（初回にモデルとライブラリを保存）
- manifest.json, icons/ … ホーム画面追加用

## 精度改善の検証記録（2026-12）
- 猫の声かどうかの判定: うなり声（Growling）を犬扱いしていたのをやめ、猫らしさがはっきりある音は犬っぽさより優先
  - CatSound サンプル 28→34/50、ESC-50 猫 37→38/39（犬・赤ちゃんなどの誤判定は増えず）、CatMeows 334→351/440
- 気持ちの学習: 「正解を教える」で状況に加えて気持ちも付けられる。各3件以上・2種類以上で、ルールの訳より学習結果を優先
- 試して不採用: YAMNet の埋め込みベクトル（1024次元）。CatMeows の同じ猫内の的中率が 68〜75% で、現行の 76% を上回らなかった
  （models/yamnet_tfjs は検証用。アプリには同梱しない）
- CatSound（Pandeya ほか, CC BY 4.0, https://zenodo.org/records/4724180）: 公開されているのは50件。
  録音をまたいだ気持ちの10分類は30%（偶然10%）、大分類では偶然と同程度のため、初期の気持ち推定には使わず、判定ルールの検証に使用
