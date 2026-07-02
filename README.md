# Nature Remo 温湿度・絶対湿度 長期保存ダッシュボード (マルチユーザー & Cloudflare Access対応)

Nature Remo の温度と相対湿度データを1分間隔で自動収集し、さらに「絶対湿度 (g/m³)」を算出して Cloudflare D1 (SQLデータベース) に長期保存・グラフ表示するシステムです。

本システムは **Cloudflare Access (Googleログイン等) による認証に対応** しており、複数のユーザーがそれぞれ個別の Nature Remo トークンを安全に登録し、完全に分離された個人のデータ領域で室温ダッシュボードの表示や家電制御を行うことができます。

一定の保管期間（設定画面から変更可能）が経過した生データは、自動的に1時間平均値へ縮小（ロールアップ）され、DB容量を極限まで節約しながら無期限でデータを保管できます。

---

## 特徴
- **マルチユーザー対応**: Cloudflare Access (Google認証など) と連携し、ログインしたユーザーごとにデータを完全に分離・管理。
- **安全なトークン暗号化**: ユーザーが登録した Nature Remo API トークンは、AES-GCM (256ビット) で強力に暗号化してDBに保管。
- **完全無料**: Cloudflare の無料枠（Workers 10万リクエスト/日、D1 5GBストレージ）のみで運用可能。
- **1分毎の自動収集**: 24時間365日、全登録ユーザーの環境データをバックグラウンドで並列に自動収集。
- **絶対湿度の自動計算**: 温度と相対湿度から健康・快適指標に重要な「容積絶対湿度 ($g/m^3$)」を自動で算出して保存。
- **データの自動シュリンク**: ユーザーごとに指定された保管期間を過ぎた古い生データは、自動的に1時間の平均値に集約し、DB容量を大幅に削減。
- **ワンコマンドデプロイ**: `npm run deploy` だけでデプロイ完了。
- **CI/CD対応**: GitHub の `master` ブランチにプッシュするだけで、GitHub Actions が自動でDB適用・Workerデプロイを完結。
- **プレミアムUI**: ダークモード、ガラスモーフィズム、レスポンシブに対応し、グラフ背景に「温度・湿度の快適範囲（快適ゾーン）」を視覚的に表示するモダンなダッシュボード。

---

## アーキテクチャ

```mermaid
graph TD
    Nature[Nature Remo API] -->|1. 1分毎にフェッチ| CFW[Cloudflare Workers <br> Cron Trigger: * * * * *]
    CFW -->|2. 絶対湿度を計算| CFW
    CFW -->|3. 生データ（温・湿・絶対）を保存| D1Raw[D1: sensor_raw]
    CFW -.->|4. 設定値の読み込み| D1Settings[(D1: settings)]
    CFW -->|5. 設定期間より古いデータをロールアップ| D1Hourly[D1: sensor_hourly]
    
    Pages[Cloudflare Pages] -->|6. ダッシュボード・設定画面| WebUI[WebUI]
    WebUI -->|7. 設定の変更 POST /api/settings| CFW
```

---

## セットアップ手順

以下の手順に沿って、初回設定を行ってください。

### 1. 準備
1. **Nature Remoのアクセストークン取得**:
   - [Nature Remo 開発者コンソール](https://home.nature.global/) にログインし、アクセストークン（Personal Access Token）を発行・コピーしておきます。
2. **Cloudflareアカウントの作成**:
   - [Cloudflare](https://www.cloudflare.com/) で無料アカウントを作成します。

---

### 2. ローカルでのプロジェクトセットアップと認証ログイン
ターミナルを開き、本リポジトリのディレクトリで以下を実行します。

```bash
# 依存パッケージのインストール
npm install

# Cloudflareアカウントへのコマンドライン認証ログイン
# (実行するとブラウザが開くため、ログインして「Wranglerの接続を許可」をクリックしてください)
npx wrangler login
```

---

### 3. D1 データベースの作成
Cloudflare 上に、データを保存するための SQLite 互換データベース（D1）を作成します。

```bash
# D1データベースを作成
npx wrangler d1 create nature-remo-db
```

コマンドの実行が成功すると、以下のような出力が表示されます：
```json
[[d1_databases]]
binding = "DB"
database_name = "nature-remo-db"
database_id = "xxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

**重要**: 出力された `database_id` をコピーし、プロジェクト内にある [wrangler.json](file:///c:/Users/kosugiy/Desktop/nature_graph/wrangler.json) の `d1_databases[0].database_id` 部分に貼り付けます。

---

### 4. データベースの初期化
ローカル環境およびリモート環境のデータベースへ、テーブルスキーマを初期適用します。

```bash
# ローカル環境の初期化 (テスト用)
npm run db:init

# リモート環境 (Cloudflare上の本番環境) の初期化
npm run db:init:remote
```

---

### 5. デプロイとURLの取得

ダッシュボードや静的アセット（`public` 配下）をCloudflare上へ一括デプロイします。このデプロイ完了時に取得できるURLが、次の「Cloudflare Access」の設定で必要になります。

```bash
# 初回デプロイの実行
npm run deploy
```

デプロイ完了後、ターミナルに表示される `https://nature-remo-graph.xxxx.workers.dev` というURLをメモしておきます。
※ この時点ではURLにアクセスすると「認証エラー」や「Unauthorized」と表示されますが、次の手順で設定を行えば正常にアクセスできるようになります。

---

### 6. Cloudflare Access (認証) の初期設定と AUD タグ取得

本システムをマルチユーザー対応で安全に運用するため、Cloudflare Accessを用いたGoogleログイン（またはメール認証）の設定を行います。

#### ステップ1: Zero Trust ダッシュボードのセットアップ
1. [Cloudflare ダッシュボード](https://dash.cloudflare.com/) にログインし、左側メニューから **「Zero Trust」** をクリックします。
2. 初回利用時はアカウントの初期セットアップ画面が表示されます。無料枠（0円）のプランを選択し、クレジットカード情報を登録してセットアップを完了させます（無料枠内で完結するため、費用は発生しません）。

#### ステップ2: 認証プロバイダ (Login Methods) の追加
1. Zero Trust ダッシュボードの左メニューから **Settings** ➔ **Authentication** を開きます。
2. **「Login methods」** の項目で **「Add new」** をクリックします。
3. ログインに利用したい手段を選択します。
   - **Google**: Googleログインを利用する場合（※Google CloudでOAuthクライアントIDの作成が必要です）。
   - **One-Time Pin (OTP)**: 最も簡単でおすすめです。ユーザーがメールアドレスを入力すると、ワンタイムパスコードが送信されてログインできる簡単で強力な方法です。

#### ステップ3: Access アプリケーションの作成
1. Zero Trust ダッシュボードの左メニューから **Access** ➔ **Applications** を開き、**「Add an Application」** をクリックします。
2. **「Self-hosted」**（セルフホスト）を選択します。
3. アプリケーションの設定（**Application configuration**）を入力します。
   - **Application name**: 任意の分かりやすい名前（例: `Nature Remo Dashboard`）
   - **Session Duration**: セッション維持期間（例: `1 month` など）
   - **Application domain**: 手順5でデプロイしたWorkerのURLを分割して入力します。
     - サブドメイン部分: `nature-remo-graph`
     - ドメイン部分: `xxxx.workers.dev` (ご自身のCloudflare Workersサブドメイン)
4. 入力したら右上の **「Next」** をクリックします。

#### ステップ4: ポリシー（アクセス許可ユーザー）の設定
1. アプリケーションにアクセスできるユーザーを制限するポリシー（**Add a policy**）を設定します。
   - **Policy name**: 任意の名前（例: `Allow Users`）
   - **Action**: `Allow`
2. **「Create additional rules」**（ルールの追加）で、ログインを許可するユーザーの条件を設定します。
   - **Selector**: `Emails` (特定のメールアドレスを許可する場合) または `Emails ending in` (特定のドメイン全体を許可する場合)
   - **Value**: ご自身のメールアドレス（例: `myname@gmail.com`）を入力
3. 入力したら右上の **「Next」** をクリックし、一番下の **「Add Application」** をクリックして作成を完了します。

#### ステップ5: Audience Tag (AUD) の取得と Worker への登録
1. アプリケーション一覧に戻ると、作成した `Nature Remo Dashboard` アプリのカードが表示されています。
2. そのカードに記載されている **「Audience Tag」**（約64桁の英数字。例: `eb546aea1a52...`）をコピーします。
3. パソコンのターミナル（コマンドプロンプトやPowerShell）に戻り、以下のコマンドを実行します。
   ```bash
   npx wrangler secret put CF_ACCESS_AUDIENCE
   ```
4. プロンプトが表示されたら、先ほどコピーした **Audience Tag** を貼り付けて Enter キーを押します。
   ※ コピー時に改行コードやスペースが混入しても、システム内部で自動的にトリミング処理が行われます。

---

### 7. トークン暗号化キーの設定と初期セットアップ

#### A. 暗号化パスフレーズの登録
データベースに保存される Nature Remo API トークンを暗号化するためのパスフレーズを設定します。
アプリ作成者や開発者自身もキーの内容を知ることができない（画面に表示させない）ようにするため、**ランダムな鍵を生成してパイプで直接シークレットに流し込みます。**

**Windows (PowerShell) の場合**:
```powershell
([Guid]::NewGuid().ToString() + [Guid]::NewGuid().ToString()) | npx wrangler secret put ENCRYPTION_KEY
```

**macOS / Linux の場合**:
```bash
openssl rand -base64 32 | npx wrangler secret put ENCRYPTION_KEY
```

※ このコマンドを実行すると、ランダムに自動生成された鍵文字列が画面に表示されることなく直接 Cloudflare の書き込み専用セキュアストア（後から値の読み出しができない仕組み）に登録されます。これにより、アプリ開発者・作成者であってもキーの内容を知ることはできなくなり、セキュリティが極めて強固になります。

#### B. ブラウザからのトークン登録（利用開始）
1. デプロイしたURL（例: `https://nature-remo-graph.xxxx.workers.dev`）にブラウザでアクセスします。
2. Cloudflare Access の認証画面（Googleログインやメールパスコード）が表示されるので、手順6-4で許可したアカウントでログインします。
3. ログインするとダッシュボードが表示されます。最初は画面上部に「Nature Remo API トークンが登録されていません」という警告バナーが表示されます。
4. 画面下のメニューから**「設定」**タブに移動し、**「Nature Remo API トークン登録」**の入力欄に、手順1-1で取得したNature Remoのアクセストークンを入力して登録します。
5. 登録完了のトースト通知が表示されたら設定完了です！自動的に1分間隔でのデータ蓄積と家電操作が利用可能になります。

---

### 7. GitHub Actions による自動デプロイ設定 (CI/CD)
GitHub の `master` ブランチへのプッシュで自動デプロイさせる場合は、GitHub リポジトリの設定を行います。

1. **GitHubリポジトリの設定画面**へアクセスします。
2. **Settings** > **Secrets and variables** > **Actions** へ進み、**New repository secret** から以下を登録します。

| Secret名 | 説明 | 取得方法 |
| :--- | :--- | :--- |
| `CLOUDFLARE_API_TOKEN` | デプロイ用のAPIトークン | [Cloudflare Dashboard](https://dash.cloudflare.com/profile/api-tokens) > 「トークンを作成」 > 「Cloudflare Workersの編集」テンプレートを使用して作成。 |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare アカウント ID | [Cloudflare Dashboard](https://dash.cloudflare.com/) ログイン後のトップページURL、または Workers & Pages ページの右側メニューから確認。 |

3. 設定後、コードを GitHub リポジトリの `master` ブランチに `git push` すれば、自動的にビルド、D1スキーマ更新、およびデプロイがバックグラウンドで走ります。

---

## 開発・デバッグ用コマンド

```bash
# ローカル環境でのテスト実行 (自動で定時実行テスト用エンドポイントが有効になります)
npm run dev
```

### ローカルでのデータ収集テスト方法
ローカルの `wrangler dev` 環境では自動的にCronトリガーが動作しないため、以下の手順で手動でトリガーしてテストします：
1. 開発サーバー起動中にブラウザで `http://localhost:8787/__scheduled` を開く（または `curl http://localhost:8787/__scheduled` を実行）
2. 画面に `OK` と出力されたらデータ収集が完了しています。`http://localhost:8787` に戻ってリロードすると、記録されたデータがグラフに反映されます。

---

## ライセンス
This software is released under the MIT License.
