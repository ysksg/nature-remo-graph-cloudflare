-- ユーザーごとのトークン管理テーブル
CREATE TABLE IF NOT EXISTS user_tokens (
    user_id TEXT PRIMARY KEY,           -- ユーザーの一意なID (Cloudflare Access sub値)
    email TEXT NOT NULL,                -- ユーザーのメールアドレス
    encrypted_token TEXT NOT NULL,      -- 暗号化されたNature Remo APIトークン
    created_at TEXT NOT NULL,           -- 作成日時
    updated_at TEXT NOT NULL            -- 更新日時
);

-- 1分間隔の生データテーブル (主キーは user_id + timestamp の複合キー)
CREATE TABLE IF NOT EXISTS sensor_raw (
    user_id TEXT NOT NULL,              -- ユーザーの一意なID
    timestamp TEXT NOT NULL,            -- タイムスタンプ (フォーマット: YYYY-MM-DD HH:mm:00)
    temperature REAL NOT NULL,          -- 温度 (℃)
    humidity REAL NOT NULL,             -- 相対湿度 (%)
    absolute_humidity REAL NOT NULL,    -- 絶対湿度 (g/m³)
    PRIMARY KEY (user_id, timestamp)
);

-- 1時間平均値のアーカイブテーブル (主キーは user_id + timestamp の複合キー)
CREATE TABLE IF NOT EXISTS sensor_hourly (
    user_id TEXT NOT NULL,              -- ユーザーの一意なID
    timestamp TEXT NOT NULL,            -- タイムスタンプ (フォーマット: YYYY-MM-DD HH:00:00)
    temperature REAL NOT NULL,          -- 平均温度 (℃)
    humidity REAL NOT NULL,             -- 平均相対湿度 (%)
    absolute_humidity REAL NOT NULL,    -- 平均絶対湿度 (g/m³)
    PRIMARY KEY (user_id, timestamp)
);

-- システム設定テーブル (主キーは user_id + key の複合キー)
CREATE TABLE IF NOT EXISTS settings (
    user_id TEXT NOT NULL,              -- ユーザーの一意なID
    key TEXT NOT NULL,                  -- 設定キー
    value TEXT NOT NULL,                -- 設定値
    PRIMARY KEY (user_id, key)
);
