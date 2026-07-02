// ==========================================================================
// Nature Remo ダッシュボード クライアントロジック (Vanilla JS)
// ==========================================================================

// グローバル変数
let activeTab = 'dashboard';
let activeRange = '24h';
let envChart = null;
const apiBase = ''; // 同一ドメイン (Cloudflare Workers) から配信されるため空文字

let hasApiToken = false;

// DOMの読み込み完了時に初期化
document.addEventListener('DOMContentLoaded', async () => {
  // Lucideアイコンの初期化
  lucide.createIcons();

  // 設定と認証チェック (トークンの有無・メールの取得)
  await checkAuthAndSettings();

  // 定期自動更新の開始
  startPeriodicWeatherUpdate();

  // イベントリスナーの追加
  initRangeSelectors();

  // トークンが登録されている場合のみダッシュボードデータを読み込む
  if (hasApiToken) {
    loadDashboardData();
  }
});

/**
 * 定期自動更新（1分毎）を開始
 */
function startPeriodicWeatherUpdate() {
  updateHeaderWeather();
  
  // 1分ごとにヘッダーおよびダッシュボードグラフを更新
  setInterval(() => {
    updateHeaderWeather();
    if (activeTab === 'dashboard') {
      loadDashboardData(true); // バックグラウンドで静かにグラフとカードを更新
    }
  }, 60000);
}

/**
 * 最新の環境データを取得し、ヘッダーを更新
 */
async function updateHeaderWeather() {
  try {
    const response = await fetch(`${apiBase}/api/data?range=1h`);
    if (!response.ok) return;
    const data = await response.json();
    if (data && data.length > 0) {
      const latest = data[data.length - 1];
      
      const tempEl = document.getElementById('header-temp');
      const humEl = document.getElementById('header-hum');
      if (tempEl) tempEl.textContent = Number(latest.temperature).toFixed(1);
      if (humEl) humEl.textContent = Number(latest.humidity).toFixed(1);

      if (activeTab === 'dashboard') {
        updateLatestCards(latest);
      }
    }
  } catch (err) {
    console.error('ヘッダーの温湿度更新失敗:', err);
  }
}

/**
 * 期間選択ボタンの初期化とイベント設定
 */
function initRangeSelectors() {
  const container = document.getElementById('range-filter');
  const buttons = container.querySelectorAll('.range-btn');
  const customInputsEl = document.getElementById('custom-range-inputs');

  // 日付の初期値を設定 (デフォルト: 開始日=7日前, 終了日=今日)
  const today = new Date();
  const jstOffset = 9 * 60 * 60 * 1000;
  const jstToday = new Date(today.getTime() + (today.getTimezoneOffset() * 60000) + jstOffset);
  const jstSevenDaysAgo = new Date(jstToday.getTime() - 7 * 24 * 60 * 60 * 1000);

  document.getElementById('custom-start-date').value = jstSevenDaysAgo.toISOString().split('T')[0];
  document.getElementById('custom-end-date').value = jstToday.toISOString().split('T')[0];

  const mobileSelect = document.getElementById('range-filter-select');

  buttons.forEach(btn => {
    btn.addEventListener('click', () => {
      // アクティブクラスの切り替え
      buttons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      // 取得期間の更新
      activeRange = btn.getAttribute('data-range');

      // スマホ用プルダウンの値を同期
      if (mobileSelect) {
        mobileSelect.value = activeRange;
      }

      // カスタム選択時のトグル切り替え
      if (activeRange === 'custom') {
        customInputsEl.classList.remove('hidden');
      } else {
        customInputsEl.classList.add('hidden');
        loadDashboardData();
      }
    });
  });

  // スマホ用プルダウン変更時の処理
  if (mobileSelect) {
    mobileSelect.addEventListener('change', (e) => {
      activeRange = e.target.value;

      // デスクトップ用ボタンのactiveクラスを同期
      buttons.forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-range') === activeRange);
      });

      // カスタム選択時のトグル切り替え
      if (activeRange === 'custom') {
        customInputsEl.classList.remove('hidden');
      } else {
        customInputsEl.classList.add('hidden');
        loadDashboardData();
      }
    });
  }

  // カスタム適用ボタンのクリック処理
  document.getElementById('btn-apply-custom-range').addEventListener('click', () => {
    const startVal = document.getElementById('custom-start-date').value;
    const endVal = document.getElementById('custom-end-date').value;

    if (!startVal || !endVal) {
      showToast('開始日と終了日を選択してください', 'error');
      return;
    }

    if (new Date(startVal) > new Date(endVal)) {
      showToast('開始日は終了日より前の日付にしてください', 'error');
      return;
    }

    loadDashboardData();
  });
}

/**
 * タブ（ダッシュボード・家電操作・設定）の切り替え処理
 * @param {string} tabId 対象タブID ('dashboard' | 'controls' | 'settings')
 */
function switchTab(tabId) {
  if (activeTab === tabId) return;
  activeTab = tabId;

  // ボタンのアクティブクラスの切り替え
  document.getElementById('tab-dashboard').classList.toggle('active', tabId === 'dashboard');
  document.getElementById('tab-controls').classList.toggle('active', tabId === 'controls');
  document.getElementById('tab-settings').classList.toggle('active', tabId === 'settings');

  // 表示ビューの切り替え
  document.getElementById('view-dashboard').classList.toggle('active', tabId === 'dashboard');
  document.getElementById('view-controls').classList.toggle('active', tabId === 'controls');
  document.getElementById('view-settings').classList.toggle('active', tabId === 'settings');

  if (tabId === 'settings') {
    loadSettings();
  } else if (tabId === 'controls') {
    loadAppliances();
  } else {
    loadDashboardData();
  }
}

/**
 * ダッシュボードデータの取得と描画
 */
async function loadDashboardData(isSilent = false) {
  const loadingEl = document.getElementById('chart-loading');
  const emptyEl = document.getElementById('chart-empty');
  
  if (!isSilent && loadingEl) {
    loadingEl.classList.remove('hidden');
  }
  if (emptyEl) {
    emptyEl.classList.add('hidden');
  }

  // トークン未登録時はデータ取得をスキップして空画面を表示
  if (!hasApiToken) {
    if (!isSilent && loadingEl) {
      loadingEl.classList.add('hidden');
    }
    if (emptyEl) {
      emptyEl.classList.remove('hidden');
    }
    return;
  }

  try {
    let url = `${apiBase}/api/data?range=${activeRange}`;
    if (activeRange === 'custom') {
      const startVal = document.getElementById('custom-start-date').value;
      const endVal = document.getElementById('custom-end-date').value;
      url += `&start=${startVal}&end=${endVal}`;
    }

    const response = await fetch(url);
    if (!response.ok) throw new Error('データ取得に失敗しました');

    const data = await response.json();

    if (!data || data.length === 0) {
      if (emptyEl) emptyEl.classList.remove('hidden');
      updateLatestCards(null); // カードを空にする
      if (envChart) envChart.destroy();
      return;
    }

    // 最新値カードの更新 (配列の末尾が最も新しいデータ)
    const latest = data[data.length - 1];
    updateLatestCards(latest);

    // グラフの描画
    renderChart(data);

    // 推定DB容量の算出 (簡易シミュレーション用)
    updateDbEstimates(data.length);

  } catch (err) {
    showToast(`エラー: ${err.message}`, 'error');
    if (emptyEl) emptyEl.classList.remove('hidden');
  } finally {
    if (!isSilent && loadingEl) {
      loadingEl.classList.add('hidden');
    }
  }
}

/**
 * 最新ステータスカードの数値を更新
 */
function updateLatestCards(data) {
  const tempEl = document.getElementById('latest-temp');
  const humEl = document.getElementById('latest-hum');
  const abshumEl = document.getElementById('latest-abshum');

  const tempStatus = document.getElementById('temp-status');
  const humStatus = document.getElementById('hum-status');
  const abshumStatus = document.getElementById('abshum-status');

  // ヘッダーの温湿度も同期更新
  const headerTempEl = document.getElementById('header-temp');
  const headerHumEl = document.getElementById('header-hum');
  if (headerTempEl) {
    headerTempEl.textContent = data ? Number(data.temperature).toFixed(1) : '--.-';
  }
  if (headerHumEl) {
    headerHumEl.textContent = data ? Number(data.humidity).toFixed(1) : '--.-';
  }

  if (!data) {
    if (tempEl) tempEl.textContent = '--.-';
    if (humEl) humEl.textContent = '--.-';
    if (abshumEl) abshumEl.textContent = '--.-';
    if (tempStatus) tempStatus.textContent = 'データなし';
    if (humStatus) humStatus.textContent = 'データなし';
    if (abshumStatus) abshumStatus.textContent = 'データなし';
    return;
  }

  // 数値の挿入
  tempEl.textContent = Number(data.temperature).toFixed(1);
  humEl.textContent = Number(data.humidity).toFixed(1);
  abshumEl.textContent = Number(data.absolute_humidity).toFixed(1);

  // ステータスメッセージの作成 (快適基準などの目安表示)
  tempStatus.textContent = getTempStatusText(data.temperature);
  humStatus.textContent = getHumStatusText(data.humidity);
  abshumStatus.textContent = getAbsHumStatusText(data.absolute_humidity);
  
  // タイムスタンプの日時表記の挿入
  const timeStr = data.timestamp.split(' ')[1].substring(0, 5); // "HH:MM"
  tempStatus.textContent += ` (${timeStr} 時点)`;
  humStatus.textContent += ` (${timeStr} 時点)`;
  abshumStatus.textContent += ` (${timeStr} 時点)`;
}

// 各種センサー値の快適度評価テキスト
function getTempStatusText(temp) {
  if (temp < 18) return '寒冷';
  if (temp > 28) return '高温';
  return '適温';
}

function getHumStatusText(hum) {
  if (hum < 40) return '乾燥';
  if (hum > 70) return '多湿';
  return '快適範囲';
}

function getAbsHumStatusText(ah) {
  // 絶対湿度の快適目安：7g/m³〜12g/m³（インフルエンザ対策/結露防止など）
  if (ah < 7) return '乾燥 (警戒)';
  if (ah > 12) return '結露・カビ注意';
  return '快適レベル';
}

/**
 * JSTフォーマット文字列からグラフ用X軸ラベルを整形
 */
function formatChartLabel(timestampStr) {
  if (!timestampStr) return '';
  const parts = timestampStr.split(' ');
  const dateParts = parts[0].split('-'); // [YYYY, MM, DD]
  const timeParts = parts[1].split(':'); // [HH, mm, ss]

  if (activeRange === '1h' || activeRange === '12h' || activeRange === '24h') {
    return `${timeParts[0]}:${timeParts[1]}`;
  } else if (activeRange === '7d') {
    return `${dateParts[1]}/${dateParts[2]} ${timeParts[0]}:${timeParts[1]}`;
  } else {
    return `${dateParts[0]}/${dateParts[1]}/${dateParts[2]}`;
  }
}

/**
 * Chart.js を用いたグラフのレンダリング
 */
function renderChart(dataList) {
  const ctx = document.getElementById('env-chart').getContext('2d');

  // 快適範囲 (温度: 18°C-28°C, 相対湿度: 40%-70%) の背景表示および境界線プラグイン
  const comfortRangePlugin = {
    id: 'comfortRange',
    beforeDraw(chart) {
      const { ctx, chartArea: { left, right }, scales } = chart;
      const yTemp = scales['y-temp'];
      const yHum = scales['y-hum'];
      if (!yTemp || !yHum) return;

      ctx.save();

      // 1. 相対湿度の快適範囲 (40% - 70%) を描画 (右軸 y-hum)
      const humTop = yHum.getPixelForValue(70);
      const humBottom = yHum.getPixelForValue(40);
      ctx.fillStyle = 'rgba(14, 165, 233, 0.035)'; // 極薄のブルー
      ctx.fillRect(left, humTop, right - left, humBottom - humTop);

      // 2. 温度の快適範囲 (18℃ - 28℃) を描画 (左軸 y-temp)
      const tempTop = yTemp.getPixelForValue(28);
      const tempBottom = yTemp.getPixelForValue(18);
      ctx.fillStyle = 'rgba(249, 115, 22, 0.035)'; // 極薄のオレンジ
      ctx.fillRect(left, tempTop, right - left, tempBottom - tempTop);

      // 3. 快適境界線 (点線) とラベルの描画
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.font = '500 10px Outfit, Inter, sans-serif';

      // 温度境界線 (28℃ & 18℃)
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.25)';
      ctx.fillStyle = 'rgba(249, 115, 22, 0.55)';
      ctx.beginPath();
      ctx.moveTo(left, tempTop);
      ctx.lineTo(right, tempTop);
      ctx.stroke();
      ctx.fillText('快適上限: 28°C', left + 8, tempTop - 4);

      ctx.beginPath();
      ctx.moveTo(left, tempBottom);
      ctx.lineTo(right, tempBottom);
      ctx.stroke();
      ctx.fillText('快適下限: 18°C', left + 8, tempBottom + 12);

      // 湿度境界線 (70% & 40%)
      ctx.strokeStyle = 'rgba(14, 165, 233, 0.25)';
      ctx.fillStyle = 'rgba(14, 165, 233, 0.55)';
      ctx.beginPath();
      ctx.moveTo(left, humTop);
      ctx.lineTo(right, humTop);
      ctx.stroke();
      ctx.fillText('快適上限: 70%', right - 80, humTop - 4);

      ctx.beginPath();
      ctx.moveTo(left, humBottom);
      ctx.lineTo(right, humBottom);
      ctx.stroke();
      ctx.fillText('快適下限: 40%', right - 80, humBottom + 12);

      ctx.restore();
    }
  };

  const labels = dataList.map(d => formatChartLabel(d.timestamp));
  const temps = dataList.map(d => d.temperature);
  const hums = dataList.map(d => d.humidity);
  const abshums = dataList.map(d => d.absolute_humidity);

  // 既存のチャートがあれば破棄して再作成 (メモリリークと描画崩れ防止)
  if (envChart) {
    envChart.destroy();
  }

  // 2つのY軸を使用した構成 (左: 温度/絶対湿度, 右: 相対湿度)
  envChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        {
          label: '温度 (°C)',
          data: temps,
          borderColor: 'hsl(15, 95%, 60%)',
          backgroundColor: createChartGradient(ctx, 'rgba(249, 115, 22, 0.2)', 'rgba(249, 115, 22, 0.0)'),
          yAxisID: 'y-temp',
          borderWidth: 2,
          pointRadius: activeRange === '24h' ? 1 : 0,
          pointHoverRadius: 5,
          tension: 0.25,
          fill: true
        },
        {
          label: '絶対湿度 (g/m³)',
          data: abshums,
          borderColor: 'hsl(280, 85%, 65%)',
          backgroundColor: createChartGradient(ctx, 'rgba(168, 85, 247, 0.15)', 'rgba(168, 85, 247, 0.0)'),
          yAxisID: 'y-temp',
          borderWidth: 2,
          pointRadius: activeRange === '24h' ? 1 : 0,
          pointHoverRadius: 5,
          tension: 0.25,
          fill: true
        },
        {
          label: '相対湿度 (%)',
          data: hums,
          borderColor: 'hsl(198, 90%, 55%)',
          backgroundColor: createChartGradient(ctx, 'rgba(14, 165, 233, 0.1)', 'rgba(14, 165, 233, 0.0)'),
          yAxisID: 'y-hum',
          borderWidth: 2,
          pointRadius: activeRange === '24h' ? 1 : 0,
          pointHoverRadius: 5,
          tension: 0.25,
          fill: true
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: {
        mode: 'index',
        intersect: false
      },
      plugins: {
        legend: {
          position: 'top',
          labels: {
            color: '#908c9f',
            font: { family: 'Outfit', size: 12, weight: '500' },
            boxWidth: 15,
            padding: 20
          }
        },
        tooltip: {
          backgroundColor: 'rgba(11, 8, 19, 0.9)',
          titleColor: '#f3f1f6',
          titleFont: { family: 'Outfit', weight: '600' },
          bodyColor: '#908c9f',
          bodyFont: { family: 'Inter' },
          borderColor: 'rgba(255, 255, 255, 0.08)',
          borderWidth: 1,
          padding: 12,
          boxPadding: 6,
          usePointStyle: true
        }
      },
      scales: {
        x: {
          grid: { color: 'rgba(255, 255, 255, 0.03)' },
          ticks: {
            color: '#908c9f',
            font: { family: 'Outfit', size: 10 },
            // データ点の量に応じてラベルの間引きを調整
            maxTicksLimit: window.innerWidth < 768 ? 6 : 12,
            maxRotation: 0
          }
        },
        'y-temp': {
          type: 'linear',
          position: 'left',
          grid: { color: 'rgba(255, 255, 255, 0.03)' },
          ticks: {
            color: '#908c9f',
            font: { family: 'Outfit' },
            stepSize: 5
          },
          title: {
            display: true,
            text: '温度 (℃) / 絶対湿度 (g/m³)',
            color: '#908c9f',
            font: { family: 'Outfit', weight: '600' }
          }
        },
        'y-hum': {
          type: 'linear',
          position: 'right',
          min: 0,
          max: 100,
          grid: { drawOnChartArea: false }, // グリッド線の重複防止
          ticks: {
            color: '#908c9f',
            font: { family: 'Outfit' }
          },
          title: {
            display: true,
            text: '相対湿度 (%)',
            color: '#908c9f',
            font: { family: 'Outfit', weight: '600' }
          }
        }
      }
    },
    plugins: [comfortRangePlugin]
  });
}

/**
 * グラフフェード用のグラデーション作成ヘルパー
 */
function createChartGradient(ctx, colorStart, colorEnd) {
  const gradient = ctx.createLinearGradient(0, 0, 0, 350);
  gradient.addColorStop(0, colorStart);
  gradient.addColorStop(1, colorEnd);
  return gradient;
}

/**
 * 設定画面の情報読み込み
 */
async function loadSettings() {
  await checkAuthAndSettings();
}

/**
 * ログイン情報およびトークンの有無をチェック・UI更新する
 */
async function checkAuthAndSettings() {
  try {
    const response = await fetch(`${apiBase}/api/settings`);
    if (!response.ok) {
      if (response.status === 401) {
        showToast('認証エラー: ログインし直してください', 'error');
      }
      throw new Error('設定データの取得に失敗しました');
    }
    const settings = await response.json();

    // メールアドレス表示の更新
    const emailEl = document.getElementById('user-email');
    if (emailEl && settings.email) {
      emailEl.textContent = settings.email;
    }

    hasApiToken = settings.has_token;

    // トークン未登録バナーとフォームのプレースホルダーを更新
    const banner = document.getElementById('token-warning-banner');
    const tokenInput = document.getElementById('api-token-input');

    if (!hasApiToken) {
      if (banner) banner.classList.remove('hidden');
      if (tokenInput) {
        tokenInput.value = '';
        tokenInput.placeholder = 'Nature Remo APIトークンを入力してください';
      }
    } else {
      if (banner) banner.classList.add('hidden');
      if (tokenInput) {
        tokenInput.placeholder = '登録済み (伏せ字で表示中) - 新しいトークンを入力して更新可能';
      }
    }

    if (settings.archive_retention_days) {
      const selectEl = document.getElementById('archive-retention-days');
      if (selectEl) selectEl.value = String(settings.archive_retention_days);
    }
  } catch (err) {
    console.error('認証/設定確認中にエラーが発生しました:', err);
  }
}

/**
 * API トークンを暗号化保存（D1）する
 */
async function saveApiToken(event) {
  event.preventDefault();
  const tokenInput = document.getElementById('api-token-input');
  const token = tokenInput.value.trim();
  const saveBtn = document.getElementById('btn-save-token');

  if (!token) return;

  const originalText = saveBtn.innerHTML;
  saveBtn.disabled = true;
  saveBtn.innerHTML = '<span class="spinner" style="width:16px;height:16px;margin-right:8px;border-top-color:#fff;"></span>登録中...';

  try {
    const response = await fetch(`${apiBase}/api/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ token })
    });

    if (!response.ok) {
      const errRes = await response.json();
      throw new Error(errRes.error || 'APIトークンの登録に失敗しました');
    }

    showToast('APIトークンを登録しました！データ収集を開始します。', 'success');
    tokenInput.value = '';

    // 認証情報と設定を再読込
    await checkAuthAndSettings();

    // データの初回読込
    if (hasApiToken) {
      await loadDashboardData();
    }
  } catch (err) {
    showToast(`トークン登録エラー: ${err.message}`, 'error');
  } finally {
    saveBtn.disabled = false;
    saveBtn.innerHTML = originalText;
    lucide.createIcons();
  }
}

/**
 * 設定の保存処理
 */
async function saveSettings(event) {
  event.preventDefault();
  const selectEl = document.getElementById('archive-retention-days');
  const days = parseInt(selectEl.value, 10);
  const saveBtn = document.getElementById('btn-save-settings');

  // ボタンのローディングアニメーション適用
  const originalText = saveBtn.innerHTML;
  saveBtn.disabled = true;
  saveBtn.innerHTML = '<span class="spinner" style="width:16px;height:16px;margin-right:8px;border-top-color:#fff;"></span>保存中...';

  try {
    const response = await fetch(`${apiBase}/api/settings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ archive_retention_days: days })
    });

    if (!response.ok) throw new Error('設定の保存に失敗しました');

    showToast('設定を正常に保存しました', 'success');
  } catch (err) {
    showToast(`設定保存エラー: ${err.message}`, 'error');
  } finally {
    saveBtn.disabled = false;
    saveBtn.innerHTML = originalText;
  }
}

/**
 * 簡易的なDBデータ件数から容量を推定表示する
 */
function updateDbEstimates(recordCount) {
  const rawEstEl = document.getElementById('db-raw-estimate');
  if (!rawEstEl) return;

  // 1レコード約64バイトとして概算
  let sizeBytes = recordCount * 64;
  let formattedSize = '0 KB';

  if (sizeBytes > 1024 * 1024) {
    formattedSize = (sizeBytes / (1024 * 1024)).toFixed(2) + ' MB';
  } else if (sizeBytes > 1024) {
    formattedSize = (sizeBytes / 1024).toFixed(1) + ' KB';
  } else {
    formattedSize = sizeBytes + ' Bytes';
  }

  rawEstEl.textContent = `${recordCount.toLocaleString()} 件 (${formattedSize})`;
}

/**
 * トーストメッセージ表示処理 (マイクロアニメーション)
 * @param {string} msg メッセージ
 * @param {'success'|'error'} type 状態
 */
function showToast(msg, type = 'success') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;

  const iconName = type === 'success' ? 'check-circle' : 'alert-circle';
  toast.innerHTML = `<i data-lucide="${iconName}"></i>`;
  
  const span = document.createElement('span');
  span.textContent = msg;
  toast.appendChild(span);

  container.appendChild(toast);
  lucide.createIcons();

  // 3秒後にフェードアウトして自動消去
  setTimeout(() => {
    toast.style.animation = 'fadeIn 0.3s ease-out reverse forwards';
    setTimeout(() => {
      toast.remove();
    }, 300);
  }, 3000);
}

// ==========================================================================
// 家電操作パネル & アイコン編集 ロジック
// ==========================================================================

let currentAirconAppliance = null;
let currentAirconMode = "";
let editMode = false;              // アイコン設定編集モードのステート
let iconOverrides = {};            // D1から取得するアイコンの上書きマッピング
let activeEditingButton = null;    // 現在編集中のボタン情報

// 家電の種別に応じたデフォルトのLucideアイコン
const applianceIconMap = {
  'AC': 'snowflake',
  'LIGHT': 'lightbulb',
  'TV': 'tv',
  'OTHER': 'cpu'
};

// ボタンのキー名・テキスト内容とLucideアイコンとの自動マッピング辞書
const keyIconMap = {
  'power': 'power', '電源': 'power', 'on': 'power', 'off': 'power',
  '冷房': 'snowflake', 'cool': 'snowflake', '雪': 'snowflake', '暖房': 'flame', 'warm': 'flame', '暖': 'flame', '火': 'flame',
  '除湿': 'droplet', 'dry': 'droplet', '湿度': 'droplet', '送風': 'wind', 'blow': 'wind', '風': 'wind',
  '自動': 'refresh-cw', 'auto': 'refresh-cw',
  '明るく': 'sun', '明る': 'sun', 'bright': 'sun', '明': 'sun',
  '暗く': 'moon', '暗': 'moon', 'dark': 'moon', '常夜灯': 'moon',
  '消灯': 'lightbulb-off', '点灯': 'lightbulb', '灯': 'lightbulb',
  'テレビ': 'tv', 'tv': 'tv', 'ミュート': 'volume-x', '消音': 'volume-x',
  '音量': 'volume-2', 'ch': 'hash', 'チャンネル': 'hash', '戻る': 'arrow-left',
  'ホーム': 'home', 'メニュー': 'menu', '決定': 'check', 'ok': 'check',
  'タイマー': 'clock', '首振り': 'shuffle'
};

// 選択可能なLucideアイコン一覧
const availablePickerIcons = [
  'power', 'snowflake', 'flame', 'droplet', 'refresh-cw', 'wind',
  'sun', 'moon', 'lightbulb', 'lightbulb-off', 'tv', 'volume-2',
  'volume-x', 'chevron-up', 'chevron-down', 'hash', 'clock', 'play',
  'pause', 'home', 'settings', 'check', 'x', 'help-circle',
  'activity', 'thermometer', 'droplets', 'music', 'radio', 'smartphone',
  'battery', 'bell', 'heart', 'lock', 'unlock', 'coffee',
  'key', 'camera', 'wifi', 'mic', 'plug'
];

/**
 * テキストから最適なアイコン名を自動でマッピングして返す
 */
function getAutomaticIcon(buttonValue, buttonText = '') {
  const cleanVal = String(buttonValue || '').toLowerCase();
  const cleanText = String(buttonText || '').toLowerCase();

  // マッピング辞書から前方/部分一致で検索
  for (const keyword in keyIconMap) {
    if (cleanVal.includes(keyword) || cleanText.includes(keyword)) {
      return keyIconMap[keyword];
    }
  }
  return 'radio'; // デフォルトは電波風アイコン（カスタム信号用）
}

/**
 * 家電一覧およびアイコン上書き設定をロードして、リモコンパネルをレンダリングする
 */
async function loadAppliances() {
  const loadingEl = document.getElementById('controls-loading');
  const emptyEl = document.getElementById('controls-empty');
  const tabsContainer = document.getElementById('appliance-tabs-container');
  const panelsContainer = document.getElementById('appliance-panels-container');
  const editToggleBtn = document.getElementById('btn-toggle-edit-mode');

  // タブとアプライアンスパネルのクリア
  tabsContainer.innerHTML = '';
  const oldPanels = panelsContainer.querySelectorAll('.appliance-panel');
  oldPanels.forEach(p => p.remove());

  // トークン未登録時は、ロード処理を行わず空画面を表示して終了
  if (!hasApiToken) {
    if (emptyEl) emptyEl.classList.remove('hidden');
    return;
  }

  loadingEl.classList.remove('hidden');
  emptyEl.classList.add('hidden');

  // アイコン編集トグルボタンの設定
  if (editToggleBtn) {
    editToggleBtn.onclick = () => {
      editMode = !editMode;
      editToggleBtn.classList.toggle('active', editMode);
      const activePanel = panelsContainer.querySelector('.appliance-panel.active');
      if (panelsContainer) {
        panelsContainer.classList.toggle('edit-mode-active', editMode);
      }
    };
    editToggleBtn.classList.toggle('active', editMode);
  }

  try {
    // 1. システム設定（アイコンの上書き設定を含む）をロード
    const settingsRes = await fetch(`${apiBase}/api/settings`);
    if (settingsRes.ok) {
      const settings = await settingsRes.json();
      iconOverrides = {};
      for (const key in settings) {
        if (key.startsWith('icon_override:')) {
          iconOverrides[key] = settings[key];
        }
      }
    }

    // 2. 家電一覧を取得
    const response = await fetch(`${apiBase}/api/appliances`);
    if (!response.ok) throw new Error('家電情報の取得に失敗しました');
    const appliances = await response.json();

    if (!appliances || appliances.length === 0) {
      emptyEl.classList.remove('hidden');
      return;
    }

    // 編集モードクラスの適用状態を連動
    if (editMode) {
      panelsContainer.classList.add('edit-mode-active');
    } else {
      panelsContainer.classList.remove('edit-mode-active');
    }

    const selectMobile = document.getElementById('appliance-select-mobile');
    if (selectMobile) selectMobile.innerHTML = '';

    appliances.forEach((appliance, index) => {
      const tabId = `appliance-${appliance.id}`;

      // 家電切り替えタブボタンの追加
      const tabBtn = document.createElement('button');
      tabBtn.className = `appliance-tab-btn ${index === 0 ? 'active' : ''}`;
      tabBtn.id = `tab-btn-${appliance.id}`;
      
      const typeIcon = applianceIconMap[appliance.type] || 'cpu';
      tabBtn.innerHTML = `<i data-lucide="${typeIcon}" style="width:14px;height:14px;display:inline-block;vertical-align:middle;margin-right:6px;"></i>`;
      tabBtn.appendChild(document.createTextNode(appliance.nickname));
      tabBtn.addEventListener('click', () => switchApplianceTab(appliance.id));
      tabsContainer.appendChild(tabBtn);

      // スマホ用プルダウンオプションの追加
      if (selectMobile) {
        const opt = document.createElement('option');
        opt.value = appliance.id;
        opt.textContent = appliance.nickname;
        if (index === 0) opt.selected = true;
        selectMobile.appendChild(opt);
      }

      // 操作用パネルの作成
      const panel = document.createElement('div');
      panel.className = `appliance-panel ${index === 0 ? 'active' : ''}`;
      panel.id = `panel-${appliance.id}`;

      const buttonsGrid = document.createElement('div');
      buttonsGrid.className = 'buttons-grid';

      // 1. 学習リモコン信号 (signals) ボタンの描画
      if (appliance.signals && appliance.signals.length > 0) {
        appliance.signals.forEach(signal => {
          const overrideKey = `icon_override:${appliance.id}:${signal.name}`;
          const currentIcon = iconOverrides[overrideKey] || getAutomaticIcon(signal.name);

          const btn = createControlBtn(signal.name, 'btn-signal', currentIcon, () => {
            handleButtonClick({
              type: 'signal',
              applianceId: appliance.id,
              buttonName: signal.name,
              signalId: signal.id,
              overrideKey
            });
          });
          buttonsGrid.appendChild(btn);
        });
      }

      // 2. プリセット対応家電の操作UI
      if (appliance.type === 'AC' && appliance.aircon) {
        // エアコン電源OFF
        const overrideKeyOff = `icon_override:${appliance.id}:power-off`;
        const iconOff = iconOverrides[overrideKeyOff] || 'power';
        const offBtn = createControlBtn('電源 OFF', 'btn-ac-power-off', iconOff, () => {
          handleButtonClick({
            type: 'ac',
            applianceId: appliance.id,
            buttonName: 'power-off',
            payload: { button: 'power-off' },
            operationName: 'エアコン OFF',
            overrideKey: overrideKeyOff
          });
        });
        buttonsGrid.appendChild(offBtn);

        // 運転モードボタン
        const modes = ['cool', 'warm', 'dry', 'auto', 'blow'];
        modes.forEach(mode => {
          if (appliance.aircon.range.modes[mode]) {
            const label = { 'cool': '冷房', 'warm': '暖房', 'dry': '除湿', 'auto': '自動', 'blow': '送風' }[mode];
            const overrideKeyMode = `icon_override:${appliance.id}:${mode}`;
            const iconMode = iconOverrides[overrideKeyMode] || getAutomaticIcon(mode, label);

            const btn = createControlBtn(label, 'btn-ac-mode-modal', iconMode, () => {
              handleButtonClick({
                type: 'ac_modal',
                appliance,
                mode,
                buttonName: mode,
                overrideKey: overrideKeyMode
              });
            });
            buttonsGrid.appendChild(btn);
          }
        });
      } else if (appliance.type === 'LIGHT' && appliance.light) {
        // 照明のプリセットボタン
        appliance.light.buttons.forEach(button => {
          const overrideKeyLight = `icon_override:${appliance.id}:${button.name}`;
          const iconLight = iconOverrides[overrideKeyLight] || getAutomaticIcon(button.name, button.label);

          const btn = createControlBtn(button.label, 'btn-light-preset', iconLight, () => {
            handleButtonClick({
              type: 'light',
              applianceId: appliance.id,
              buttonName: button.name,
              payload: { button: button.name },
              operationName: `照明:${button.label}`,
              overrideKey: overrideKeyLight
            });
          });
          buttonsGrid.appendChild(btn);
        });
      } else if (appliance.type === 'TV' && appliance.tv) {
        // テレビのプリセットコマンド
        const tvCommands = [
          { name: '電源', button: 'power', defaultIcon: 'power' },
          { name: '入力切替', button: 'select-input-src', defaultIcon: 'log-in' },
          { name: 'ミュート', button: 'mute', defaultIcon: 'volume-x' },
          { name: 'Ch ＋', button: 'ch-up', defaultIcon: 'chevron-up' },
          { name: 'Ch −', button: 'ch-down', defaultIcon: 'chevron-down' },
          { name: '音量 ＋', button: 'vol-up', defaultIcon: 'volume-2' },
          { name: '音量 −', button: 'vol-down', defaultIcon: 'volume-1' }
        ];

        tvCommands.forEach(cmd => {
          const overrideKeyTv = `icon_override:${appliance.id}:${cmd.button}`;
          const iconTv = iconOverrides[overrideKeyTv] || cmd.defaultIcon;

          const btn = createControlBtn(cmd.name, 'btn-tv-preset', iconTv, () => {
            handleButtonClick({
              type: 'tv',
              applianceId: appliance.id,
              buttonName: cmd.button,
              payload: { button: cmd.button },
              operationName: `テレビ:${cmd.name}`,
              overrideKey: overrideKeyTv
            });
          });
          buttonsGrid.appendChild(btn);
        });
      }

      panel.appendChild(buttonsGrid);
      panelsContainer.appendChild(panel);
    });

    if (selectMobile) {
      selectMobile.onchange = (e) => {
        switchApplianceTab(e.target.value);
      };
    }

    lucide.createIcons();

  } catch (err) {
    showToast(`エラー: ${err.message}`, 'error');
  } finally {
    loadingEl.classList.add('hidden');
  }
}

/**
 * ボタン押下時のハンドラ（通常モードはコマンド送信、編集モードならアイコンピッカーを表示）
 */
function handleButtonClick(buttonInfo) {
  if (editMode) {
    // アイコン編集ダイアログを表示
    openIconPicker(buttonInfo);
  } else {
    // 通常動作の実行
    if (buttonInfo.type === 'signal') {
      sendControlCommand('signal', { signalId: buttonInfo.signalId }, buttonInfo.buttonName);
    } else if (buttonInfo.type === 'ac') {
      sendControlCommand('ac', { applianceId: buttonInfo.applianceId, payload: buttonInfo.payload }, buttonInfo.operationName);
    } else if (buttonInfo.type === 'ac_modal') {
      showAirconModal(buttonInfo.appliance, buttonInfo.mode);
    } else if (buttonInfo.type === 'light') {
      sendControlCommand('light', { applianceId: buttonInfo.applianceId, payload: buttonInfo.payload }, buttonInfo.operationName);
    } else if (buttonInfo.type === 'tv') {
      sendControlCommand('tv', { applianceId: buttonInfo.applianceId, payload: buttonInfo.payload }, buttonInfo.operationName);
    }
  }
}

/**
 * 操作ボタンDOMを生成するヘルパー関数
 */
function createControlBtn(labelText, className, iconName, onClick) {
  const btn = document.createElement('button');
  btn.className = `control-btn ${className}`;
  btn.innerHTML = `<i data-lucide="${iconName}"></i>`;
  
  const span = document.createElement('span');
  span.textContent = labelText;
  btn.appendChild(span);
  
  btn.addEventListener('click', onClick);
  return btn;
}

/**
 * 表示する家電パネルの切り替え
 */
function switchApplianceTab(applianceId) {
  document.querySelectorAll('.appliance-tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.id === `tab-btn-${applianceId}`);
  });
  document.querySelectorAll('.appliance-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === `panel-${applianceId}`);
  });

  const selectMobile = document.getElementById('appliance-select-mobile');
  if (selectMobile) {
    selectMobile.value = applianceId;
  }
}

/**
 * Worker API を経由してNature Remoの家電操作コマンドを送信
 */
async function sendControlCommand(type, params, operationName) {
  try {
    showToast(`「${operationName}」を送信中...`, 'info');
    const response = await fetch(`${apiBase}/api/appliances/control`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        type,
        applianceId: params.applianceId,
        signalId: params.signalId,
        payload: params.payload
      })
    });

    if (!response.ok) {
      const errRes = await response.json();
      throw new Error(errRes.error || '送信に失敗しました');
    }

    showToast(`「${operationName}」の送信に成功しました！`, 'success');
  } catch (err) {
    showToast(`エラー: ${err.message}`, 'error');
  }
}

/**
 * エアコン設定モーダルの表示
 */
function showAirconModal(appliance, mode) {
  currentAirconAppliance = appliance;
  currentAirconMode = mode;

  const modal = document.getElementById('aircon-modal');
  const modeLabel = { 'cool': '冷房', 'warm': '暖房', 'dry': '除湿', 'auto': '自動', 'blow': '送風' }[mode];
  document.getElementById('modal-ac-mode').textContent = modeLabel;

  const tempSelect = document.getElementById('modal-ac-temp');
  const volSelect = document.getElementById('modal-ac-vol');
  const dirSelect = document.getElementById('modal-ac-dir');

  tempSelect.innerHTML = '';
  volSelect.innerHTML = '';
  dirSelect.innerHTML = '';

  const modeSettings = appliance.aircon.range.modes[mode];

  // 設定温度リストの設定
  if (modeSettings.temp && modeSettings.temp.length > 0) {
    tempSelect.disabled = false;
    modeSettings.temp.forEach(t => {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = `${t} °C`;
      tempSelect.appendChild(opt);
    });
    const prevTemp = appliance.aircon.settings?.temp;
    tempSelect.value = (prevTemp && modeSettings.temp.includes(prevTemp)) ? prevTemp : modeSettings.temp[Math.floor(modeSettings.temp.length / 2)];
  } else {
    tempSelect.disabled = true;
    tempSelect.innerHTML = '<option value="">設定なし</option>';
  }

  // 風量リストの設定
  if (modeSettings.vol && modeSettings.vol.length > 0) {
    volSelect.disabled = false;
    modeSettings.vol.forEach(v => {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v === 'auto' ? '自動' : v;
      volSelect.appendChild(opt);
    });
    const prevVol = appliance.aircon.settings?.vol;
    volSelect.value = (prevVol && modeSettings.vol.includes(prevVol)) ? prevVol : modeSettings.vol[0];
  } else {
    volSelect.disabled = true;
    volSelect.innerHTML = '<option value="">設定なし</option>';
  }

  // 風向リストの設定
  if (modeSettings.dir && modeSettings.dir.length > 0) {
    dirSelect.disabled = false;
    modeSettings.dir.forEach(d => {
      const opt = document.createElement('option');
      opt.value = d;
      opt.textContent = d === 'auto' ? '自動' : d;
      dirSelect.appendChild(opt);
    });
    const prevDir = appliance.aircon.settings?.dir;
    dirSelect.value = (prevDir && modeSettings.dir.includes(prevDir)) ? prevDir : modeSettings.dir[0];
  } else {
    dirSelect.disabled = true;
    dirSelect.innerHTML = '<option value="">設定なし</option>';
  }

  // イベント登録
  document.getElementById('btn-close-ac-modal').onclick = () => modal.classList.remove('active');
  document.getElementById('btn-cancel-ac-modal').onclick = () => modal.classList.remove('active');
  document.getElementById('btn-apply-ac-modal').onclick = submitAirconModal;

  modal.classList.add('active');
}

/**
 * モーダルからのエアコンコマンド送信
 */
function submitAirconModal() {
  const modal = document.getElementById('aircon-modal');
  modal.classList.remove('active');

  const tempSelect = document.getElementById('modal-ac-temp');
  const volSelect = document.getElementById('modal-ac-vol');
  const dirSelect = document.getElementById('modal-ac-dir');

  const payload = {
    operation_mode: currentAirconMode
  };

  if (!tempSelect.disabled && tempSelect.value) payload.temperature = tempSelect.value;
  if (!volSelect.disabled && volSelect.value) payload.air_volume = volSelect.value;
  if (!dirSelect.disabled && dirSelect.value) payload.air_direction = dirSelect.value;

  const modeLabel = { 'cool': '冷房', 'warm': '暖房', 'dry': '除湿', 'auto': '自動', 'blow': '送風' }[currentAirconMode];
  const desc = `${modeLabel} ${payload.temperature ? payload.temperature + '℃' : ''}`;

  sendControlCommand('ac', {
    applianceId: currentAirconAppliance.id,
    payload
  }, `エアコン:${desc}`);
}

/**
 * アイコン選択用モーダルを表示する
 */
function openIconPicker(buttonInfo) {
  activeEditingButton = buttonInfo;
  const modal = document.getElementById('icon-picker-modal');
  const pickerGrid = document.getElementById('icon-picker-grid');

  pickerGrid.innerHTML = '';

  // 選択肢アイコンをグリッドに追加
  availablePickerIcons.forEach(iconName => {
    const item = document.createElement('div');
    item.className = 'icon-picker-item';
    item.innerHTML = `<i data-lucide="${iconName}"></i>`;
    item.title = iconName;
    item.addEventListener('click', () => saveCustomIcon(iconName));
    pickerGrid.appendChild(item);
  });

  // モーダルイベント
  document.getElementById('btn-close-icon-modal').onclick = () => modal.classList.remove('active');
  document.getElementById('btn-cancel-icon-modal').onclick = () => modal.classList.remove('active');

  modal.classList.add('active');
  lucide.createIcons();
}

/**
 * 選択したカスタムアイコン設定を永続化（D1）して再読込する
 */
async function saveCustomIcon(selectedIconName) {
  if (!activeEditingButton) return;

  const modal = document.getElementById('icon-picker-modal');
  modal.classList.remove('active');

  try {
    showToast('アイコン設定を保存しています...', 'info');

    // D1データベースに設定を書き込む
    const response = await fetch(`${apiBase}/api/settings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        key: activeEditingButton.overrideKey,
        value: selectedIconName
      })
    });

    if (!response.ok) throw new Error('アイコン設定の保存に失敗しました');

    showToast('アイコンを更新しました！', 'success');
    
    // 再読込
    await loadAppliances();
  } catch (err) {
    showToast(`エラー: ${err.message}`, 'error');
  } finally {
    activeEditingButton = null;
  }
}
