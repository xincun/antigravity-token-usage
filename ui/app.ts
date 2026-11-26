import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

type RangeKey = 'today' | '7d' | '30d' | 'all';
type ClientKey = 'all' | 'app' | 'cli' | 'ide';
type SortKey = 'recent' | 'total' | 'nonCache' | 'output' | 'peakContext';

interface ModelBreakdown {
  model: string;
  stepsCount: number;
  conversationsCount?: number;
  uncachedInput: number;
  cacheRead: number;
  output: number;
  totalTokens: number;
  nonCacheTokens?: number;
  cacheHitRate?: number;
}

interface DailyPoint {
  date: string;
  uncachedInput: number;
  cacheRead: number;
  output: number;
  totalTokens: number;
  nonCacheTokens: number;
  stepsCount: number;
  conversationsCount: number;
}

interface ConversationSummary {
  id: string;
  shortId: string;
  client: string;
  title: string;
  isSubagent: boolean;
  runState?: string;
  startedAt: string;
  updatedAt: string;
  startedAtMs: number;
  updatedAtMs: number;
  uncachedInput: number;
  cacheRead: number;
  output: number;
  totalInput: number;
  totalTokens: number;
  nonCacheTokens: number;
  cacheHitRate: number;
  peakContext: number;
  latestContext: number;
  stepsCount: number;
  turnsCount: number;
  toolCallsCount: number;
  compactionsCount: number;
  primaryModel: string;
  models: ModelBreakdown[];
  rangeUncachedInput?: number;
  rangeCacheRead?: number;
  rangeOutput?: number;
  rangeTotalTokens?: number;
  rangeNonCacheTokens?: number;
  rangeCacheHitRate?: number;
  rangeStepsCount?: number;
  rangePeakContext?: number;
  rangeLatestContext?: number;
  rangeUpdatedAtMs?: number;
}

interface OverviewPayload {
  generatedAt: string;
  activeConversationId: string | null;
  filters: {
    range: RangeKey;
    client: ClientKey;
    sortBy: SortKey;
    includeSubagents: boolean;
    search: string;
  };
  summary: {
    conversationsCount: number;
    totalStoredConversations: number;
    stepsCount: number;
    turnsCount: number;
    toolCallsCount: number;
    uncachedInput: number;
    cacheRead: number;
    output: number;
    totalInput: number;
    totalTokens: number;
    nonCacheTokens: number;
    cacheHitRate: number;
    maxPeakContext: number;
  };
  dailyTrend: DailyPoint[];
  byModel: ModelBreakdown[];
  conversations: ConversationSummary[];
}

interface TurnEntry {
  turnIndex: number;
  prompt: string;
  createdAt: string | null;
  stepsCount: number;
  uncachedInput: number;
  cacheRead: number;
  output: number;
  totalTokens: number;
  peakContext: number;
  endContext: number;
  toolCallsCount: number;
  models: string[];
}

interface StepEntry {
  stepIndex: number;
  type: 'model' | 'compaction';
  turnIndex?: number;
  createdAt: string | null;
  model?: string;
  uncachedInput?: number;
  cacheRead?: number;
  output?: number;
  contextTokens?: number;
  totalTokens?: number;
  cacheHitRate?: number;
  toolCallsCount?: number;
  toolNames?: string[];
}

interface DetailPayload {
  generatedAt: string;
  conversation: ConversationSummary;
  turns: TurnEntry[];
  steps: StepEntry[];
  stepsTruncated?: boolean;
  totalStepsAvailable?: number;
}

const state = {
  mode: 'dashboard' as 'dashboard' | 'detail',
  range: '7d' as RangeKey,
  client: 'all' as ClientKey,
  sortBy: 'recent' as SortKey,
  includeSubagents: true,
  search: '',
  overview: null as OverviewPayload | null,
  selectedId: null as string | null,
  detail: null as DetailPayload | null,
  detailTab: 'turns' as 'turns' | 'steps',
  narrowDetailOpen: false,
  loadingOverview: false,
  loadingDetail: false,
  error: '' as string,
  toast: '' as string,
  canUpdateContext: false,
  reqSeq: 0,
  detailReqSeq: 0,
  searchTimer: 0 as number,
  hoveredDayIdx: -1,
  hoveredStepIdx: -1,
};

const app = new App({ name: 'Token Usage', version: '1.0.0' }, {});

function esc(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtCompact(n: number | undefined): string {
  const v = Number(n) || 0;
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

function fmtExact(n: number | undefined): string {
  return (Number(n) || 0).toLocaleString();
}

function fmtPct(r: number | undefined): string {
  const v = Number(r) || 0;
  return `${(v * 100).toFixed(1)}%`;
}

function fmtRelativeTime(ms: number | undefined): string {
  if (!ms) return '';
  const diff = Date.now() - ms;
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function fmtClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function isWideViewport(): boolean {
  return window.innerWidth >= 860;
}

function showToast(msg: string): void {
  state.toast = msg;
  render();
  window.setTimeout(() => {
    if (state.toast === msg) {
      state.toast = '';
      render();
    }
  }, 2400);
}

function stackBarHtml(newIn: number, cache: number, out: number): string {
  const total = newIn + cache + out;
  if (total <= 0) return '<div class="stack-bar"></div>';
  const pNew = (newIn / total) * 100;
  const pCache = (cache / total) * 100;
  const pOut = (out / total) * 100;
  return `<div class="stack-bar" title="新增输入 ${fmtExact(newIn)} / 缓存读取 ${fmtExact(cache)} / 输出 ${fmtExact(out)}">
    <div class="stack-seg-new" style="width:${pNew.toFixed(2)}%"></div>
    <div class="stack-seg-cache" style="width:${pCache.toFixed(2)}%"></div>
    <div class="stack-seg-out" style="width:${pOut.toFixed(2)}%"></div>
  </div>`;
}

function renderDailyTrendSvg(days: DailyPoint[]): string {
  if (!days || days.length === 0) return '';
  const w = 360;
  const h = 76;
  const padX = 4;
  const padY = 6;
  const maxVal = Math.max(...days.map((d) => d.totalTokens), 1);
  const gap = 3;
  const barW = Math.max(4, (w - padX * 2 - gap * (days.length - 1)) / days.length);

  const bars = days
    .map((d, idx) => {
      const x = padX + idx * (barW + gap);
      const totalH = Math.max(2, ((d.totalTokens / maxVal) * (h - padY * 2)));
      const denom = Math.max(d.totalTokens, 1);
      const outH = (d.output / denom) * totalH;
      const newH = (d.uncachedInput / denom) * totalH;
      const cacheH = Math.max(0, totalH - outH - newH);

      const yCache = h - padY - cacheH;
      const yNew = yCache - newH;
      const yOut = yNew - outH;

      return `<g class="day-bar" data-day-idx="${idx}" style="cursor:pointer">
        <rect x="${x.toFixed(1)}" y="${padY}" width="${barW.toFixed(1)}" height="${h - padY * 2}" fill="transparent"/>
        <rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${cacheH.toFixed(1)}" rx="1.5" fill="var(--c-cache)" opacity="${state.hoveredDayIdx === idx ? '1' : '0.82'}"/>
        <rect x="${x.toFixed(1)}" y="${yNew.toFixed(1)}" width="${barW.toFixed(1)}" height="${newH.toFixed(1)}" fill="var(--c-new)" opacity="${state.hoveredDayIdx === idx ? '1' : '0.9'}"/>
        <rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${outH.toFixed(1)}" rx="1.5" fill="var(--c-out)"/>
      </g>`;
    })
    .join('');

  const hoverDay =
    state.hoveredDayIdx >= 0 && state.hoveredDayIdx < days.length
      ? days[state.hoveredDayIdx]
      : days[days.length - 1];

  const tipHtml = hoverDay
    ? `<span><strong>${esc(hoverDay.date)}</strong></span>
       <span class="num">总计 ${fmtCompact(hoverDay.totalTokens)}</span>
       <span class="num" style="color:var(--c-new)">新输入 ${fmtCompact(hoverDay.uncachedInput)}</span>
       <span class="num" style="color:var(--c-cache)">缓存 ${fmtCompact(hoverDay.cacheRead)}</span>
       <span class="num" style="color:var(--c-out)">输出 ${fmtCompact(hoverDay.output)}</span>
       <span class="num">${hoverDay.conversationsCount} 对话</span>`
    : '';

  return `<div class="panel">
    <div class="panel-header">
      <div class="panel-title">每日 Token 趋势</div>
      <div class="panel-meta num">${days.length} 天 · 峰值 ${fmtCompact(maxVal)}</div>
    </div>
    <div class="trend-wrap">
      <svg class="chart-svg" viewBox="0 0 ${w} ${h}" height="76">${bars}</svg>
    </div>
    <div class="chart-tooltip" id="day-tooltip">${tipHtml}</div>
  </div>`;
}

function renderContextGrowthSvg(steps: StepEntry[]): string {
  const modelSteps = steps.filter((s) => s.type === 'model');
  if (modelSteps.length === 0) return '';

  const w = 520;
  const h = 116;
  const padL = 42;
  const padR = 10;
  const padT = 10;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const maxCtx = Math.max(...modelSteps.map((s) => s.contextTokens || 0), 1);
  const count = modelSteps.length;
  const xAt = (i: number) => (count === 1 ? padL + plotW / 2 : padL + (i / (count - 1)) * plotW);
  const yAt = (v: number) => padT + plotH - (v / maxCtx) * plotH;

  // Context total line & cache area
  const ctxPts = modelSteps.map((s, i) => `${xAt(i).toFixed(1)},${yAt(s.contextTokens || 0).toFixed(1)}`);
  const cachePts = modelSteps.map((s, i) => `${xAt(i).toFixed(1)},${yAt(s.cacheRead || 0).toFixed(1)}`);

  const ctxArea = `M ${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${ctxPts.join(' L ')} L ${xAt(count - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  const cacheArea = `M ${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} L ${cachePts.join(' L ')} L ${xAt(count - 1).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
  const ctxLine = `M ${ctxPts.join(' L ')}`;

  // Compaction markers
  const compactions: string[] = [];
  let modelIdxSeen = 0;
  for (const s of steps) {
    if (s.type === 'model') {
      modelIdxSeen += 1;
    } else if (s.type === 'compaction' && modelIdxSeen > 0 && modelIdxSeen < count) {
      const cx = (xAt(modelIdxSeen - 1) + xAt(modelIdxSeen)) / 2;
      compactions.push(
        `<line x1="${cx.toFixed(1)}" y1="${padT}" x2="${cx.toFixed(1)}" y2="${padT + plotH}" stroke="var(--c-compact)" stroke-width="1.2" stroke-dasharray="3,2"/>`,
      );
    }
  }

  // Interactive hover strips
  const hitW = count > 1 ? plotW / (count - 1) : plotW;
  const hitRects = modelSteps
    .map((_, i) => {
      const cx = xAt(i);
      const rx = Math.max(padL, cx - hitW / 2);
      return `<rect class="step-hit" data-step-idx="${i}" x="${rx.toFixed(1)}" y="${padT}" width="${Math.max(4, hitW).toFixed(1)}" height="${plotH}" fill="transparent" style="cursor:crosshair"/>`;
    })
    .join('');

  const activeIdx =
    state.hoveredStepIdx >= 0 && state.hoveredStepIdx < count ? state.hoveredStepIdx : count - 1;
  const activeStep = modelSteps[activeIdx];
  const ax = xAt(activeIdx);
  const ay = yAt(activeStep.contextTokens || 0);

  const gridLines = [0, 0.5, 1]
    .map((frac) => {
      const y = padT + plotH * (1 - frac);
      const val = Math.round(maxCtx * frac);
      return `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${w - padR}" y2="${y.toFixed(1)}" stroke="var(--border-2)" stroke-width="1"/>
        <text x="${padL - 5}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="var(--fg-3)">${fmtCompact(val)}</text>`;
    })
    .join('');

  return `<div class="panel">
    <div class="panel-header">
      <div class="panel-title">上下文窗口增长曲线（每步调用）</div>
      <div class="panel-meta num">${count} 步 · 峰值 ${fmtCompact(maxCtx)}</div>
    </div>
    <svg class="chart-svg" viewBox="0 0 ${w} ${h}" height="116">
      ${gridLines}
      <path d="${ctxArea}" fill="var(--c-new)" opacity="0.22"/>
      <path d="${cacheArea}" fill="var(--c-cache)" opacity="0.28"/>
      <path d="${ctxLine}" fill="none" stroke="var(--c-new)" stroke-width="1.8" stroke-linejoin="round"/>
      ${compactions.join('')}
      <line x1="${ax.toFixed(1)}" y1="${padT}" x2="${ax.toFixed(1)}" y2="${padT + plotH}" stroke="var(--fg-3)" stroke-width="1" stroke-dasharray="2,2"/>
      <circle cx="${ax.toFixed(1)}" cy="${ay.toFixed(1)}" r="3.5" fill="var(--c-new)" stroke="var(--bg-1)" stroke-width="1.5"/>
      <text x="${padL}" y="${h - 3}" font-size="9.5" fill="var(--fg-3)">Step 1</text>
      <text x="${w - padR}" y="${h - 3}" text-anchor="end" font-size="9.5" fill="var(--fg-3)">Step ${count}</text>
      ${hitRects}
    </svg>
    <div class="chart-tooltip" id="step-tooltip">
      <span><strong>#${activeIdx + 1} (Turn ${activeStep.turnIndex ?? 1})</strong></span>
      <span class="num">上下文 ${fmtCompact(activeStep.contextTokens)}</span>
      <span class="num" style="color:var(--c-new)">新输入 ${fmtCompact(activeStep.uncachedInput)}</span>
      <span class="num" style="color:var(--c-cache)">缓存 ${fmtCompact(activeStep.cacheRead)} (${fmtPct(activeStep.cacheHitRate)})</span>
      <span class="num" style="color:var(--c-out)">输出 ${fmtCompact(activeStep.output)}</span>
      ${activeStep.toolCallsCount ? `<span class="num">工具 ×${activeStep.toolCallsCount}</span>` : ''}
    </div>
  </div>`;
}

function renderDetailSection(): string {
  if (state.loadingDetail && !state.detail) {
    return `<div class="panel"><div class="loading-screen"><div class="spinner"></div><div class="loading-text">正在读取对话明细…</div></div></div>`;
  }
  if (!state.detail) {
    return `<div class="panel"><div class="empty-state">点击左侧任意对话，查看每轮与每步的 Token 消耗明细。</div></div>`;
  }

  const { conversation: c, turns, steps, stepsTruncated, totalStepsAvailable } = state.detail;
  const showBack = state.mode === 'dashboard' && !isWideViewport();

  const turnsRows = turns
    .map(
      (t) => `<tr>
      <td class="num">T${t.turnIndex}</td>
      <td class="prompt-cell">
        <div>${esc(t.prompt)}</div>
        <div class="tools-tag">${t.stepsCount} 步${t.toolCallsCount ? ` · 工具 ×${t.toolCallsCount}` : ''}</div>
      </td>
      <td class="r num" style="color:var(--c-new)">${fmtCompact(t.uncachedInput)}</td>
      <td class="r num" style="color:var(--c-cache)">${fmtCompact(t.cacheRead)}</td>
      <td class="r num" style="color:var(--c-out)">${fmtCompact(t.output)}</td>
      <td class="r num">${fmtCompact(t.endContext)}</td>
    </tr>`,
    )
    .join('');

  const stepRows = steps
    .map((s) => {
      if (s.type === 'compaction') {
        return `<tr class="compaction-row">
          <td colspan="7">⚡ 上下文压缩 Checkpoint (step ${s.stepIndex}) · ${fmtClock(s.createdAt)}</td>
        </tr>`;
      }
      const toolsStr = s.toolNames && s.toolNames.length > 0 ? s.toolNames.join(', ') : '';
      return `<tr>
        <td class="num">T${s.turnIndex ?? 1}·#${s.stepIndex}</td>
        <td class="mono">${fmtClock(s.createdAt)}</td>
        <td class="r num" style="color:var(--c-new)">${fmtCompact(s.uncachedInput)}</td>
        <td class="r num" style="color:var(--c-cache)">${fmtCompact(s.cacheRead)}</td>
        <td class="r num" style="color:var(--c-out)">${fmtCompact(s.output)}</td>
        <td class="r num">${fmtCompact(s.contextTokens)}</td>
        <td class="prompt-cell">
          <div class="mono" style="font-size:10.5px">${esc(s.model)}</div>
          ${toolsStr ? `<div class="tools-tag">${esc(toolsStr)}</div>` : ''}
        </td>
      </tr>`;
    })
    .join('');

  return `<div class="panel" style="gap:10px">
    <div class="detail-head">
      <div class="detail-actions">
        <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
          ${showBack ? `<button class="btn" id="btn-back">← 返回列表</button>` : ''}
          ${state.mode === 'detail' ? `<button class="btn" id="btn-open-all">查看全部对话</button>` : ''}
          <span class="badge badge-${esc(c.client)}">${esc(c.client)}</span>
          ${c.isSubagent ? `<span class="badge badge-sub">子代理</span>` : ''}
          <span class="mono" style="font-size:11px;color:var(--fg-3)">${esc(c.shortId)}</span>
        </div>
        <div style="display:flex;gap:6px;align-items:center">
          ${state.toast ? `<span class="toast">${esc(state.toast)}</span>` : ''}
          ${state.canUpdateContext ? `<button class="btn" id="btn-attach-ctx" title="将此对话的 Token 统计附加到下一条消息上下文">附加摘要</button>` : ''}
          <button class="btn" id="btn-refresh-detail" ${state.loadingDetail ? 'disabled' : ''}>${state.loadingDetail ? '刷新中…' : '刷新'}</button>
        </div>
      </div>
      <div class="detail-title">${esc(c.title)}</div>
      <div class="conv-meta">
        <span>主模型: <strong>${esc(c.primaryModel)}</strong></span>
        <span>·</span>
        <span class="num">${c.turnsCount} 轮 / ${c.stepsCount} 步</span>
        <span>·</span>
        <span class="num">工具调用 ${c.toolCallsCount}</span>
        ${c.compactionsCount ? `<span>·</span><span class="num" style="color:var(--c-compact)">压缩 ${c.compactionsCount} 次</span>` : ''}
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card" title="精确值: ${fmtExact(c.totalTokens)}">
        <div class="kpi-label">总处理 Token</div>
        <div class="kpi-val num">${fmtCompact(c.totalTokens)}</div>
        <div class="kpi-sub num">非缓存 ${fmtCompact(c.nonCacheTokens)}</div>
      </div>
      <div class="kpi-card" title="精确值: ${fmtExact(c.uncachedInput)}">
        <div class="kpi-label"><span class="dot dot-new"></span>新增输入</div>
        <div class="kpi-val num">${fmtCompact(c.uncachedInput)}</div>
        <div class="kpi-sub num">占总输入 ${fmtPct(c.totalInput > 0 ? c.uncachedInput / c.totalInput : 0)}</div>
      </div>
      <div class="kpi-card" title="精确值: ${fmtExact(c.cacheRead)}">
        <div class="kpi-label"><span class="dot dot-cache"></span>缓存读取</div>
        <div class="kpi-val num">${fmtCompact(c.cacheRead)}</div>
        <div class="kpi-sub num">命中率 ${fmtPct(c.cacheHitRate)}</div>
      </div>
      <div class="kpi-card" title="精确输出: ${fmtExact(c.output)} / 峰值上下文: ${fmtExact(c.peakContext)}">
        <div class="kpi-label"><span class="dot dot-out"></span>输出 / 上下文峰值</div>
        <div class="kpi-val num">${fmtCompact(c.output)}</div>
        <div class="kpi-sub num">当前 ${fmtCompact(c.latestContext)} · 峰值 ${fmtCompact(c.peakContext)}</div>
      </div>
    </div>

    ${stackBarHtml(c.uncachedInput, c.cacheRead, c.output)}
    ${renderContextGrowthSvg(steps)}

    <div class="tabs">
      <button class="tab-btn ${state.detailTab === 'turns' ? 'active' : ''}" data-detail-tab="turns">按轮次汇总 (${turns.length})</button>
      <button class="tab-btn ${state.detailTab === 'steps' ? 'active' : ''}" data-detail-tab="steps">按步骤明细 (${steps.filter((s) => s.type === 'model').length}${stepsTruncated ? `/${totalStepsAvailable}` : ''})</button>
    </div>

    <div class="table-wrap">
      ${
        state.detailTab === 'turns'
          ? `<table class="data-table">
              <thead>
                <tr>
                  <th>轮次</th>
                  <th>用户输入</th>
                  <th class="r">新增输入</th>
                  <th class="r">缓存读取</th>
                  <th class="r">输出</th>
                  <th class="r">结束上下文</th>
                </tr>
              </thead>
              <tbody>${turnsRows || '<tr><td colspan="6" class="empty-state">无轮次记录</td></tr>'}</tbody>
            </table>`
          : `<table class="data-table">
              <thead>
                <tr>
                  <th>步骤</th>
                  <th>时间</th>
                  <th class="r">新增输入</th>
                  <th class="r">缓存读取</th>
                  <th class="r">输出</th>
                  <th class="r">上下文</th>
                  <th>模型 / 工具</th>
                </tr>
              </thead>
              <tbody>${stepRows || '<tr><td colspan="7" class="empty-state">无步骤记录</td></tr>'}</tbody>
            </table>`
      }
    </div>
  </div>`;
}

function renderDashboard(): string {
  const ov = state.overview;
  if (!ov) {
    return `<div class="loading-screen"><div class="spinner"></div><div class="loading-text">正在扫描本地对话日志…</div></div>`;
  }

  const s = ov.summary;
  const wide = isWideViewport();
  const showDetailOnly = !wide && state.narrowDetailOpen && Boolean(state.selectedId);

  const rangeBtns: Array<[RangeKey, string]> = [
    ['today', '今天'],
    ['7d', '7 天'],
    ['30d', '30 天'],
    ['all', '全部'],
  ];

  const headerHtml = `<div class="topbar">
    <div class="brand">
      <div class="brand-title">Token Usage</div>
      <div class="brand-sub">本地 transcript.jsonl 精确统计</div>
    </div>
    <div class="controls-row">
      <div class="seg">
        ${rangeBtns
          .map(
            ([k, label]) =>
              `<button class="${state.range === k ? 'active' : ''}" data-range="${k}">${label}</button>`,
          )
          .join('')}
      </div>
      <button class="btn" id="btn-refresh" ${state.loadingOverview ? 'disabled' : ''}>${state.loadingOverview ? '刷新中…' : '刷新'}</button>
    </div>
  </div>`;

  if (showDetailOnly) {
    return `${headerHtml}
      ${state.error ? `<div class="error-banner">${esc(state.error)}</div>` : ''}
      ${renderDetailSection()}`;
  }

  const kpiHtml = `<div class="kpi-grid">
    <div class="kpi-card" title="精确总计: ${fmtExact(s.totalTokens)}">
      <div class="kpi-label">总处理 Token</div>
      <div class="kpi-val num">${fmtCompact(s.totalTokens)}</div>
      <div class="kpi-sub num">${s.conversationsCount} 个对话 · ${s.stepsCount} 次调用</div>
    </div>
    <div class="kpi-card" title="新增输入 ${fmtExact(s.uncachedInput)} + 输出 ${fmtExact(s.output)}">
      <div class="kpi-label"><span class="dot dot-new"></span>非缓存消耗</div>
      <div class="kpi-val num">${fmtCompact(s.nonCacheTokens)}</div>
      <div class="kpi-sub num">新输入 ${fmtCompact(s.uncachedInput)} · 输出 ${fmtCompact(s.output)}</div>
    </div>
    <div class="kpi-card" title="缓存读取: ${fmtExact(s.cacheRead)}">
      <div class="kpi-label"><span class="dot dot-cache"></span>缓存命中率</div>
      <div class="kpi-val num">${fmtPct(s.cacheHitRate)}</div>
      <div class="kpi-sub num">复用 ${fmtCompact(s.cacheRead)} tokens</div>
    </div>
    <div class="kpi-card" title="最大上下文: ${fmtExact(s.maxPeakContext)}">
      <div class="kpi-label"><span class="dot dot-out"></span>峰值上下文</div>
      <div class="kpi-val num">${fmtCompact(s.maxPeakContext)}</div>
      <div class="kpi-sub num">工具调用 ${fmtExact(s.toolCallsCount)} 次</div>
    </div>
  </div>`;

  const legendHtml = `<div class="legend-row">
    <span><span class="dot dot-new"></span>新增输入 (input_tokens)</span>
    <span><span class="dot dot-cache"></span>缓存读取 (cache_read)</span>
    <span><span class="dot dot-out"></span>输出与思考 (output_tokens)</span>
  </div>`;

  const modelsHtml =
    ov.byModel.length > 0
      ? `<div class="panel">
          <div class="panel-header">
            <div class="panel-title">按模型统计</div>
            <div class="panel-meta num">${ov.byModel.length} 个模型</div>
          </div>
          <div class="model-list">
            ${ov.byModel
              .slice(0, 6)
              .map(
                (m) => `<div class="model-row">
                  <div class="model-row-top">
                    <span class="model-name mono">${esc(m.model)}</span>
                    <span class="num" style="color:var(--fg-2)">${fmtCompact(m.totalTokens)} <span style="color:var(--fg-3)">(命中 ${fmtPct(m.cacheHitRate)})</span></span>
                  </div>
                  ${stackBarHtml(m.uncachedInput, m.cacheRead, m.output)}
                </div>`,
              )
              .join('')}
          </div>
        </div>`
      : '';

  const filterBarHtml = `<div class="filter-bar">
    <input id="search-input" class="search-input" type="search" placeholder="搜索对话标题 / ID / 模型…" value="${esc(state.search)}"/>
    <select id="client-select" class="select-input">
      <option value="all" ${state.client === 'all' ? 'selected' : ''}>全部端</option>
      <option value="app" ${state.client === 'app' ? 'selected' : ''}>App</option>
      <option value="cli" ${state.client === 'cli' ? 'selected' : ''}>CLI</option>
      <option value="ide" ${state.client === 'ide' ? 'selected' : ''}>IDE</option>
    </select>
    <select id="sort-select" class="select-input">
      <option value="recent" ${state.sortBy === 'recent' ? 'selected' : ''}>最近活跃</option>
      <option value="total" ${state.sortBy === 'total' ? 'selected' : ''}>总 Token</option>
      <option value="nonCache" ${state.sortBy === 'nonCache' ? 'selected' : ''}>非缓存消耗</option>
      <option value="output" ${state.sortBy === 'output' ? 'selected' : ''}>输出最多</option>
      <option value="peakContext" ${state.sortBy === 'peakContext' ? 'selected' : ''}>上下文峰值</option>
    </select>
    <label class="checkbox-pill">
      <input id="subagent-toggle" type="checkbox" ${state.includeSubagents ? 'checked' : ''}/>
      含子代理
    </label>
  </div>`;

  const convItems = ov.conversations
    .map((c) => {
      const tTotal = c.rangeTotalTokens ?? c.totalTokens;
      const tIn = c.rangeUncachedInput ?? c.uncachedInput;
      const tCr = c.rangeCacheRead ?? c.cacheRead;
      const tOut = c.rangeOutput ?? c.output;
      const tSteps = c.rangeStepsCount ?? c.stepsCount;
      const tPeak = c.rangePeakContext ?? c.peakContext;
      const tHit = c.rangeCacheHitRate ?? c.cacheHitRate;
      const isSelected = state.selectedId === c.id;
      const isCurrent = ov.activeConversationId && ov.activeConversationId === c.id;
      return `<button class="conv-item ${isSelected ? 'selected' : ''}" data-conv-id="${esc(c.id)}">
        <div class="conv-row-top">
          <div class="conv-title">${esc(c.title)}</div>
          <div class="conv-total num">${fmtCompact(tTotal)}</div>
        </div>
        <div class="conv-meta">
          <span class="badge badge-${esc(c.client)}">${esc(c.client)}</span>
          ${isCurrent ? `<span class="badge badge-active">当前</span>` : ''}
          ${c.isSubagent ? `<span class="badge badge-sub">子代理</span>` : ''}
          <span class="mono">${esc(c.shortId)}</span>
          <span>·</span>
          <span>${fmtRelativeTime(c.rangeUpdatedAtMs ?? c.updatedAtMs)}</span>
          <span>·</span>
          <span class="num">${tSteps} 步</span>
        </div>
        <div class="conv-nums num">
          <span style="color:var(--c-new)">新 ${fmtCompact(tIn)}</span>
          <span style="color:var(--c-cache)">缓 ${fmtCompact(tCr)} (${fmtPct(tHit)})</span>
          <span style="color:var(--c-out)">出 ${fmtCompact(tOut)}</span>
          <span>峰 ${fmtCompact(tPeak)}</span>
        </div>
        ${stackBarHtml(tIn, tCr, tOut)}
      </button>`;
    })
    .join('');

  const listPanelHtml = `<div class="panel">
    <div class="panel-header">
      <div class="panel-title">对话列表</div>
      <div class="panel-meta num">显示 ${ov.conversations.length} / 总存储 ${s.totalStoredConversations}</div>
    </div>
    ${filterBarHtml}
    <div class="conv-list">
      ${convItems || '<div class="empty-state">当前筛选条件下没有找到对话记录。</div>'}
    </div>
  </div>`;

  const leftCol = `<div style="display:flex;flex-direction:column;gap:10px;min-width:0">
    ${listPanelHtml}
    ${ov.dailyTrend.length > 1 ? renderDailyTrendSvg(ov.dailyTrend) : ''}
    ${modelsHtml}
  </div>`;

  return `${headerHtml}
    ${state.error ? `<div class="error-banner">${esc(state.error)}</div>` : ''}
    ${kpiHtml}
    ${legendHtml}
    <div class="workspace-split ${wide ? 'has-master-detail' : ''}">
      ${leftCol}
      ${wide ? renderDetailSection() : ''}
    </div>`;
}

function render(): void {
  const root = document.getElementById('root');
  if (!root) return;

  // Preserve search focus, selection, and scroll positions across re-renders
  const activeEl = document.activeElement as HTMLInputElement | null;
  const wasSearchFocused = activeEl?.id === 'search-input';
  const selStart = wasSearchFocused ? activeEl.selectionStart : null;
  const selEnd = wasSearchFocused ? activeEl.selectionEnd : null;
  const prevConvScroll = document.querySelector<HTMLElement>('.conv-list')?.scrollTop ?? 0;

  root.innerHTML = state.mode === 'detail' ? renderDetailSection() : renderDashboard();

  bindEvents();

  const nextConvList = document.querySelector<HTMLElement>('.conv-list');
  if (nextConvList && prevConvScroll > 0) {
    nextConvList.scrollTop = prevConvScroll;
  }

  if (wasSearchFocused) {
    const nextSearch = document.getElementById('search-input') as HTMLInputElement | null;
    if (nextSearch) {
      nextSearch.focus();
      if (selStart !== null && selEnd !== null) {
        nextSearch.setSelectionRange(selStart, selEnd);
      }
    }
  }
}

async function fetchOverview(): Promise<void> {
  const seq = ++state.reqSeq;
  state.loadingOverview = true;
  state.error = '';
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_overview',
      arguments: {
        range: state.range,
        client: state.client,
        sortBy: state.sortBy,
        search: state.search,
        includeSubagents: state.includeSubagents,
        limit: 120,
      },
    });
    if (seq !== state.reqSeq) return;
    const sc = (res as { structuredContent?: OverviewPayload }).structuredContent;
    if (sc) {
      state.overview = sc;
      if (!state.selectedId && sc.conversations.length > 0 && isWideViewport()) {
        state.selectedId = sc.conversations[0].id;
        void fetchDetail(state.selectedId);
      }
    }
  } catch (err) {
    if (seq !== state.reqSeq) return;
    state.error = `刷新失败: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    if (seq === state.reqSeq) {
      state.loadingOverview = false;
      render();
    }
  }
}

async function fetchDetail(conversationId: string): Promise<void> {
  const seq = ++state.detailReqSeq;
  state.loadingDetail = true;
  state.hoveredStepIdx = -1;
  render();
  try {
    const res = await app.callServerTool({
      name: 'app_get_conversation_detail',
      arguments: {
        conversationId,
        client: state.client,
      },
    });
    if (seq !== state.detailReqSeq) return;
    const sc = (res as { structuredContent?: DetailPayload }).structuredContent;
    if (sc) {
      state.detail = sc;
    }
  } catch (err) {
    if (seq !== state.detailReqSeq) return;
    state.error = `读取明细失败: ${err instanceof Error ? err.message : String(err)}`;
  } finally {
    if (seq === state.detailReqSeq) {
      state.loadingDetail = false;
      render();
    }
  }
}

function bindEvents(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.range as RangeKey;
      if (next && next !== state.range) {
        state.range = next;
        state.hoveredDayIdx = -1;
        void fetchOverview();
      }
    });
  });

  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    void fetchOverview();
    if (state.selectedId) void fetchDetail(state.selectedId);
  });

  document.getElementById('btn-refresh-detail')?.addEventListener('click', () => {
    const id = state.selectedId || state.detail?.conversation?.id;
    if (id) void fetchDetail(id);
  });

  document.getElementById('btn-back')?.addEventListener('click', () => {
    state.narrowDetailOpen = false;
    render();
  });

  document.getElementById('btn-open-all')?.addEventListener('click', () => {
    state.mode = 'dashboard';
    state.narrowDetailOpen = false;
    void fetchOverview();
  });

  document.getElementById('btn-attach-ctx')?.addEventListener('click', async () => {
    if (!state.detail || !state.canUpdateContext) return;
    const c = state.detail.conversation;
    const summary = [
      `Token Usage Summary for "${c.title}" (${c.id}, ${c.client}):`,
      `- Model: ${c.primaryModel} | Turns: ${c.turnsCount} | Steps: ${c.stepsCount}`,
      `- Total Processed: ${fmtExact(c.totalTokens)} (${fmtCompact(c.totalTokens)})`,
      `- Uncached Input: ${fmtExact(c.uncachedInput)} | Cache Read: ${fmtExact(c.cacheRead)} (${fmtPct(c.cacheHitRate)}) | Output: ${fmtExact(c.output)}`,
      `- Context Window: Latest ${fmtExact(c.latestContext)} / Peak ${fmtExact(c.peakContext)}`,
    ].join('\n');
    try {
      await app.updateModelContext({
        content: [{ type: 'text', text: summary }],
      });
      showToast('已附加到下条消息');
    } catch (err) {
      state.error = `附加失败: ${err instanceof Error ? err.message : String(err)}`;
      render();
    }
  });

  const searchInput = document.getElementById('search-input') as HTMLInputElement | null;
  searchInput?.addEventListener('input', () => {
    state.search = searchInput.value;
    window.clearTimeout(state.searchTimer);
    state.searchTimer = window.setTimeout(() => {
      void fetchOverview();
    }, 200);
  });

  const clientSelect = document.getElementById('client-select') as HTMLSelectElement | null;
  clientSelect?.addEventListener('change', () => {
    state.client = clientSelect.value as ClientKey;
    void fetchOverview();
  });

  const sortSelect = document.getElementById('sort-select') as HTMLSelectElement | null;
  sortSelect?.addEventListener('change', () => {
    state.sortBy = sortSelect.value as SortKey;
    void fetchOverview();
  });

  const subToggle = document.getElementById('subagent-toggle') as HTMLInputElement | null;
  subToggle?.addEventListener('change', () => {
    state.includeSubagents = subToggle.checked;
    void fetchOverview();
  });

  document.querySelectorAll<HTMLButtonElement>('[data-conv-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.convId;
      if (!id) return;
      state.selectedId = id;
      state.narrowDetailOpen = true;
      void fetchDetail(id);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-detail-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.detailTab as 'turns' | 'steps';
      if (tab && tab !== state.detailTab) {
        state.detailTab = tab;
        render();
      }
    });
  });

  document.querySelectorAll<SVGGElement>('[data-day-idx]').forEach((el) => {
    el.addEventListener('mouseenter', () => {
      const idx = Number(el.dataset.dayIdx);
      if (!Number.isNaN(idx) && idx !== state.hoveredDayIdx) {
        state.hoveredDayIdx = idx;
        render();
      }
    });
  });

  document.querySelectorAll<SVGRectElement>('[data-step-idx]').forEach((el) => {
    el.addEventListener('mouseenter', () => {
      const idx = Number(el.dataset.stepIdx);
      if (!Number.isNaN(idx) && idx !== state.hoveredStepIdx) {
        state.hoveredStepIdx = idx;
        render();
      }
    });
  });
}

function applyHostContext(ctx: ReturnType<App['getHostContext']>): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

// Register handlers BEFORE connecting so no notification is missed
app.ontoolinput = () => {
  // Keep loading indicator visible while tool executes
};

app.ontoolresult = (result) => {
  const sc = (result as { structuredContent?: Record<string, unknown> })?.structuredContent;
  if (!sc) return;

  if (sc.view === 'detail') {
    state.mode = 'detail';
    state.detail = (sc.detail as DetailPayload) || null;
    state.selectedId = state.detail?.conversation?.id || null;
    render();
    return;
  }

  if (sc.view === 'dashboard') {
    state.mode = 'dashboard';
    const ov = sc.overview as OverviewPayload | undefined;
    if (ov) {
      state.overview = ov;
      state.range = ov.filters.range;
      state.client = ov.filters.client;
      state.sortBy = ov.filters.sortBy;
      state.includeSubagents = ov.filters.includeSubagents;
      state.search = ov.filters.search;
    }
    const initDetail = sc.initialDetail as DetailPayload | null | undefined;
    if (initDetail) {
      state.detail = initDetail;
      state.selectedId = initDetail.conversation.id;
    }
    if (sc.selectedId) {
      state.narrowDetailOpen = true;
    }
    render();
  }
};

app.ontoolcancelled = () => {
  state.loadingOverview = false;
  state.loadingDetail = false;
  render();
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};

window.addEventListener('resize', () => {
  render();
});

async function bootstrap(): Promise<void> {
  try {
    await app.connect();
    applyHostContext(app.getHostContext());
    const caps = app.getHostCapabilities();
    state.canUpdateContext = Boolean(caps?.updateModelContext);
    if (state.overview || state.detail) {
      render();
    } else {
      // Fallback if opened before an initial tool result arrives
      window.setTimeout(() => {
        if (!state.overview && !state.detail && !state.loadingOverview) {
          void fetchOverview();
        }
      }, 800);
    }
  } catch (err) {
    state.error = `初始化 MCP App 失败: ${err instanceof Error ? err.message : String(err)}`;
    render();
  }
}

void bootstrap();
