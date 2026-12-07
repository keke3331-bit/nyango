# にゃん語ほんやく（PWA）

## しくみ
- 鳴き声の種類（Meow / Purr / Hiss / Caterwaul）: Google の音声分類モデル YAMNet（MediaPipe Audio Classifier）を端末内で実行
- 気持ちの推定: 鳴いた回数・長さ・音程の上がり下がり・声の高さ＋「いまの状況」から analysis.js のルールで決定
- 録音は端末内だけで処理。履歴は localStorage に保存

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
- analysis.js … 音響特徴の抽出と翻訳ルール（フレーズを変えたいときはここの PHRASES / CONTEXT_PHRASES）
- sw.js … オフライン対応（初回にモデルとライブラリを保存）
- manifest.json, icons/ … ホーム画面追加用
