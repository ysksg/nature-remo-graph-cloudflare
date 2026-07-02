/**
 * Nature Remo 温湿度・絶対湿度 記録 & 管理 Worker (マルチユーザー対応版)
 */

export default {
  // HTTPリクエストハンドラ (ダッシュボード用API、設定変更用、トークン登録用)
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // CORS プリフライトリクエストの処理
    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Cf-Access-Jwt-Assertion",
        },
      });
    }

    // APIルートに対する認証チェック
    if (url.pathname.startsWith("/api/")) {
      const authResult = await verifyAccessJwt(request, env);
      if (authResult.error) {
        return new Response(JSON.stringify({ error: `Unauthorized: ${authResult.error}` }), {
          status: 401,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          }
        });
      }
      request.auth = authResult.auth; // 認証情報をリクエストにバインド
    }

    // APIルートのルーティング
    if (url.pathname === "/api/data") {
      return await handleGetData(request, env);
    } else if (url.pathname === "/api/settings") {
      if (request.method === "GET") {
        return await handleGetSettings(request, env);
      } else if (request.method === "POST") {
        return await handlePostSettings(request, env);
      }
    } else if (url.pathname === "/api/appliances") {
      return await handleGetAppliances(request, env);
    } else if (url.pathname === "/api/appliances/control") {
      if (request.method === "POST") {
        return await handleControlAppliance(request, env);
      }
    } else if (url.pathname === "/api/token") {
      if (request.method === "POST") {
        return await handlePostToken(request, env);
      }
    }

    // API以外のリクエストは静的アセット（Assets binding）を返す
    if (env.ASSETS) {
      return await env.ASSETS.fetch(request);
    }

    return new Response("Not Found", { status: 404 });
  },

  // 定期実行ハンドラ (1分ごとのマルチユーザーデータ収集、および深夜のデータ圧縮)
  async scheduled(event, env, ctx) {
    // トリガーされたCronスケジュールに応じて分岐
    if (event.cron === "0 3 * * *") {
      // 毎日 午前3時 (JST) にデータロールアップ (アーカイブ処理) を実行
      ctx.waitUntil(handleRollup(env));
    } else {
      // それ以外 (毎分 * * * * *) は各ユーザーのNature Remoからデータを取得して記録
      ctx.waitUntil(handleFetchAndRecord(env));
    }
  }
};

/**
 * Base64URLデコード用のユーティリティ関数
 */
function decodeBase64Url(str) {
  let base64 = str.replace(/-/g, '+').replace(/_/g, '/');
  const pad = base64.length % 4;
  if (pad === 2) {
    base64 += '==';
  } else if (pad === 3) {
    base64 += '=';
  } else if (pad === 1) {
    throw new Error("Invalid base64url string");
  }
  return atob(base64);
}

/**
 * JWTをデコードしてペイロードを取得する
 */
function parseJwt(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(decodeBase64Url(parts[0]));
    const payload = JSON.parse(decodeBase64Url(parts[1]));
    return { header, payload, signature: parts[2] };
  } catch (e) {
    return null;
  }
}

/**
 * Cloudflare Access JWT の検証および認証情報の抽出 (詳細デバッグエラー返却版)
 * @returns {Promise<{ auth?: { userId: string, email: string }, error?: string }>}
 */
async function verifyAccessJwt(request, env) {
  const jwt = request.headers.get("Cf-Access-Jwt-Assertion");
  
  // ローカル開発・テスト環境 (localhost/127.0.0.1/ローカルIP) かつシークレット未設定時は、モック認証として稼働
  if (!env.CF_ACCESS_AUDIENCE || !jwt) {
    const url = new URL(request.url);
    const isLocal = url.hostname === "localhost" || 
                    url.hostname === "127.0.0.1" || 
                    url.hostname.startsWith("192.168.") || 
                    url.hostname.startsWith("10.") || 
                    url.hostname.startsWith("172.");
    
    if (isLocal) {
      const devEmail = request.headers.get("Cf-Access-Authenticated-User-Email") || "dev-user@example.com";
      return { auth: { userId: "dev-user-id", email: devEmail } };
    } else {
      console.error("JWT validation failed: CF_ACCESS_AUDIENCE or JWT is missing on a public network.");
      return { error: "Authentication credentials (JWT) are required on public networks." };
    }
  }

  const parsed = parseJwt(jwt);
  if (!parsed) {
    return { error: "Failed to parse JWT structure. Check token format." };
  }

  const { header, payload } = parsed;

  // 1. Audience (AUD) の検証 (改行・空白のトリミングと配列対応)
  const cleanAudience = env.CF_ACCESS_AUDIENCE.trim();
  const auds = Array.isArray(payload.aud) ? payload.aud.map(a => String(a).trim()) : [String(payload.aud).trim()];
  if (!auds.includes(cleanAudience)) {
    console.error(`JWT validation failed: Audience mismatch. Expected: ${cleanAudience}, Got: ${JSON.stringify(payload.aud)}`);
    return { error: `Audience mismatch. Registered: ${cleanAudience}, Access assertion: ${JSON.stringify(payload.aud)}` };
  }

  // 2. Issuer (ISS) のドメイン検証 (Cloudflare Accessであることを保証)
  if (!payload.iss || !payload.iss.startsWith("https://") || !payload.iss.endsWith(".cloudflareaccess.com")) {
    console.error("JWT validation failed: Invalid issuer");
    return { error: `Invalid issuer: ${payload.iss || 'null'}` };
  }

  // 3. 有効期限の検証
  const nowSecs = Math.floor(Date.now() / 1000);
  if (payload.exp < nowSecs) {
    console.error("JWT validation failed: Token expired");
    return { error: `Token expired. exp: ${payload.exp}, now: ${nowSecs}` };
  }

  try {
    // 4. 署名の検証 (JWKSの取得と公開鍵による署名チェック)
    const jwksRes = await fetch(`${payload.iss}/cdn-cgi/access/certs`);
    if (!jwksRes.ok) {
      return { error: `Failed to fetch JWKS certificates from issuer. HTTP: ${jwksRes.status}` };
    }
    const jwks = await jwksRes.json();

    // JWTヘッダーの kid に合致する鍵を検索
    const keyInfo = jwks.keys.find(k => k.kid === header.kid);
    if (!keyInfo) {
      return { error: `JWK certificate key not found for kid: ${header.kid}` };
    }

    // Web Crypto APIで鍵をインポート (RS256)
    const pubKey = await crypto.subtle.importKey(
      "jwk",
      keyInfo,
      {
        name: "RSASSA-PKCS1-v1_5",
        hash: { name: "SHA-256" }
      },
      false,
      ["verify"]
    );

    // 署名データの検証
    const tokenParts = jwt.split('.');
    const enc = new TextEncoder();
    const dataBuffer = enc.encode(`${tokenParts[0]}.${tokenParts[1]}`);
    
    // Base64URL デコード signature
    const signatureBin = decodeBase64Url(tokenParts[2]);
    const signatureBuffer = Uint8Array.from(signatureBin, c => c.charCodeAt(0));

    const isValid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      pubKey,
      signatureBuffer,
      dataBuffer
    );

    if (!isValid) {
      console.error("JWT signature verification failed");
      return { error: "Cryptographic signature verification failed." };
    }

    return {
      auth: {
        userId: payload.sub,
        email: payload.email
      }
    };
  } catch (err) {
    console.error("JWT verification error:", err);
    return { error: `JWT cryptographic parse error: ${err.message}` };
  }
}

/**
 * AES-GCM用の暗号鍵を伸張・生成
 */
async function getCryptoKey(encryptionKey) {
  const enc = new TextEncoder();
  const rawKey = enc.encode(encryptionKey);
  const hash = await crypto.subtle.digest("SHA-256", rawKey);
  return await crypto.subtle.importKey(
    "raw",
    hash,
    { name: "AES-GCM" },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * トークンを暗号化 (出力形式: ivHex:encryptedHex)
 */
async function encryptToken(tokenText, encryptionKey) {
  const key = await getCryptoKey(encryptionKey);
  const enc = new TextEncoder();
  const data = enc.encode(tokenText);
  const iv = crypto.getRandomValues(new Uint8Array(12)); // 96-bit IV
  
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv },
    key,
    data
  );

  const ivHex = Array.from(iv).map(b => b.toString(16).padStart(2, '0')).join('');
  const encryptedHex = Array.from(new Uint8Array(encrypted)).map(b => b.toString(16).padStart(2, '0')).join('');
  return `${ivHex}:${encryptedHex}`;
}

/**
 * 暗号化されたトークンを復号
 */
async function decryptToken(encryptedText, encryptionKey) {
  const key = await getCryptoKey(encryptionKey);
  const parts = encryptedText.split(':');
  if (parts.length !== 2) throw new Error("Invalid encrypted format");

  const iv = new Uint8Array(parts[0].match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
  const data = new Uint8Array(parts[1].match(/.{1,2}/g).map(byte => parseInt(byte, 16)));

  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: iv },
    key,
    data
  );

  const dec = new TextDecoder();
  return dec.decode(decrypted);
}

/**
 * JST（日本標準時）のDateオブジェクトを取得
 */
function getJSTDate(date = new Date()) {
  return new Date(date.getTime() + 9 * 60 * 60 * 1000);
}

/**
 * JST日付を文字列フォーマット (YYYY-MM-DD HH:mm:ss) に変換
 */
function formatJST(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

/**
 * 温度と相対湿度から絶対湿度を計算
 */
function calculateAbsoluteHumidity(temp, humidity) {
  const es = 6.1078 * Math.pow(10, (7.5 * temp) / (temp + 237.3));
  const e = es * (humidity / 100);
  const ah = (217 * e) / (temp + 273.15);
  return parseFloat(ah.toFixed(2));
}

/**
 * トークン登録APIエンドポイントの処理
 */
async function handlePostToken(request, env) {
  const { userId, email } = request.auth;
  try {
    const body = await request.json();
    const { token } = body;
    if (!token) {
      return new Response(JSON.stringify({ error: "Token is required" }), {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        }
      });
    }

    const encryptionKey = env.ENCRYPTION_KEY || "default-secret-key-change-me";
    const encrypted = await encryptToken(token, encryptionKey);
    
    const now = formatJST(getJSTDate());
    await env.DB.prepare(
      "INSERT OR REPLACE INTO user_tokens (user_id, email, encrypted_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
    .bind(userId, email, encrypted, now, now)
    .run();

    return new Response(JSON.stringify({ success: true }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      }
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      }
    });
  }
}

/**
 * 毎分の全ユーザーデータ収集バッチ処理 (マルチユーザー並列フェッチ)
 */
async function handleFetchAndRecord(env) {
  try {
    // 登録されている全ユーザーのトークンをフェッチ
    const { results: users } = await env.DB.prepare(
      "SELECT user_id, encrypted_token FROM user_tokens"
    ).all();

    if (!users || users.length === 0) {
      console.log("No registered users found for scheduled data collection.");
      return;
    }

    const encryptionKey = env.ENCRYPTION_KEY || "default-secret-key-change-me";

    // ユーザー毎にデータを並列処理で実行 (Promise.allSettledで個々のエラーを隔離)
    const promises = users.map(async (user) => {
      try {
        const token = await decryptToken(user.encrypted_token, encryptionKey);

        const response = await fetch("https://api.nature.global/1/devices", {
          headers: {
            "Authorization": `Bearer ${token}`,
            "Accept": "application/json"
          }
        });

        if (!response.ok) {
          throw new Error(`Nature Remo API error: ${response.status} ${response.statusText}`);
        }

        const devices = await response.json();
        let temp = null;
        let humidity = null;

        for (const device of devices) {
          if (device.newest_events) {
            if (device.newest_events.te && temp === null) {
              temp = device.newest_events.te.val;
            }
            if (device.newest_events.hu && humidity === null) {
              humidity = device.newest_events.hu.val;
            }
          }
        }

        if (temp !== null && humidity !== null) {
          const ah = calculateAbsoluteHumidity(temp, humidity);
          const timestampStr = formatJST(getJSTDate());

          await env.DB.prepare(
            "INSERT OR REPLACE INTO sensor_raw (user_id, timestamp, temperature, humidity, absolute_humidity) VALUES (?, ?, ?, ?, ?)"
          )
          .bind(user.user_id, timestampStr, temp, humidity, ah)
          .run();

          console.log(`[User ${user.user_id}] Recorded: ${timestampStr} - Temp: ${temp}℃, Hum: ${humidity}%, AH: ${ah}g/m³`);
        } else {
          console.warn(`[User ${user.user_id}] Could not find temperature or humidity sensors.`);
        }
      } catch (userErr) {
        console.error(`Failed to fetch/record data for user ${user.user_id}:`, userErr);
      }
    });

    await Promise.allSettled(promises);
  } catch (err) {
    console.error("Error during scheduled data collection batch:", err);
  }
}

/**
 * 深夜のデータ圧縮（ロールアップ）および古いデータの削除処理 (マルチユーザー対応)
 */
async function handleRollup(env) {
  try {
    const { results: users } = await env.DB.prepare(
      "SELECT DISTINCT user_id FROM user_tokens"
    ).all();

    if (!users || users.length === 0) {
      console.log("No registered users found for scheduled rollup.");
      return;
    }

    console.log(`Starting rollup process for ${users.length} users.`);

    for (const user of users) {
      try {
        const settingsRow = await env.DB.prepare(
          "SELECT value FROM settings WHERE user_id = ? AND key = 'archive_retention_days'"
        )
        .bind(user.user_id)
        .first();
        const retentionDays = parseInt(settingsRow?.value || "365", 10);

        const nowJST = getJSTDate();
        const thresholdDate = new Date(nowJST.getTime() - retentionDays * 24 * 60 * 60 * 1000);
        const thresholdStr = formatJST(thresholdDate);

        console.log(`[User ${user.user_id}] Rollup Threshold JST: ${thresholdStr} (Retention: ${retentionDays} days)`);

        // 1. しきい値より古い生データをアーカイブへ移行 (平均値集約)
        await env.DB.prepare(`
          INSERT OR IGNORE INTO sensor_hourly (user_id, timestamp, temperature, humidity, absolute_humidity)
          SELECT
            user_id,
            strftime('%Y-%m-%d %H:00:00', timestamp) AS hr_ts,
            ROUND(AVG(temperature), 2) AS avg_temp,
            ROUND(AVG(humidity), 2) AS avg_hum,
            ROUND(AVG(absolute_humidity), 2) AS avg_ah
          FROM sensor_raw
          WHERE user_id = ? AND timestamp < ?
          GROUP BY hr_ts
        `)
        .bind(user.user_id, thresholdStr)
        .run();

        // 2. 移行済みの古い生データを削除
        await env.DB.prepare(
          "DELETE FROM sensor_raw WHERE user_id = ? AND timestamp < ?"
        )
        .bind(user.user_id, thresholdStr)
        .run();

        console.log(`[User ${user.user_id}] Rollup completed successfully.`);
      } catch (userErr) {
        console.error(`Failed rollup for user ${user.user_id}:`, userErr);
      }
    }
  } catch (err) {
    console.error("Error during database rollup batch:", err);
  }
}

/**
 * グラフデータ取得用APIエンドポイントの処理
 */
async function handleGetData(request, env) {
  const { userId } = request.auth;
  const url = new URL(request.url);
  const range = url.searchParams.get("range") || "24h";

  const nowJST = getJSTDate();
  let thresholdDate = null;
  let useRawTable = true;
  let customStart = null;
  let customEnd = null;

  if (range === "custom") {
    customStart = url.searchParams.get("start");
    customEnd = url.searchParams.get("end");
    if (!customStart || !customEnd) {
      return new Response(JSON.stringify({ error: "Missing start or end date for custom range" }), {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    const settingsRow = await env.DB.prepare(
      "SELECT value FROM settings WHERE user_id = ? AND key = 'archive_retention_days'"
    )
    .bind(userId)
    .first();
    const retentionDays = parseInt(settingsRow?.value || "365", 10);
    const rawThresholdDate = new Date(nowJST.getTime() - retentionDays * 24 * 60 * 60 * 1000);

    const startDate = new Date(customStart + "T00:00:00+09:00");
    const endDate = new Date(customEnd + "T23:59:59+09:00");
    const diffTime = Math.abs(endDate.getTime() - startDate.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

    useRawTable = (diffDays <= 7) && (startDate.getTime() >= rawThresholdDate.getTime());
  } else {
    switch (range) {
      case "1h":
        thresholdDate = new Date(nowJST.getTime() - 1 * 60 * 60 * 1000);
        useRawTable = true;
        break;
      case "12h":
        thresholdDate = new Date(nowJST.getTime() - 12 * 60 * 60 * 1000);
        useRawTable = true;
        break;
      case "7d":
        thresholdDate = new Date(nowJST.getTime() - 7 * 24 * 60 * 60 * 1000);
        useRawTable = true;
        break;
      case "30d":
        thresholdDate = new Date(nowJST.getTime() - 30 * 24 * 60 * 60 * 1000);
        useRawTable = false;
        break;
      case "1y":
        thresholdDate = new Date(nowJST.getTime() - 365 * 24 * 60 * 60 * 1000);
        useRawTable = false;
        break;
      case "all":
        thresholdDate = null;
        useRawTable = false;
        break;
      case "24h":
      default:
        thresholdDate = new Date(nowJST.getTime() - 24 * 60 * 60 * 1000);
        useRawTable = true;
        break;
    }
  }

  const tableName = useRawTable ? "sensor_raw" : "sensor_hourly";
  let query = `SELECT timestamp, temperature, humidity, absolute_humidity FROM ${tableName} WHERE user_id = ?`;
  let stmt;

  if (range === "custom") {
    query += " AND timestamp >= ? AND timestamp <= ? ORDER BY timestamp ASC";
    stmt = env.DB.prepare(query).bind(userId, customStart + " 00:00:00", customEnd + " 23:59:59");
  } else if (thresholdDate) {
    query += " AND timestamp >= ? ORDER BY timestamp ASC";
    stmt = env.DB.prepare(query).bind(userId, formatJST(thresholdDate));
  } else {
    query += " ORDER BY timestamp ASC";
    stmt = env.DB.prepare(query).bind(userId);
  }

  try {
    const { results } = await stmt.all();

    return new Response(JSON.stringify(results), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}

/**
 * システム設定取得APIの処理
 */
async function handleGetSettings(request, env) {
  const { userId } = request.auth;
  try {
    const { results } = await env.DB.prepare(
      "SELECT key, value FROM settings WHERE user_id = ?"
    )
    .bind(userId)
    .all();

    // トークンが登録されているかチェック
    const tokenRow = await env.DB.prepare(
      "SELECT 1 FROM user_tokens WHERE user_id = ?"
    )
    .bind(userId)
    .first();

    const settings = {
      archive_retention_days: 365,
      has_token: !!tokenRow,
      email: request.auth.email
    };

    results.forEach(row => {
      if (row.key === "archive_retention_days") {
        settings.archive_retention_days = parseInt(row.value, 10);
      } else if (row.key.startsWith("icon_override:")) {
        settings[row.key] = row.value;
      }
    });

    return new Response(JSON.stringify(settings), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}

/**
 * システム設定更新APIの処理
 */
async function handlePostSettings(request, env) {
  const { userId } = request.auth;
  try {
    const body = await request.json();

    // 1. 生データ保管期間設定の更新
    if (body.archive_retention_days !== undefined) {
      const days = parseInt(body.archive_retention_days, 10);
      if (isNaN(days) || days < 1) {
        return new Response(JSON.stringify({ error: "Invalid value" }), {
          status: 400,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }

      await env.DB.prepare(
        "INSERT OR REPLACE INTO settings (user_id, key, value) VALUES (?, 'archive_retention_days', ?)"
      )
      .bind(userId, String(days))
      .run();

      return new Response(JSON.stringify({ success: true, archive_retention_days: days }), {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // 2. 汎用設定（アイコン画像の上書き設定など）の更新
    if (body.key !== undefined && body.value !== undefined) {
      await env.DB.prepare(
        "INSERT OR REPLACE INTO settings (user_id, key, value) VALUES (?, ?, ?)"
      )
      .bind(userId, body.key, String(body.value))
      .run();

      return new Response(JSON.stringify({ success: true, key: body.key, value: body.value }), {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    return new Response(JSON.stringify({ error: "Invalid parameters" }), {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}

/**
 * 登録されている家電一覧を取得するプロキシAPI
 */
async function handleGetAppliances(request, env) {
  const { userId } = request.auth;

  // ユーザーの暗号化されたトークンを取得
  const tokenRow = await env.DB.prepare(
    "SELECT encrypted_token FROM user_tokens WHERE user_id = ?"
  )
  .bind(userId)
  .first();

  if (!tokenRow) {
    return new Response(JSON.stringify({ error: "Nature Remo API token not registered" }), {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  let token;
  try {
    const encryptionKey = env.ENCRYPTION_KEY || "default-secret-key-change-me";
    token = await decryptToken(tokenRow.encrypted_token, encryptionKey);
  } catch (e) {
    return new Response(JSON.stringify({ error: "Failed to decrypt API token" }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  try {
    const response = await fetch("https://api.nature.global/1/appliances", {
      headers: {
        "Authorization": `Bearer ${token}`,
        "Accept": "application/json",
      },
    });

    if (!response.ok) {
      throw new Error(`Nature Remo API error: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    return new Response(JSON.stringify(data), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}

/**
 * 家電を操作制御するプロキシAPI
 */
async function handleControlAppliance(request, env) {
  const { userId } = request.auth;

  // ユーザーの暗号化されたトークンを取得
  const tokenRow = await env.DB.prepare(
    "SELECT encrypted_token FROM user_tokens WHERE user_id = ?"
  )
  .bind(userId)
  .first();

  if (!tokenRow) {
    return new Response(JSON.stringify({ error: "Nature Remo API token not registered" }), {
      status: 400,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  let token;
  try {
    const encryptionKey = env.ENCRYPTION_KEY || "default-secret-key-change-me";
    token = await decryptToken(tokenRow.encrypted_token, encryptionKey);
  } catch (e) {
    return new Response(JSON.stringify({ error: "Failed to decrypt API token" }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }

  try {
    const body = await request.json();
    const { type, applianceId, signalId, payload } = body;

    let url = "";
    const options = {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
      },
    };

    if (type === "signal") {
      url = `https://api.nature.global/1/signals/${signalId}/send`;
    } else if (type === "ac") {
      url = `https://api.nature.global/1/appliances/${applianceId}/aircon_settings`;
      const formData = new URLSearchParams();
      for (const k in payload) {
        if (payload[k] !== undefined && payload[k] !== null) {
          formData.append(k, payload[k]);
        }
      }
      options.body = formData.toString();
      options.headers["Content-Type"] = "application/x-www-form-urlencoded";
    } else if (type === "light") {
      url = `https://api.nature.global/1/appliances/${applianceId}/light`;
      options.body = new URLSearchParams({ button: payload.button }).toString();
      options.headers["Content-Type"] = "application/x-www-form-urlencoded";
    } else if (type === "tv") {
      url = `https://api.nature.global/1/appliances/${applianceId}/tv`;
      options.body = new URLSearchParams({ button: payload.button }).toString();
      options.headers["Content-Type"] = "application/x-www-form-urlencoded";
    } else {
      return new Response(JSON.stringify({ error: "Invalid control type" }), {
        status: 400,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    const response = await fetch(url, options);
    if (!response.ok) {
      const errorText = await response.text();
      return new Response(JSON.stringify({ error: `Nature Remo API error: ${response.status} ${errorText}` }), {
        status: response.status,
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    let resData = {};
    try {
      resData = await response.json();
    } catch (e) {}

    return new Response(JSON.stringify({ success: true, data: resData }), {
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      },
    });
  }
}
