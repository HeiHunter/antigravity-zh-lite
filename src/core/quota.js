const QUOTA_STORAGE_KEY = 'ag_zh_lite_quota_v1';
const QUOTA_HOST_ID = 'ag-zh-quota-host';

/**
 * Parse human-readable quota refresh countdown strings (EN or ZH) into milliseconds.
 * Examples: "3 days, 4 hours", "4 hours, 52 minutes", "45 minutes", "< 1 minute", "2天3小时".
 */
export function parseQuotaDurationMs(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;
  if (/<\s*1\s*(?:minute|min|分钟|分)/i.test(s)) return 60 * 1000;

  let totalMs = 0;
  let matched = false;
  const re =
    /(\d+)\s*(days?|d|天|hours?|hrs?|h|小时|时|minutes?|mins?|m|分钟|分|seconds?|secs?|s|秒)/gi;
  let m;
  while ((m = re.exec(s)) !== null) {
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(val)) continue;
    matched = true;
    if (unit.startsWith('d') || unit === '天') totalMs += val * 86400000;
    else if (unit.startsWith('h') || unit === '小时' || unit === '时') totalMs += val * 3600000;
    else if (unit.startsWith('m') || unit === '分钟' || unit === '分') totalMs += val * 60000;
    else if (unit.startsWith('s') || unit === '秒') totalMs += val * 1000;
  }
  return matched && totalMs > 0 ? totalMs : null;
}

/**
 * Parse quota snapshot from visible text lines of Antigravity's "Settings -> Models" panel.
 * Works identically in both Chinese and English UI modes.
 */
export function parseQuotaSnapshotFromLines(lines, now = Date.now()) {
  if (!Array.isArray(lines) || lines.length === 0) return null;

  let plan = '';
  const groups = [];
  let currentGroup = null;
  let currentMetric = null;

  const ensureGroup = (id, labelZh, labelEn) => {
    let g = groups.find((item) => item.id === id);
    if (!g) {
      g = { id, labelZh, labelEn, fiveHour: null, weekly: null };
      groups.push(g);
    }
    return g;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = String(lines[i] || '').trim();
    if (!line) continue;

    const planMatch = /^(?:当前套餐[：:]|Your plan:)\s*(.+)$/i.exec(line);
    if (planMatch) {
      plan = planMatch[1].trim();
      continue;
    }

    if (/^(?:Gemini 模型|Gemini Models)$/i.test(line)) {
      currentGroup = ensureGroup('gemini', 'Gemini', 'Gemini');
      currentMetric = null;
      continue;
    }
    if (/^(?:Claude 与 GPT 模型|Claude and GPT models)$/i.test(line)) {
      currentGroup = ensureGroup('claude_gpt', 'Claude/GPT', 'Claude/GPT');
      currentMetric = null;
      continue;
    }

    if (/^(?:5 小时剩余配额|Five Hour Limit Remaining)$/i.test(line)) {
      if (!currentGroup) currentGroup = ensureGroup('default', '默认模型', 'Models');
      currentGroup.fiveHour = { remainingPct: null, usedPct: null, resetAt: null, resetRaw: '' };
      currentMetric = currentGroup.fiveHour;
      continue;
    }
    if (/^(?:每周剩余配额|Weekly Limit Remaining)$/i.test(line)) {
      if (!currentGroup) currentGroup = ensureGroup('default', '默认模型', 'Models');
      currentGroup.weekly = { remainingPct: null, usedPct: null, resetAt: null, resetRaw: '' };
      currentMetric = currentGroup.weekly;
      continue;
    }

    if (!currentMetric) continue;

    const resetMatch =
      /(?:将在\s*(.+?)\s*后完全刷新|fully refresh in\s*(.+?)\.?$)/i.exec(line);
    if (resetMatch) {
      const rawDur = (resetMatch[1] || resetMatch[2] || '').trim();
      const ms = parseQuotaDurationMs(rawDur);
      currentMetric.resetRaw = rawDur;
      currentMetric.resetAt = ms ? now + ms : null;
      continue;
    }

    const pctMatch = /^(\d{1,3})%$/.exec(line);
    if (pctMatch) {
      const pct = Math.max(0, Math.min(100, Number(pctMatch[1])));
      currentMetric.remainingPct = pct;
      currentMetric.usedPct = 100 - pct;
      currentMetric = null;
    }
  }

  const validGroups = groups.filter(
    (g) =>
      (g.fiveHour && typeof g.fiveHour.remainingPct === 'number') ||
      (g.weekly && typeof g.weekly.remainingPct === 'number')
  );
  if (validGroups.length === 0) return null;

  return { plan, capturedAt: now, groups: validGroups };
}

export function formatQuotaCountdown(resetAt, now = Date.now(), isZh = true) {
  if (typeof resetAt !== 'number' || !Number.isFinite(resetAt)) return '';
  const diff = resetAt - now;
  if (diff <= 0) return isZh ? '已刷新' : 'Reset';
  const totalMin = Math.ceil(diff / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return isZh ? `${days}天${hours}时` : `${days}d ${hours}h`;
  if (hours > 0) return isZh ? `${hours}时${mins}分` : `${hours}h ${mins}m`;
  return isZh ? `${Math.max(1, mins)}分` : `${Math.max(1, mins)}m`;
}

export function shortenQuotaPlan(plan) {
  const s = String(plan || '').trim();
  if (!s) return '';
  if (/Google AI Ultra/i.test(s)) return 'AI Ultra';
  if (/Google AI Pro/i.test(s)) return 'AI Pro';
  if (/Google AI Plus/i.test(s)) return 'AI Plus';
  return s.length > 14 ? s.slice(0, 14) : s;
}

export function detectQuotaGroupFromModel(modelName) {
  const s = String(modelName || '');
  if (!s) return null;
  if (/claude|gpt|opus|sonnet|haiku|\bo[134]\b/i.test(s)) return 'claude_gpt';
  if (/gemini/i.test(s)) return 'gemini';
  return null;
}

function readCachedQuota() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(QUOTA_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.groups) || parsed.groups.length === 0) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveCachedQuota(snapshot) {
  try {
    if (typeof localStorage !== 'undefined' && snapshot) {
      localStorage.setItem(QUOTA_STORAGE_KEY, JSON.stringify(snapshot));
    }
  } catch {
    // ignore storage errors
  }
}

function escapeQuotaHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function quotaBarColor(remainingPct) {
  if (remainingPct <= 20) return '#ef4444';
  if (remainingPct < 50) return '#f59e0b';
  return '#22c55e';
}

function isLightBackground() {
  try {
    if (typeof getComputedStyle !== 'function' || !document.body) return false;
    const bg = getComputedStyle(document.body).backgroundColor || '';
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    if (!m) return false;
    const lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
    return lum > 145;
  } catch {
    return false;
  }
}

function findSidebarSettingsButton() {
  if (typeof document === 'undefined') return null;
  const btns = document.querySelectorAll('button');
  for (let i = 0; i < btns.length; i++) {
    const b = btns[i];
    const t = (b.textContent || '').trim();
    if (t !== '设置' && t !== 'Settings') continue;
    const rc = b.getBoundingClientRect();
    if (rc.width >= 100 && rc.height > 0 && rc.left < 120 && rc.bottom > window.innerHeight - 120) {
      return b;
    }
  }
  return null;
}

function findModelsQuotaRoot() {
  if (typeof document === 'undefined') return null;
  const btns = document.querySelectorAll('button');
  for (let i = 0; i < btns.length; i++) {
    const b = btns[i];
    const hint = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
    if (/Refresh quota|刷新配额/.test(hint)) {
      const rc = b.getBoundingClientRect();
      if (rc.width <= 0 || rc.height <= 0) continue;
      return b.closest('[role="dialog"], main, section') || b.parentElement?.parentElement?.parentElement || document.body;
    }
  }
  return null;
}

function detectCurrentComposerGroup() {
  if (typeof document === 'undefined') return null;
  const btn = document.querySelector(
    'button[aria-label*="Select model"], button[aria-label*="选择模型"]'
  );
  if (!btn) return null;
  const text = (btn.getAttribute('aria-label') || '') + ' ' + (btn.textContent || '');
  return detectQuotaGroupFromModel(text);
}

/**
 * Mount a React-safe, Shadow DOM quota card pinned right above the bottom-left "Settings" button.
 * Passively captures quota whenever user opens "Settings -> Models", and offers one-click refresh.
 */
export function mountQuotaWidget(controller) {
  if (typeof document === 'undefined' || !document.documentElement) {
    return { update() {}, destroy() {}, getSnapshot: () => null };
  }

  const existing = document.getElementById(QUOTA_HOST_ID);
  if (existing) existing.remove();

  const host = document.createElement('div');
  host.id = QUOTA_HOST_ID;
  host.setAttribute('data-ag-zh-ignore', 'true');
  host.style.cssText =
    'position:fixed;left:8px;bottom:50px;width:240px;z-index:2147483640;pointer-events:auto;display:none;';

  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      .card {
        box-sizing: border-box;
        width: 100%;
        padding: 7px 9px;
        border-radius: 9px;
        border: 1px solid rgba(255, 255, 255, 0.09);
        background: rgba(255, 255, 255, 0.035);
        color: #e4e4e7;
        font: 400 11px/1.3 -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
        user-select: none;
        transition: background 0.15s ease, border-color 0.15s ease;
      }
      .card:hover {
        background: rgba(255, 255, 255, 0.06);
        border-color: rgba(255, 255, 255, 0.15);
      }
      .card.light {
        border-color: rgba(0, 0, 0, 0.09);
        background: rgba(0, 0, 0, 0.03);
        color: #27272a;
      }
      .card.light:hover {
        background: rgba(0, 0, 0, 0.055);
      }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        margin-bottom: 5px;
      }
      .hdr-left {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        cursor: pointer;
      }
      .plan {
        padding: 1px 5px;
        border-radius: 4px;
        background: rgba(59, 130, 246, 0.16);
        color: #93c5fd;
        font-size: 10px;
        font-weight: 600;
        white-space: nowrap;
      }
      .card.light .plan {
        background: rgba(37, 99, 235, 0.12);
        color: #1d4ed8;
      }
      .grp {
        font-size: 11px;
        font-weight: 500;
        opacity: 0.9;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .refresh {
        border: 0;
        background: transparent;
        color: inherit;
        opacity: 0.6;
        cursor: pointer;
        padding: 1px 4px;
        border-radius: 4px;
        font-size: 12px;
        line-height: 1;
        transition: opacity 0.14s ease, background 0.14s ease;
      }
      .refresh:hover {
        opacity: 1;
        background: rgba(255, 255, 255, 0.1);
      }
      .card.light .refresh:hover {
        background: rgba(0, 0, 0, 0.07);
      }
      .refresh.spin {
        display: inline-block;
        animation: ag-q-spin 0.9s linear infinite;
        opacity: 1;
      }
      @keyframes ag-q-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      .grp-title {
        font-size: 10px;
        font-weight: 600;
        opacity: 0.65;
        margin: 5px 0 3px;
      }
      .row {
        display: grid;
        grid-template-columns: 32px 1fr auto;
        align-items: center;
        gap: 6px;
        margin-top: 3px;
      }
      .lbl {
        font-size: 10px;
        opacity: 0.72;
        white-space: nowrap;
      }
      .track {
        height: 4px;
        border-radius: 999px;
        background: rgba(128, 128, 128, 0.25);
        overflow: hidden;
      }
      .fill {
        height: 100%;
        border-radius: 999px;
        transition: width 0.25s ease;
      }
      .val {
        font-size: 10px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        opacity: 0.88;
      }
      .sub {
        font-size: 9.5px;
        opacity: 0.55;
        margin-left: 3px;
      }
      .empty {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        cursor: pointer;
        opacity: 0.8;
      }
      .empty:hover {
        opacity: 1;
      }
    </style>
    <div class="card"></div>
  `;

  const card = shadow.querySelector('.card');
  let snapshot = readCachedQuota();
  let expanded = false;
  let manualGroupId = null;
  let syncing = false;
  let destroyed = false;
  let lastRenderKey = '';

  function isZhMode() {
    try {
      return controller.getState().enabled !== false;
    } catch {
      return true;
    }
  }

  function renderMetricRow(label, metric, isZh, now) {
    if (!metric || typeof metric.remainingPct !== 'number') return '';
    const rem = metric.remainingPct;
    const used = typeof metric.usedPct === 'number' ? metric.usedPct : 100 - rem;
    const cd = formatQuotaCountdown(metric.resetAt, now, isZh);
    const tip = escapeQuotaHtml(
      isZh
        ? `${label}：已消耗 ${used}% · 剩余 ${rem}%${cd ? ` · ${cd}后刷新` : ''}`
        : `${label}: ${used}% used · ${rem}% left${cd ? ` · resets in ${cd}` : ''}`
    );
    const cdHtml = cd ? `<span class="sub">${escapeQuotaHtml(cd)}</span>` : '';
    return `<div class="row" title="${tip}">
      <span class="lbl">${escapeQuotaHtml(label)}</span>
      <div class="track"><div class="fill" style="width:${rem}%;background:${quotaBarColor(rem)}"></div></div>
      <span class="val">${rem}%${cdHtml}</span>
    </div>`;
  }

  function render(force = false) {
    if (destroyed) return;
    const now = Date.now();
    const isZh = isZhMode();
    const light = isLightBackground();
    card.classList.toggle('light', light);

    if (!snapshot || !snapshot.groups || snapshot.groups.length === 0) {
      const key = `empty|${isZh}|${light}|${syncing}`;
      if (!force && key === lastRenderKey) return;
      lastRenderKey = key;
      const txt = syncing
        ? isZh ? '正在同步额度…' : 'Syncing quota…'
        : isZh ? '点击同步 5h / 7天额度' : 'Sync 5h / 7d quota';
      card.innerHTML = `<div class="empty" data-act="sync">
        <span>${txt}</span>
        <button class="refresh ${syncing ? 'spin' : ''}" type="button" data-act="sync" title="${isZh ? '同步额度' : 'Sync quota'}">↻</button>
      </div>`;
      return;
    }

    const detected = detectCurrentComposerGroup();
    const targetId = manualGroupId || detected || snapshot.groups[0].id;
    const activeGroup =
      snapshot.groups.find((g) => g.id === targetId) || snapshot.groups[0];
    const countdownSig = snapshot.groups
      .map(
        (g) =>
          `${g.id}:${g.fiveHour?.remainingPct}:${formatQuotaCountdown(g.fiveHour?.resetAt, now, isZh)}:` +
          `${g.weekly?.remainingPct}:${formatQuotaCountdown(g.weekly?.resetAt, now, isZh)}`
      )
      .join(';');
    const key = `${isZh}|${light}|${expanded}|${syncing}|${activeGroup.id}|${snapshot.plan}|${countdownSig}`;
    if (!force && key === lastRenderKey) return;
    lastRenderKey = key;

    const planText = shortenQuotaPlan(snapshot.plan);
    const grpLabel = expanded
      ? isZh ? '全部模型 ▴' : 'All Models ▴'
      : `${isZh ? activeGroup.labelZh : activeGroup.labelEn}${snapshot.groups.length > 1 ? ' ▾' : ''}`;

    const planHtml = planText ? `<span class="plan">${escapeQuotaHtml(planText)}</span>` : '';
    const l5 = isZh ? '5小时' : '5h';
    const l7 = isZh ? '7天' : '7d';

    let bodyHtml = '';
    if (expanded && snapshot.groups.length > 1) {
      bodyHtml = snapshot.groups
        .map(
          (g) =>
            `<div class="grp-title">${escapeQuotaHtml(isZh ? g.labelZh : g.labelEn)}</div>` +
            renderMetricRow(l5, g.fiveHour, isZh, now) +
            renderMetricRow(l7, g.weekly, isZh, now)
        )
        .join('');
    } else {
      bodyHtml =
        renderMetricRow(l5, activeGroup.fiveHour, isZh, now) +
        renderMetricRow(l7, activeGroup.weekly, isZh, now);
    }

    const syncTip = isZh
      ? '一键同步最新 5 小时与 7 天额度'
      : 'Sync latest 5h & 7d quota';
    const toggleTip =
      snapshot.groups.length > 1
        ? isZh ? '点击展开/收起全部模型组' : 'Toggle all model groups'
        : '';

    card.innerHTML = `<div class="hdr">
      <div class="hdr-left" data-act="toggle" title="${escapeQuotaHtml(toggleTip)}">
        ${planHtml}
        <span class="grp">${escapeQuotaHtml(grpLabel)}</span>
      </div>
      <button class="refresh ${syncing ? 'spin' : ''}" type="button" data-act="sync" title="${escapeQuotaHtml(syncTip)}">↻</button>
    </div>${bodyHtml}`;
  }

  function tryPassiveCapture() {
    const modelsRoot = findModelsQuotaRoot();
    if (!modelsRoot) return false;
    const rawText = modelsRoot.innerText || '';
    if (!rawText) return false;
    const lines = rawText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const parsed = parseQuotaSnapshotFromLines(lines, Date.now());
    if (!parsed) return false;
    snapshot = parsed;
    saveCachedQuota(snapshot);
    render();
    return true;
  }

  function reposition() {
    if (destroyed) return;
    // Hide while Settings -> Models overlay is open so card never overlaps the modal
    if (findModelsQuotaRoot()) {
      host.style.display = 'none';
      tryPassiveCapture();
      return;
    }
    const settingsBtn = findSidebarSettingsButton();
    if (!settingsBtn) {
      host.style.display = 'none';
      return;
    }
    const rc = settingsBtn.getBoundingClientRect();
    const bottomOffset = Math.max(52, Math.round(window.innerHeight - rc.top + 16));
    host.style.left = `${Math.round(rc.left)}px`;
    host.style.width = `${Math.round(rc.width)}px`;
    host.style.bottom = `${bottomOffset}px`;
    host.style.display = 'block';
  }

  async function syncNow() {
    if (syncing || destroyed) return;
    const settingsBtn = findSidebarSettingsButton();
    if (!settingsBtn) return;

    syncing = true;
    render();
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      settingsBtn.click();
      await wait(350);

      const modelsTab = Array.from(document.querySelectorAll('button, [role="tab"], a')).find(
        (b) => /^(模型|Models|模型与用量|Models & Usage)$/.test((b.textContent || '').trim())
      );
      if (modelsTab) {
        modelsTab.click();
        await wait(350);
      }

      const refreshBtn = Array.from(document.querySelectorAll('button')).find((b) => {
        const hint = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
        return /Refresh quota|刷新配额/.test(hint);
      });
      if (refreshBtn) {
        refreshBtn.click();
        await wait(450);
      }

      let ok = false;
      for (let i = 0; i < 8; i++) {
        if (tryPassiveCapture()) {
          ok = true;
          break;
        }
        await wait(250);
      }

      // Close Settings modal cleanly to return user to their conversation
      const closeBtn = Array.from(document.querySelectorAll('button')).find((b) => {
        const hint = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
        const rc = b.getBoundingClientRect();
        return (
          (/close|关闭/i.test(hint) ||
            (rc.top < 100 && rc.right > window.innerWidth - 100 && b.querySelector('svg'))) &&
          rc.width > 0
        );
      });
      if (closeBtn) {
        closeBtn.click();
      } else {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }
      await wait(150);

      if (ok && controller && typeof controller.__showToast === 'function') {
        controller.__showToast(isZhMode() ? '已同步最新 5 小时与 7 天配额' : 'Quota synced');
      }
    } finally {
      syncing = false;
      reposition();
      render();
    }
  }

  card.addEventListener('click', (e) => {
    const target = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!target) return;
    const act = target.getAttribute('data-act');
    if (act === 'sync') {
      e.stopPropagation();
      syncNow();
    } else if (act === 'toggle') {
      if (snapshot && snapshot.groups && snapshot.groups.length > 1) {
        expanded = !expanded;
        if (!expanded) manualGroupId = null;
        render();
      }
    }
  });

  const onResize = () => reposition();
  window.addEventListener('resize', onResize, { passive: true });
  const layoutTimer = setInterval(() => {
    reposition();
    if (snapshot) render();
  }, 1500);

  document.documentElement.appendChild(host);
  reposition();
  render();

  return {
    update() {
      reposition();
      render();
    },
    syncNow,
    getSnapshot: () => snapshot,
    destroy() {
      destroyed = true;
      clearInterval(layoutTimer);
      window.removeEventListener('resize', onResize);
      host.remove();
    },
  };
}
