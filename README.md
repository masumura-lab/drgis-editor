# 災害復興GISデータ エディタ（drgis-editor）

[災害復興GISデータアーカイブ](https://masumura-lab.jp/dr_gis/)のデータセット（`masumura-lab/drgis-*`）のうち、更新が続いているデータを、地図上で編集してプルリクエスト（PR）として送るためのWebアプリです。

公開URL：https://masumura-lab.github.io/drgis-editor/

## 使い方

1. 右上の「ログイン」→「GitHubでログイン」を押し、GitHub の画面で承認します（初回だけ）。閲覧だけなら不要です。編集できるのは、研究室から招待されたリポジトリだけです。
2. 上のプルダウンからデータセットを選びます（GitHubトピック `drgis` が付いたリポジトリ。地図で編集できる表がないものは選べません）。URLで直接指定することもできます。
   `https://masumura-lab.github.io/drgis-editor/?repo=drgis-2026-kumamoto-eq-temporaryhousing`
3. 地図の点または右の一覧をクリックすると、属性の編集欄が開きます。
   - 値を書き換える（変更した欄は色が付きます）
   - 赤いマーカーをドラッグして位置を動かす（緯度・経度と、地理院地図のURL `map_url` が更新されます）。同じ位置にある他の行も一緒に動かすか確認します
   - 「＋ 点を追加」で地図をクリックして点を追加（IDは連番、全行で同じ値の列は自動で入ります）
   - 「この点を削除」で削除
   - 「表」ボタンで地図の下に表を開きます。列見出しで並べ替え、行を押すと地図でその点へ移動、セルをダブルクリックで直接編集できます（Enterで確定、Escで取り消し）。境目のドラッグで高さを変えられます
   - 背景地図は右上で、地理院地図（標準・淡色）、航空写真（地理院・全国最新写真）、OpenStreetMap から選べます
   - 地図右上の「好きな場所のストリートビュー」を押してから地図をクリックすると、その場所のストリートビューを開きます
   - 点を選ぶと「ストリートビューで見る」（Google マップを別タブで開く。[Maps URLs](https://developers.google.com/maps/documentation/urls/get-started) を使うため API キーは不要）と「地理院地図」のリンクが出ます
4. 右下の「変更内容」で確かめ、「変更提案を送信」を押します（GitHub のプルリクエストになります。画面では GitHub の用語を使わずに表示しています）。
   作業ブランチ `edit/日時-ユーザー名` に CSV をコミットし、変更点の一覧を本文に入れた PR を作ります。
5. GitHub で PR を確認してマージします。リポジトリの Actions（drgis-workflows）が検証し、版を上げていればリリースします。

型（整数・数値・日付・URL）、IDの重複、緯度経度の範囲を metadata.yml の定義で確かめ、誤りがあると PR を作れません。

## 対象にできるデータ

metadata.yml の `tables[]` に `lat_column` と `lon_column` を持つ表（1行1地点の CSV）があるリポジトリです。表が複数ある場合は表を選べます。

- エディタが書き換えるのは、その表の CSV だけです。
- 同じ内容を持つ GeoJSON や集計 CSV は、各リポジトリの Actions で CSV から作り直す前提です。
- 列の追加・削除や、線・面の編集はできません。

## ログインのしくみ

「GitHubでログイン」は、研究室の GitHub App のユーザー認証を使います。
GitHub は、承認後にトークンを受け取る手順で秘密鍵（Client secret）を求め、ブラウザからは直接呼べないため、
さくらに置いた小さな中継（`auth/` の PHP、https://masumura-lab.jp/dr_gis/drgis-auth/）を通します。中継はトークンを保存しません。

- トークンは8時間で切れ、エディタが refresh token（6か月）で自動更新します。6か月使わなかったときだけ、もう一度ログインします。
- トークンはこのブラウザの localStorage（「ログインしたままにする」を外すとタブを閉じるまで）にだけ置かれます。
- 権限は「App を入れたリポジトリ」と「その人が書き込めるリポジトリ」の重なりだけです。招待されていない人はログインできても変更を送れません。

### 管理者の設定（初回だけ）

1. 組織の Settings → Developer settings → GitHub Apps → **New GitHub App**
   - GitHub App name：`drgis-editor`（任意）、Homepage URL：https://masumura-lab.github.io/drgis-editor/
   - Callback URL：`https://masumura-lab.jp/dr_gis/drgis-auth/callback.php`
   - **Expire user authorization tokens** にチェック（既定のまま）。Request user authorization during installation・Device flow はオフ
   - Webhook：Active のチェックを外す
   - Repository permissions：**Contents** Read and write、**Pull requests** Read and write（Metadata は自動で Read-only）
   - Where can this GitHub App be installed?：Only on this account
2. 作成後の画面で **Client ID** を控え、**Generate a new client secret** で Client secret を作って控える
3. 左の **Install App** → masumura-lab にインストール（All repositories か、drgis のリポジトリを選ぶ）
4. このリポジトリ（または組織）の Settings → Secrets and variables → Actions
   - Variables：`DRGIS_APP_CLIENT_ID` に Client ID
   - Secrets：`DRGIS_APP_CLIENT_SECRET` に Client secret
   - さくらの `SAKURA_SSH_KEY` / `SAKURA_KNOWN_HOSTS` / `SAKURA_HOST` / `SAKURA_USER` は組織のものを使います（このリポジトリから使えるようにしておく）
5. Actions → **auth** → Run workflow。`~/www/lab/dr_gis/drgis-auth/` に PHP と config.php（秘密鍵入り、直接は開けない）が置かれます

### アクセスキー（上級者向け）

GitHub App を使わず、fine-grained personal access token を貼って入ることもできます。
https://github.com/settings/personal-access-tokens/new で Resource owner を `masumura-lab` にし、
**Contents** と **Pull requests** を Read and write にして発行します。

## 開発

ビルドは不要です。`python -m http.server` などでこのフォルダを配信して開きます。
`core.js`（CSVの読み書き・差分・検証）は DOM に依存せず、Node でテストできます。

- 地図：MapLibre GL JS、背景は地理院タイル・OpenStreetMap
- デザイン：アーカイブサイト（DADS 配色・Noto Sans JP）に合わせる
- CSV：Papa Parse（読み込んだときの改行コード・BOM・列順・引用符を保って書き戻します）
- YAML：js-yaml

- ログイン中継：`auth/`（PHP、`.github/workflows/auth.yml` でさくらへ転送）

## ライセンス

MIT License
