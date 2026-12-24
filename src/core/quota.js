const QUOTA_STORAGE_KEY = 'ag_zh_lite_quota_v1';
const QUOTA_HOST_ID = 'ag-zh-quota-host';
const QUOTA_SILENT_STYLE_ID = 'ag-zh-silent-quota-sync';
const QUOTA_AUTO_SYNC_COOLDOWN_MS = 30000;
const QUOTA_USER_IDLE_GUARD_MS = 2500;
const QUOTA_REFRESH_TIMEOUT_MS = 8000;

/**
 * Pure guard deciding whether an automatic post-reply silent quota sync is safe to run.
 */
export function shouldTriggerAutoQuotaSync({
  now,
  lastSyncAt,
  lastUserKeyAt,
  hasOpenDialog,
  isSyncing,
  cooldownMs = QUOTA_AUTO_SYNC_COOLDOWN_MS,
  userIdleMs = QUOTA_USER_IDLE_GUARD_MS,
}) {
  if (isSyncing || hasOpenDialog) return false;
  if (lastSyncAt > 0 && now - lastSyncAt < cooldownMs) return false;
  if (lastUserKeyAt > 0 && now - lastUserKeyAt < userIdleMs) return false;
  return true;
}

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

    if (!/weekly limit does not currently apply|不适用每周配额/i.test(line)) {
      const resetMatch =
        /(?:将在\s*(.+?)\s*后(?:完全)?刷新|(?:fully\s+)?refresh in\s*([^.。]+))/i.exec(line);
      if (resetMatch) {
        const rawDur = (resetMatch[1] || resetMatch[2] || '').trim();
        const ms = parseQuotaDurationMs(rawDur);
        currentMetric.resetRaw = rawDur;
        currentMetric.resetAt = ms ? now + ms : null;
        continue;
      }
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
  if (diff <= 0) return isZh ? '待刷新' : 'Due';
  const totalMin = Math.ceil(diff / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return isZh ? `${days}天${hours}时` : `${days}d ${hours}h`;
  if (hours > 0) return isZh ? `${hours}时${mins}分` : `${hours}h ${mins}m`;
  return isZh ? `${Math.max(1, mins)}分` : `${Math.max(1, mins)}m`;
}

export function formatQuotaMetricTooltip(label, metric, now = Date.now(), isZh = true) {
  const rem = metric.remainingPct;
  const used = typeof metric.usedPct === 'number' ? metric.usedPct : 100 - rem;
  if (typeof metric.resetAt === 'number' && Number.isFinite(metric.resetAt)) {
    if (metric.resetAt <= now) {
      return isZh
        ? `${label}：上次快照已消耗 ${used}% · 剩余 ${rem}% · 重置时间已到，可点击刷新`
        : `${label}: ${used}% used · ${rem}% left · reset time reached, click refresh`;
    }
    const cd = formatQuotaCountdown(metric.resetAt, now, isZh);
    return isZh
      ? `${label}：已消耗 ${used}% · 剩余 ${rem}% · ${cd}后刷新`
      : `${label}: ${used}% used · ${rem}% left · resets in ${cd}`;
  }
  return isZh
    ? `${label}：已消耗 ${used}% · 剩余 ${rem}%`
    : `${label}: ${used}% used · ${rem}% left`;
}

/**
 * Merge a freshly captured snapshot with the previous snapshot so that when Antigravity's
 * coarse countdown text (e.g. "3 days, 4 hours") and remaining % haven't changed,
 * resetAt does NOT drift forward on every passive capture.
 */
export function mergeQuotaSnapshots(prev, next) {
  if (!next) return prev || null;
  if (!prev || !Array.isArray(prev.groups)) return next;

  const preserveMetric = (prevM, nextM) => {
    if (!nextM) return null;
    if (
      prevM &&
      prevM.remainingPct === nextM.remainingPct &&
      prevM.resetRaw &&
      prevM.resetRaw === nextM.resetRaw &&
      typeof prevM.resetAt === 'number' &&
      Number.isFinite(prevM.resetAt) &&
      prevM.resetAt <= (nextM.resetAt ?? Infinity)
    ) {
      return { ...nextM, resetAt: prevM.resetAt };
    }
    return nextM;
  };

  return {
    ...next,
    groups: next.groups.map((ng) => {
      const pg = prev.groups.find((g) => g.id === ng.id);
      if (!pg) return ng;
      return {
        ...ng,
        fiveHour: preserveMetric(pg.fiveHour, ng.fiveHour),
        weekly: preserveMetric(pg.weekly, ng.weekly),
      };
    }),
  };
}

export function getQuotaContentSignature(snap) {
  if (!snap || !Array.isArray(snap.groups)) return '';
  return (
    `${snap.plan || ''}|` +
    snap.groups
      .map(
        (g) =>
          `${g.id}:${g.fiveHour?.remainingPct ?? ''}:${g.fiveHour?.resetRaw || ''}:` +
          `${g.weekly?.remainingPct ?? ''}:${g.weekly?.resetRaw || ''}`
      )
      .join(';')
  );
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

function quotaBarGradient(remainingPct) {
  if (remainingPct <= 20) return 'linear-gradient(90deg, #dc2626, #f87171)';
  if (remainingPct < 50) return 'linear-gradient(90deg, #d97706, #fbbf24)';
  return 'linear-gradient(90deg, #10b981, #34d399)';
}

function quotaStatusColor(remainingPct) {
  if (remainingPct <= 20) return '#f87171';
  if (remainingPct < 50) return '#fbbf24';
  return '#34d399';
}

function formatSyncAge(capturedAt, now, isZh) {
  if (typeof capturedAt !== 'number' || !Number.isFinite(capturedAt)) return '';
  const mins = Math.floor(Math.max(0, now - capturedAt) / 60000);
  if (mins < 1) return isZh ? '刚刚同步' : 'Synced just now';
  if (mins < 60) return isZh ? `${mins}分钟前同步` : `Synced ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return isZh ? `${hrs}小时前同步` : `Synced ${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return isZh ? `${days}天前同步` : `Synced ${days}d ago`;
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

export function computeQuotaFooterPaddingTop(cardHeight, sidebarHeight = 0, gap = 8) {
  const h = Math.ceil(Number(cardHeight) || 0);
  if (h <= 0) return 0;
  const desired = h + gap * 2;
  if (typeof sidebarHeight === 'number' && sidebarHeight > 0) {
    const maxReserve = Math.max(0, Math.floor(sidebarHeight * 0.48));
    if (maxReserve > 0) return Math.min(desired, maxReserve);
  }
  return desired;
}

function isOpaqueCssColor(color) {
  if (!color || color === 'transparent') return false;
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([\d.]+)\s*\)/i.exec(color);
  if (m && Number(m[1]) < 0.9) return false;
  return true;
}

function findSidebarFooterLayout(settingsBtn) {
  if (!settingsBtn || !settingsBtn.parentElement) return null;
  const footer = settingsBtn.parentElement;
  const sidebar = footer.parentElement;
  if (!sidebar || typeof getComputedStyle !== 'function') return null;

  const sidebarStyle = getComputedStyle(sidebar);
  const isFlexCol =
    sidebarStyle.display &&
    sidebarStyle.display.includes('flex') &&
    sidebarStyle.flexDirection === 'column';
  if (!isFlexCol) return null;

  // Confirm sidebar contains a scrollable/flexible list sibling above the footer
  let hasScrollableSibling = false;
  for (let i = 0; i < sidebar.children.length; i++) {
    const ch = sidebar.children[i];
    if (ch === footer) continue;
    const cs = getComputedStyle(ch);
    if (
      cs.overflowY === 'auto' ||
      cs.overflowY === 'scroll' ||
      cs.overflowY === 'overlay' ||
      Number(cs.flexGrow) > 0
    ) {
      hasScrollableSibling = true;
      break;
    }
  }
  if (!hasScrollableSibling) return null;

  // Walk up slightly if needed to find the opaque sidebar background color
  let bgColor = '';
  let node = sidebar;
  for (let i = 0; i < 4 && node; i++) {
    const c = getComputedStyle(node).backgroundColor || '';
    if (isOpaqueCssColor(c)) {
      bgColor = c;
      break;
    }
    node = node.parentElement;
  }

  return { footer, sidebar, bgColor };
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

function isAgentCurrentlyRunning() {
  if (typeof document === 'undefined') return false;
  const cancelBtn = document.querySelector(
    'button[aria-label="取消 (⌃C)"], button[aria-label="Cancel (⌃C)"]'
  );
  if (!cancelBtn) return false;
  const rc = cancelBtn.getBoundingClientRect();
  return rc.width > 0 && rc.height > 0;
}

function hasAnyOpenModal() {
  if (typeof document === 'undefined') return false;
  const el = document.querySelector(
    '.settings-modal-backdrop, [role="dialog"], [role="alertdialog"]'
  );
  if (!el) return false;
  const rc = el.getBoundingClientRect();
  return rc.width > 0 && rc.height > 0;
}

export function isQuotaRefreshButtonLoading(btn) {
  if (!btn) return false;
  if (btn.disabled) return true;
  if (typeof btn.getAttribute === 'function' && btn.getAttribute('aria-busy') === 'true') {
    return true;
  }
  if (typeof btn.querySelector === 'function' && btn.querySelector('.animate-spin')) {
    return true;
  }
  return false;
}

/**
 * Pick the Settings navigation tab that hosts Model Quota / Usage.
 * Antigravity >= 2.43.0 split "Models & Usage" into separate "Models" and "Usage" tabs,
 * so dedicated Usage/Quota tabs must take priority over legacy "Models".
 */
export function selectQuotaSettingsTab(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const getText = (item) =>
    String(typeof item === 'string' ? item : (item && (item.text ?? item.textContent)) || '').trim();
  const preferred = candidates.find((item) =>
    /^(用量|Usage|配额|Quota|用量与配额|Usage & Quota|模型与用量|Models & Usage)$/i.test(getText(item))
  );
  if (preferred) return preferred;
  return candidates.find((item) => /^(模型|Models)$/i.test(getText(item))) || null;
}

function setSilentSettingsMask(active) {
  if (typeof document === 'undefined') return;
  const existing = document.getElementById(QUOTA_SILENT_STYLE_ID);
  if (!active) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;
  const style = document.createElement('style');
  style.id = QUOTA_SILENT_STYLE_ID;
  style.textContent =
    '.settings-modal-backdrop, .settings-modal-container {' +
    'opacity: 0 !important; pointer-events: none !important; transition: none !important; animation: none !important;' +
    '}';
  (document.head || document.documentElement).appendChild(style);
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
      :host {
        all: initial;
      }
      .card {
        box-sizing: border-box;
        width: 100%;
        padding: 9px 11px 8px;
        border-radius: 10px;
        border: 1px solid rgba(255, 255, 255, 0.085);
        background: #1a1b20;
        background: color-mix(in srgb, var(--ag-q-base, #121216) 95%, #ffffff 5%);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.045);
        color: #e4e4e7;
        font: 400 11px/1.3 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
        user-select: none;
        transition: background 0.16s ease, border-color 0.16s ease;
      }
      .card:hover {
        background: #212228;
        background: color-mix(in srgb, var(--ag-q-base, #121216) 92%, #ffffff 8%);
        border-color: rgba(255, 255, 255, 0.13);
      }
      .card.light {
        border-color: rgba(0, 0, 0, 0.085);
        background: #f4f4f6;
        background: color-mix(in srgb, var(--ag-q-base, #ffffff) 96%, #000000 4%);
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.65);
        color: #27272a;
      }
      .card.light:hover {
        background: #ececef;
        background: color-mix(in srgb, var(--ag-q-base, #ffffff) 93%, #000000 7%);
        border-color: rgba(0, 0, 0, 0.14);
      }
      .hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 8px;
      }
      .hdr-left {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
        cursor: pointer;
        padding: 1px 2px;
        margin: -1px -2px;
        border-radius: 5px;
      }
      .hdr-left:hover .grp {
        opacity: 1;
      }
      .plan {
        padding: 1.5px 5.5px;
        border-radius: 5px;
        background: rgba(255, 255, 255, 0.075);
        border: 1px solid rgba(255, 255, 255, 0.08);
        color: #d4d4d8;
        font-size: 9.5px;
        font-weight: 600;
        letter-spacing: 0.2px;
        white-space: nowrap;
      }
      .card.light .plan {
        background: rgba(0, 0, 0, 0.06);
        border-color: rgba(0, 0, 0, 0.08);
        color: #3f3f46;
      }
      .grp {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        font-size: 11px;
        font-weight: 500;
        opacity: 0.86;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        transition: opacity 0.14s ease;
      }
      .chev {
        width: 11px;
        height: 11px;
        opacity: 0.55;
        flex-shrink: 0;
        transition: transform 0.18s ease;
      }
      .chev.open {
        transform: rotate(180deg);
      }
      .refresh {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        padding: 0;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: inherit;
        opacity: 0.52;
        cursor: pointer;
        flex-shrink: 0;
        transition: opacity 0.14s ease, background 0.14s ease;
      }
      .refresh:hover {
        opacity: 1;
        background: rgba(255, 255, 255, 0.09);
      }
      .card.light .refresh:hover {
        background: rgba(0, 0, 0, 0.07);
      }
      .refresh svg {
        width: 12px;
        height: 12px;
      }
      .refresh.spin svg {
        animation: ag-q-spin 0.85s linear infinite;
      }
      .refresh.spin {
        opacity: 0.95;
      }
      @keyframes ag-q-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      .section + .section {
        margin-top: 8px;
        padding-top: 7px;
        border-top: 1px solid rgba(255, 255, 255, 0.065);
      }
      .card.light .section + .section {
        border-top-color: rgba(0, 0, 0, 0.07);
      }
      .grp-title {
        font-size: 10px;
        font-weight: 600;
        letter-spacing: 0.2px;
        opacity: 0.62;
        margin-bottom: 5px;
      }
      .metric + .metric {
        margin-top: 7px;
      }
      .meta-row {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 4px;
      }
      .lbl {
        font-size: 10.5px;
        opacity: 0.7;
        white-space: nowrap;
      }
      .val-wrap {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
      }
      .pct {
        font-size: 10.5px;
        font-weight: 600;
        letter-spacing: -0.1px;
      }
      .sep {
        opacity: 0.3;
        font-size: 9px;
      }
      .cd {
        font-size: 9.5px;
        opacity: 0.52;
      }
      .track {
        width: 100%;
        height: 4px;
        border-radius: 999px;
        background: rgba(255, 255, 255, 0.085);
        overflow: hidden;
      }
      .card.light .track {
        background: rgba(0, 0, 0, 0.085);
      }
      .fill {
        height: 100%;
        border-radius: 999px;
        transition: width 0.3s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-top: 7px;
        padding-top: 5px;
        border-top: 1px solid rgba(255, 255, 255, 0.055);
        font-size: 9.5px;
        opacity: 0.45;
      }
      .card.light .foot {
        border-top-color: rgba(0, 0, 0, 0.06);
      }
      .foot-btn {
        border: 0;
        padding: 0;
        background: transparent;
        color: inherit;
        font: inherit;
        cursor: pointer;
        opacity: 0.85;
      }
      .foot-btn:hover {
        opacity: 1;
        text-decoration: underline;
      }
      .empty {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        cursor: pointer;
        opacity: 0.78;
        font-size: 11px;
      }
      .empty:hover {
        opacity: 1;
      }
    </style>
    <div class="card"></div>
  `;

  const SVG_REFRESH =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>';
  const SVG_CHEVRON =
    '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';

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
    const cd = formatQuotaCountdown(metric.resetAt, now, isZh);
    const tip = escapeQuotaHtml(formatQuotaMetricTooltip(label, metric, now, isZh));
    const remLabel = isZh ? `剩 ${rem}%` : `${rem}%`;
    const cdHtml = cd ? `<span class="sep">·</span><span class="cd">${escapeQuotaHtml(cd)}</span>` : '';
    return `<div class="metric" title="${tip}">
      <div class="meta-row">
        <span class="lbl">${escapeQuotaHtml(label)}</span>
        <span class="val-wrap">
          <span class="pct" style="color:${quotaStatusColor(rem)}">${remLabel}</span>${cdHtml}
        </span>
      </div>
      <div class="track"><div class="fill" style="width:${rem}%;background:${quotaBarGradient(rem)}"></div></div>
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
        ? isZh ? '正在静默同步额度…' : 'Syncing quota…'
        : isZh ? '点击同步 5小时 / 7天额度' : 'Sync 5h / 7d quota';
      card.innerHTML = `<div class="empty" data-act="sync">
        <span>${txt}</span>
        <button class="refresh ${syncing ? 'spin' : ''}" type="button" data-act="sync" title="${isZh ? '静默刷新最新配额' : 'Refresh quota'}">${SVG_REFRESH}</button>
      </div>`;
      return;
    }

    const detected = detectCurrentComposerGroup();
    const targetId = manualGroupId || detected || snapshot.groups[0].id;
    const activeGroup =
      snapshot.groups.find((g) => g.id === targetId) || snapshot.groups[0];
    const ageText = formatSyncAge(snapshot.capturedAt, now, isZh);
    const countdownSig = snapshot.groups
      .map(
        (g) =>
          `${g.id}:${g.fiveHour?.remainingPct}:${formatQuotaCountdown(g.fiveHour?.resetAt, now, isZh)}:` +
          `${g.weekly?.remainingPct}:${formatQuotaCountdown(g.weekly?.resetAt, now, isZh)}`
      )
      .join(';');
    const key = `${isZh}|${light}|${expanded}|${syncing}|${activeGroup.id}|${snapshot.plan}|${ageText}|${countdownSig}`;
    if (!force && key === lastRenderKey) return;
    lastRenderKey = key;

    const planText = shortenQuotaPlan(snapshot.plan);
    const hasMultiple = snapshot.groups.length > 1;
    const grpText = expanded
      ? isZh ? '全部模型' : 'All Models'
      : isZh ? activeGroup.labelZh : activeGroup.labelEn;
    const chevHtml = hasMultiple
      ? SVG_CHEVRON.replace('class="chev"', `class="chev${expanded ? ' open' : ''}"`)
      : '';

    const planHtml = planText ? `<span class="plan">${escapeQuotaHtml(planText)}</span>` : '';
    const l5 = isZh ? '5小时限额' : '5-hour limit';
    const l7 = isZh ? '7天限额' : 'Weekly limit';

    let bodyHtml = '';
    if (expanded && hasMultiple) {
      bodyHtml = snapshot.groups
        .map(
          (g) =>
            `<div class="section"><div class="grp-title">${escapeQuotaHtml(isZh ? g.labelZh : g.labelEn)}</div>` +
            renderMetricRow(l5, g.fiveHour, isZh, now) +
            renderMetricRow(l7, g.weekly, isZh, now) +
            '</div>'
        )
        .join('');
    } else {
      bodyHtml = `<div class="section">${renderMetricRow(l5, activeGroup.fiveHour, isZh, now)}${renderMetricRow(l7, activeGroup.weekly, isZh, now)}</div>`;
    }

    const syncTip = isZh
      ? '刷新当前限额（回复完成后自动同步）'
      : 'Refresh current quota (auto-syncs after replies)';
    const toggleTip = hasMultiple
      ? isZh ? '点击展开/收起全部模型组' : 'Toggle all model groups'
      : '';
    const footToggle = hasMultiple
      ? `<button class="foot-btn" type="button" data-act="toggle">${expanded ? (isZh ? '收起' : 'Less') : (isZh ? '全部模型' : 'All')}</button>`
      : '';

    card.innerHTML = `<div class="hdr">
      <div class="hdr-left" data-act="toggle" title="${escapeQuotaHtml(toggleTip)}">
        ${planHtml}
        <span class="grp">${escapeQuotaHtml(grpText)}${chevHtml}</span>
      </div>
      <button class="refresh ${syncing ? 'spin' : ''}" type="button" data-act="sync" title="${escapeQuotaHtml(syncTip)}">${SVG_REFRESH}</button>
    </div>${bodyHtml}<div class="foot"><span>${escapeQuotaHtml(ageText)}</span>${footToggle}</div>`;
  }

  function tryPassiveCapture(explicitRoot = null, { forceTimestamp = false } = {}) {
    if (destroyed) return false;
    const modelsRoot = explicitRoot || findModelsQuotaRoot();
    if (!modelsRoot) return false;
    const rawText = modelsRoot.innerText || modelsRoot.textContent || '';
    if (!rawText) return false;
    const lines = rawText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const parsed = parseQuotaSnapshotFromLines(lines, Date.now());
    if (!parsed) return false;

    const merged = mergeQuotaSnapshots(snapshot, parsed);
    const unchanged =
      snapshot && getQuotaContentSignature(snapshot) === getQuotaContentSignature(merged);
    if (unchanged && !forceTimestamp) {
      return true;
    }
    snapshot = merged;
    saveCachedQuota(snapshot);
    render(true);
    return true;
  }

  let reservedFooter = null;
  let reservedFooterOrigPaddingTop = '';
  let observedSidebar = null;
  let resizeObserver = null;

  function clearReservedFooterSpace() {
    if (!reservedFooter) return;
    try {
      if (reservedFooter.isConnected) {
        reservedFooter.style.paddingTop = reservedFooterOrigPaddingTop;
      }
    } catch {
      // ignore detached element errors
    }
    reservedFooter = null;
    reservedFooterOrigPaddingTop = '';
  }

  function syncReservedFooterSpace(layout, cardHeight) {
    if (!layout || !layout.footer) {
      clearReservedFooterSpace();
      return;
    }
    if (reservedFooter && reservedFooter !== layout.footer) {
      clearReservedFooterSpace();
    }
    if (!reservedFooter) {
      reservedFooter = layout.footer;
      reservedFooterOrigPaddingTop = layout.footer.style.paddingTop || '';
    }
    const sidebarHeight = layout.sidebar ? layout.sidebar.getBoundingClientRect().height : 0;
    const padTop = computeQuotaFooterPaddingTop(cardHeight, sidebarHeight, 8);
    const nextValue = padTop > 0 ? `${padTop}px` : reservedFooterOrigPaddingTop;
    if (layout.footer.style.paddingTop !== nextValue) {
      layout.footer.style.paddingTop = nextValue;
    }
    if (layout.bgColor) {
      host.style.setProperty('--ag-q-base', layout.bgColor);
    }
    if (resizeObserver && layout.sidebar && observedSidebar !== layout.sidebar) {
      if (observedSidebar) {
        try {
          resizeObserver.unobserve(observedSidebar);
        } catch {}
      }
      observedSidebar = layout.sidebar;
      try {
        resizeObserver.observe(observedSidebar);
      } catch {}
    }
  }

  function reposition() {
    if (destroyed) return;
    // During our own silent sync, keep the bottom-left card visible with spinning indicator
    if (syncing) return;
    // Hide while user manually opened Settings -> Models overlay so card never overlaps the modal
    if (findModelsQuotaRoot()) {
      host.style.display = 'none';
      tryPassiveCapture();
      return;
    }
    const settingsBtn = findSidebarSettingsButton();
    if (!settingsBtn) {
      host.style.display = 'none';
      clearReservedFooterSpace();
      return;
    }
    const rc = settingsBtn.getBoundingClientRect();
    const bottomOffset = Math.max(44, Math.round(window.innerHeight - rc.top + 8));
    host.style.left = `${Math.round(rc.left)}px`;
    host.style.width = `${Math.round(rc.width)}px`;
    host.style.bottom = `${bottomOffset}px`;
    host.style.display = 'block';

    const cardHeight = host.getBoundingClientRect().height;
    const layout = findSidebarFooterLayout(settingsBtn);
    syncReservedFooterSpace(layout, cardHeight);
  }

  let lastSyncAt = 0;
  let lastUserKeyAt = 0;
  let wasRunning = false;
  let postReplyTimer = null;

  function restorePreviousFocus(prevFocus) {
    try {
      if (
        prevFocus &&
        prevFocus !== document.body &&
        prevFocus.isConnected &&
        typeof prevFocus.focus === 'function'
      ) {
        prevFocus.focus({ preventScroll: true });
      }
    } catch {
      // ignore focus errors
    }
  }

  async function syncNow({ isAuto = false } = {}) {
    if (syncing || destroyed) return false;
    if (hasAnyOpenModal()) return false;
    const settingsBtn = findSidebarSettingsButton();
    if (!settingsBtn) return false;

    const prevFocus = document.activeElement;
    syncing = true;
    render(true);

    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitFor = async (finder, timeoutMs = 1600) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline && !destroyed) {
        const el = finder();
        if (el) return el;
        await wait(30);
      }
      return null;
    };

    let captured = false;
    let refreshed = false;
    let openedDialog = null;
    let openedByThisSync = false;

    const closeOwnedDialog = async () => {
      if (!openedByThisSync) return;
      openedByThisSync = false;
      // If we already bound the exact dialog instance we opened and it's already gone, do NOT touch any newer dialog
      if (openedDialog && !openedDialog.isConnected) return;
      const dialogEl =
        openedDialog ||
        document.querySelector('.settings-modal-container, .settings-modal-backdrop [role="dialog"]');
      if (!dialogEl) return;
      const closeInDialog = Array.from(dialogEl.querySelectorAll('button')).find((b) => {
        const hint =
          (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
        const rc = b.getBoundingClientRect();
        const drc = dialogEl.getBoundingClientRect();
        return (
          (/close|关闭/i.test(hint) ||
            (rc.top < drc.top + 80 && rc.right > drc.right - 80 && b.querySelector('svg'))) &&
          rc.width > 0
        );
      });
      if (closeInDialog) {
        closeInDialog.click();
      }
      await wait(60);
      if (dialogEl.isConnected && document.querySelector('.settings-modal-backdrop')) {
        dialogEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await wait(80);
      }
    };

    setSilentSettingsMask(true);
    try {
      settingsBtn.click();
      openedByThisSync = true;

      const dialog = await waitFor(() =>
        document.querySelector('.settings-modal-container, .settings-modal-backdrop [role="dialog"]')
      );
      openedDialog = dialog;
      if (destroyed) {
        await closeOwnedDialog();
        return false;
      }
      const scope = dialog || document;

      const quotaTab = await waitFor(() =>
        selectQuotaSettingsTab(Array.from(scope.querySelectorAll('button, [role="tab"], a')))
      );
      if (destroyed) {
        await closeOwnedDialog();
        return false;
      }
      if (quotaTab) {
        quotaTab.click();
      }

      const findVisibleRefreshBtn = () =>
        Array.from(scope.querySelectorAll('button')).find((b) => {
          const hint = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '');
          const rc = b.getBoundingClientRect();
          return /Refresh quota|刷新配额/i.test(hint) && rc.width > 0 && rc.height > 0;
        });

      const refreshBtn = await waitFor(findVisibleRefreshBtn);
      if (destroyed) {
        await closeOwnedDialog();
        return false;
      }

      if (refreshBtn) {
        // Opportunistically absorb any fresher already-rendered numbers before triggering refresh
        tryPassiveCapture(dialog, { forceTimestamp: false });
        const prevSig = getQuotaContentSignature(snapshot);
        refreshBtn.click();
        refreshed = true;
        const refreshClickedAt = Date.now();
        let sawLoading = false;
        await wait(120);
        const deadline = refreshClickedAt + QUOTA_REFRESH_TIMEOUT_MS;
        while (Date.now() < deadline && !destroyed && (!dialog || dialog.isConnected)) {
          if (isQuotaRefreshButtonLoading(refreshBtn)) {
            sawLoading = true;
            await wait(80);
            continue;
          }
          if (tryPassiveCapture(dialog, { forceTimestamp: true })) {
            captured = true;
            const nextSig = getQuotaContentSignature(snapshot);
            if (sawLoading || (nextSig !== prevSig && prevSig)) break;
            if (Date.now() - refreshClickedAt >= 750) break;
          }
          await wait(80);
        }
      } else {
        await wait(300);
        if (!destroyed) {
          captured = tryPassiveCapture(dialog, { forceTimestamp: false });
        }
      }

      if (destroyed) {
        await closeOwnedDialog();
        return false;
      }

      // Immediately close ONLY the Settings dialog opened by this sync
      await closeOwnedDialog();
      if (destroyed) return false;

      if (captured) {
        lastSyncAt = Date.now();
      }
      if (!isAuto && controller && typeof controller.__showToast === 'function') {
        if (refreshed && captured) {
          controller.__showToast(isZhMode() ? '已同步当前限额' : 'Quota synced');
        } else {
          controller.__showToast(
            isZhMode() ? '限额同步超时，请稍后重试' : 'Quota sync timed out, try again'
          );
        }
      }
      return refreshed && captured;
    } finally {
      setSilentSettingsMask(false);
      syncing = false;
      if (!destroyed) {
        restorePreviousFocus(prevFocus);
        reposition();
        render(true);
      }
    }
  }

  function schedulePostReplySync() {
    if (postReplyTimer) clearTimeout(postReplyTimer);
    postReplyTimer = setTimeout(() => {
      postReplyTimer = null;
      if (destroyed || isAgentCurrentlyRunning()) return;
      const ok = shouldTriggerAutoQuotaSync({
        now: Date.now(),
        lastSyncAt,
        lastUserKeyAt,
        hasOpenDialog: hasAnyOpenModal(),
        isSyncing: syncing,
      });
      if (ok) {
        syncNow({ isAuto: true });
      }
    }, 1200);
  }

  card.addEventListener('click', (e) => {
    const target = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!target) return;
    const act = target.getAttribute('data-act');
    if (act === 'sync') {
      e.stopPropagation();
      syncNow({ isAuto: false });
    } else if (act === 'toggle') {
      if (snapshot && snapshot.groups && snapshot.groups.length > 1) {
        expanded = !expanded;
        if (!expanded) manualGroupId = null;
        render(true);
        reposition();
      }
    }
  });

  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(() => {
      reposition();
    });
    try {
      resizeObserver.observe(card);
    } catch {
      // ignore ResizeObserver errors
    }
  }

  const onResize = () => reposition();
  const onUserKey = () => {
    lastUserKeyAt = Date.now();
  };
  window.addEventListener('resize', onResize, { passive: true });
  document.addEventListener('keydown', onUserKey, true);

  const layoutTimer = setInterval(() => {
    const runningNow = isAgentCurrentlyRunning();
    if (wasRunning && !runningNow) {
      schedulePostReplySync();
    }
    wasRunning = runningNow;
    reposition();
    if (snapshot) render();
  }, 1000);

  document.documentElement.appendChild(host);
  render();
  reposition();

  return {
    update() {
      render(true);
      reposition();
    },
    syncNow,
    getSnapshot: () => snapshot,
    destroy() {
      destroyed = true;
      if (postReplyTimer) clearTimeout(postReplyTimer);
      clearInterval(layoutTimer);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('keydown', onUserKey, true);
      if (resizeObserver) {
        resizeObserver.disconnect();
        resizeObserver = null;
      }
      observedSidebar = null;
      clearReservedFooterSpace();
      if (!syncing) {
        setSilentSettingsMask(false);
      } else {
        setTimeout(() => setSilentSettingsMask(false), 300);
      }
      host.remove();
    },
  };
}
