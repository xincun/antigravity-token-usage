import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const CLIENT_ROOTS = [
  { client: 'app', dir: path.join(os.homedir(), '.gemini', 'antigravity', 'brain') },
  { client: 'cli', dir: path.join(os.homedir(), '.gemini', 'antigravity-cli', 'brain') },
  { client: 'ide', dir: path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain') },
];

// Cache parsed transcript summaries + details by file path + mtimeMs + size
const fileCache = new Map();
let lsMetaCache = { fetchedAt: 0, map: new Map() };

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toLocalDateKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function getRangeStartMs(range) {
  const now = new Date();
  if (range === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return start.getTime();
  }
  if (range === '7d') {
    return now.getTime() - 7 * 24 * 60 * 60 * 1000;
  }
  if (range === '30d') {
    return now.getTime() - 30 * 24 * 60 * 60 * 1000;
  }
  return 0;
}

function extractPromptPreview(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const m = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  let text = m ? m[1] : raw;
  // Strip remaining metadata/system XML blocks if USER_REQUEST wasn't present
  text = text
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > 100) {
    text = `${text.slice(0, 99)}…`;
  }
  return text;
}

async function fetchConversationMetaFromLS() {
  const now = Date.now();
  if (now - lsMetaCache.fetchedAt < 10_000) {
    return lsMetaCache.map;
  }
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) {
    lsMetaCache = { fetchedAt: now, map: new Map() };
    return lsMetaCache.map;
  }

  const [hostRaw, portRaw] = addr.split(':');
  const host = hostRaw === 'localhost' ? '127.0.0.1' : hostRaw;
  const port = Number(portRaw);
  if (!host || !port) {
    return lsMetaCache.map;
  }

  const map = new Map();
  let pageToken = '';
  try {
    for (let page = 0; page < 5; page += 1) {
      const payload = JSON.stringify({
        pageSize: 100,
        includeArchived: true,
        ...(pageToken ? { pageToken } : {}),
      });
      const data = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host,
            port,
            path: '/product.v1.ConversationService/ListConversations',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Connect-Protocol-Version': '1',
              'x-antigravity-csrf-token': csrf,
              'Content-Length': Buffer.byteLength(payload),
            },
            timeout: 450,
          },
          (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => {
              if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
                try {
                  resolve(JSON.parse(body));
                } catch {
                  resolve(null);
                }
              } else {
                resolve(null);
              }
            });
          },
        );
        req.on('error', reject);
        req.on('timeout', () => {
          req.destroy();
          resolve(null);
        });
        req.write(payload);
        req.end();
      });

      if (!data || !Array.isArray(data.conversations)) break;
      for (const c of data.conversations) {
        if (!c?.id) continue;
        map.set(c.id, {
          title: c.annotations?.title || c.state?.summary || '',
          runState: c.state?.runState || '',
          parentConversationId: c.metadata?.parentConversationId || '',
          projectId: c.metadata?.projectId || '',
          archived: Boolean(c.annotations?.archived),
        });
      }
      if (!data.nextPageToken) break;
      pageToken = data.nextPageToken;
    }
  } catch {
    // Graceful offline fallback
  }

  lsMetaCache = { fetchedAt: now, map };
  return map;
}

async function parseTranscriptFile(filePath, client, conversationId) {
  let stat;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return null;
  }

  const cacheKey = `${stat.mtimeMs}:${stat.size}`;
  const cached = fileCache.get(filePath);
  if (cached && cached.cacheKey === cacheKey) {
    return cached.parsed;
  }

  let rawText;
  try {
    rawText = await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = rawText.split('\n');
  let firstPrompt = '';
  let isSubagent = false;
  let sawUserInput = false;
  let startedAtMs = 0;
  let updatedAtMs = stat.mtimeMs;
  let uncachedInput = 0;
  let cacheRead = 0;
  let output = 0;
  let peakContext = 0;
  let latestContext = 0;
  let toolCallsCount = 0;
  let compactionsCount = 0;

  const byModel = new Map();
  const steps = [];
  const turns = [];
  let currentTurn = null;

  for (const line of lines) {
    if (!line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    const ts = obj.created_at ? Date.parse(obj.created_at) : NaN;
    if (!Number.isNaN(ts)) {
      if (!startedAtMs || ts < startedAtMs) startedAtMs = ts;
      if (ts > updatedAtMs) updatedAtMs = ts;
    }

    if (obj.type === 'CHECKPOINT') {
      compactionsCount += 1;
      steps.push({
        stepIndex: obj.step_index ?? steps.length,
        type: 'compaction',
        createdAt: obj.created_at || null,
        createdAtMs: Number.isNaN(ts) ? updatedAtMs : ts,
      });
      continue;
    }

    if (obj.type === 'USER_INPUT') {
      const preview = extractPromptPreview(obj.content);
      if (!sawUserInput) {
        sawUserInput = true;
        firstPrompt = preview;
        if (obj.source && obj.source !== 'USER_EXPLICIT') {
          isSubagent = true;
        }
      }
      currentTurn = {
        turnIndex: turns.length + 1,
        prompt: preview || '(无文本输入)',
        createdAt: obj.created_at || null,
        createdAtMs: Number.isNaN(ts) ? updatedAtMs : ts,
        stepsCount: 0,
        uncachedInput: 0,
        cacheRead: 0,
        output: 0,
        totalTokens: 0,
        peakContext: 0,
        endContext: 0,
        toolCallsCount: 0,
        models: [],
      };
      turns.push(currentTurn);
      continue;
    }

    const hasTokenFields =
      obj.input_tokens !== undefined ||
      obj.cache_read_tokens !== undefined ||
      obj.output_tokens !== undefined;

    if (hasTokenFields) {
      const inp = Number(obj.input_tokens) || 0;
      const cr = Number(obj.cache_read_tokens) || 0;
      const out = Number(obj.output_tokens) || 0;
      const ctx = inp + cr;
      const stepTotal = ctx + out;
      const model = obj.model || 'unknown';
      const toolCalls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];
      const tcCount = toolCalls.length;
      const toolNames = toolCalls
        .map((tc) => tc?.name || tc?.tool_name || tc?.function?.name || '')
        .filter(Boolean)
        .slice(0, 6);

      uncachedInput += inp;
      cacheRead += cr;
      output += out;
      if (ctx > peakContext) peakContext = ctx;
      latestContext = ctx;
      toolCallsCount += tcCount;

      let mStats = byModel.get(model);
      if (!mStats) {
        mStats = {
          model,
          stepsCount: 0,
          uncachedInput: 0,
          cacheRead: 0,
          output: 0,
          totalTokens: 0,
          peakContext: 0,
        };
        byModel.set(model, mStats);
      }
      mStats.stepsCount += 1;
      mStats.uncachedInput += inp;
      mStats.cacheRead += cr;
      mStats.output += out;
      mStats.totalTokens += stepTotal;
      if (ctx > mStats.peakContext) mStats.peakContext = ctx;

      if (!currentTurn) {
        currentTurn = {
          turnIndex: 1,
          prompt: '(系统初始化 / 子代理任务)',
          createdAt: obj.created_at || null,
          createdAtMs: Number.isNaN(ts) ? updatedAtMs : ts,
          stepsCount: 0,
          uncachedInput: 0,
          cacheRead: 0,
          output: 0,
          totalTokens: 0,
          peakContext: 0,
          endContext: 0,
          toolCallsCount: 0,
          models: [],
        };
        turns.push(currentTurn);
      }

      currentTurn.stepsCount += 1;
      currentTurn.uncachedInput += inp;
      currentTurn.cacheRead += cr;
      currentTurn.output += out;
      currentTurn.totalTokens += stepTotal;
      if (ctx > currentTurn.peakContext) currentTurn.peakContext = ctx;
      currentTurn.endContext = ctx;
      currentTurn.toolCallsCount += tcCount;
      if (!currentTurn.models.includes(model)) currentTurn.models.push(model);

      steps.push({
        stepIndex: obj.step_index ?? steps.length,
        type: 'model',
        turnIndex: currentTurn.turnIndex,
        createdAt: obj.created_at || null,
        createdAtMs: Number.isNaN(ts) ? updatedAtMs : ts,
        model,
        uncachedInput: inp,
        cacheRead: cr,
        output: out,
        contextTokens: ctx,
        totalTokens: stepTotal,
        cacheHitRate: ctx > 0 ? cr / ctx : 0,
        toolCallsCount: tcCount,
        toolNames,
      });
    }
  }

  const modelStepsCount = steps.filter((s) => s.type === 'model').length;
  if (modelStepsCount === 0) {
    fileCache.set(filePath, { cacheKey, parsed: null });
    return null;
  }

  const totalInput = uncachedInput + cacheRead;
  const totalTokens = totalInput + output;
  const cacheHitRate = totalInput > 0 ? cacheRead / totalInput : 0;

  const modelList = Array.from(byModel.values()).sort((a, b) => b.totalTokens - a.totalTokens);

  const parsed = {
    id: conversationId,
    client,
    filePath,
    defaultTitle: firstPrompt || `对话 ${conversationId.slice(0, 8)}`,
    isSubagent,
    startedAtMs: startedAtMs || stat.birthtimeMs || stat.mtimeMs,
    updatedAtMs,
    startedAt: new Date(startedAtMs || stat.birthtimeMs || stat.mtimeMs).toISOString(),
    updatedAt: new Date(updatedAtMs).toISOString(),
    uncachedInput,
    cacheRead,
    output,
    totalInput,
    totalTokens,
    nonCacheTokens: uncachedInput + output,
    cacheHitRate,
    peakContext,
    latestContext,
    stepsCount: modelStepsCount,
    turnsCount: turns.length,
    toolCallsCount,
    compactionsCount,
    primaryModel: modelList[0]?.model || 'unknown',
    models: modelList,
    turns,
    steps,
  };

  fileCache.set(filePath, { cacheKey, parsed });
  return parsed;
}

async function scanAllTranscripts(clientFilter = 'all') {
  const roots =
    clientFilter && clientFilter !== 'all'
      ? CLIENT_ROOTS.filter((r) => r.client === clientFilter)
      : CLIENT_ROOTS;

  const jobs = [];
  for (const root of roots) {
    let entries;
    try {
      entries = await fs.readdir(root.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const convId = ent.name;
      const transcriptPath = path.join(root.dir, convId, '.system_generated', 'logs', 'transcript.jsonl');
      jobs.push(parseTranscriptFile(transcriptPath, root.client, convId));
    }
  }

  const [parsedList, lsMeta] = await Promise.all([
    Promise.all(jobs),
    fetchConversationMetaFromLS(),
  ]);

  const results = [];
  for (const item of parsedList) {
    if (!item) continue;
    const meta = lsMeta.get(item.id);
    const title = meta?.title || item.defaultTitle;
    const isSubagent = Boolean(meta?.parentConversationId) || item.isSubagent;
    results.push({
      ...item,
      title,
      isSubagent,
      runState: meta?.runState || '',
      parentConversationId: meta?.parentConversationId || '',
      archived: Boolean(meta?.archived),
    });
  }

  results.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return results;
}

function summarizeConversation(c) {
  return {
    id: c.id,
    shortId: c.id.slice(0, 8),
    client: c.client,
    title: c.title,
    isSubagent: c.isSubagent,
    runState: c.runState,
    startedAt: c.startedAt,
    updatedAt: c.updatedAt,
    startedAtMs: c.startedAtMs,
    updatedAtMs: c.updatedAtMs,
    uncachedInput: c.uncachedInput,
    cacheRead: c.cacheRead,
    output: c.output,
    totalInput: c.totalInput,
    totalTokens: c.totalTokens,
    nonCacheTokens: c.nonCacheTokens,
    cacheHitRate: c.cacheHitRate,
    peakContext: c.peakContext,
    latestContext: c.latestContext,
    stepsCount: c.stepsCount,
    turnsCount: c.turnsCount,
    toolCallsCount: c.toolCallsCount,
    compactionsCount: c.compactionsCount,
    primaryModel: c.primaryModel,
    models: c.models,
  };
}

export async function getOverview(options = {}) {
  const range = ['today', '7d', '30d', 'all'].includes(options.range) ? options.range : '7d';
  const client = ['all', 'app', 'cli', 'ide'].includes(options.client) ? options.client : 'all';
  const sortBy = ['recent', 'total', 'nonCache', 'output', 'peakContext'].includes(options.sortBy)
    ? options.sortBy
    : 'recent';
  const includeSubagents = options.includeSubagents !== false;
  const search = typeof options.search === 'string' ? options.search.trim().toLowerCase() : '';
  const limit = Math.min(Math.max(Number(options.limit) || 100, 1), 300);

  const rangeStartMs = getRangeStartMs(range);
  const allConvs = await scanAllTranscripts(client);

  const filtered = [];
  const dailyMap = new Map();
  const modelMap = new Map();

  let totalUncachedInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalSteps = 0;
  let totalTurns = 0;
  let totalToolCalls = 0;
  let maxPeakContext = 0;

  for (const conv of allConvs) {
    if (!includeSubagents && conv.isSubagent) continue;

    // Filter steps inside range to check activity & compute accurate in-range totals
    const rangeSteps =
      rangeStartMs > 0
        ? conv.steps.filter((s) => s.type === 'model' && s.createdAtMs >= rangeStartMs)
        : conv.steps.filter((s) => s.type === 'model');

    if (rangeSteps.length === 0) continue;

    if (search) {
      const hay = `${conv.title} ${conv.id} ${conv.primaryModel} ${conv.client}`.toLowerCase();
      if (!hay.includes(search)) continue;
    }

    let cIn = 0;
    let cCr = 0;
    let cOut = 0;
    let cPeak = 0;
    let cLastCtx = 0;
    let cTools = 0;
    let cUpdated = 0;

    for (const s of rangeSteps) {
      cIn += s.uncachedInput;
      cCr += s.cacheRead;
      cOut += s.output;
      if (s.contextTokens > cPeak) cPeak = s.contextTokens;
      cLastCtx = s.contextTokens;
      cTools += s.toolCallsCount;
      if (s.createdAtMs > cUpdated) cUpdated = s.createdAtMs;

      const dayKey = toLocalDateKey(s.createdAtMs);
      let day = dailyMap.get(dayKey);
      if (!day) {
        day = {
          date: dayKey,
          uncachedInput: 0,
          cacheRead: 0,
          output: 0,
          totalTokens: 0,
          nonCacheTokens: 0,
          stepsCount: 0,
          conversationIds: new Set(),
        };
        dailyMap.set(dayKey, day);
      }
      day.uncachedInput += s.uncachedInput;
      day.cacheRead += s.cacheRead;
      day.output += s.output;
      day.totalTokens += s.totalTokens;
      day.nonCacheTokens += s.uncachedInput + s.output;
      day.stepsCount += 1;
      day.conversationIds.add(conv.id);

      let m = modelMap.get(s.model);
      if (!m) {
        m = {
          model: s.model,
          stepsCount: 0,
          uncachedInput: 0,
          cacheRead: 0,
          output: 0,
          totalTokens: 0,
          nonCacheTokens: 0,
          conversationIds: new Set(),
        };
        modelMap.set(s.model, m);
      }
      m.stepsCount += 1;
      m.uncachedInput += s.uncachedInput;
      m.cacheRead += s.cacheRead;
      m.output += s.output;
      m.totalTokens += s.totalTokens;
      m.nonCacheTokens += s.uncachedInput + s.output;
      m.conversationIds.add(conv.id);
    }

    totalUncachedInput += cIn;
    totalCacheRead += cCr;
    totalOutput += cOut;
    totalSteps += rangeSteps.length;
    totalTurns += conv.turnsCount;
    totalToolCalls += cTools;
    if (cPeak > maxPeakContext) maxPeakContext = cPeak;

    const cTotalInput = cIn + cCr;
    filtered.push({
      ...summarizeConversation(conv),
      // When filtered by time range, reflect both in-range and full-conversation context clearly
      rangeUncachedInput: cIn,
      rangeCacheRead: cCr,
      rangeOutput: cOut,
      rangeTotalTokens: cTotalInput + cOut,
      rangeNonCacheTokens: cIn + cOut,
      rangeCacheHitRate: cTotalInput > 0 ? cCr / cTotalInput : 0,
      rangeStepsCount: rangeSteps.length,
      rangePeakContext: cPeak,
      rangeLatestContext: cLastCtx,
      rangeUpdatedAtMs: cUpdated || conv.updatedAtMs,
    });
  }

  filtered.sort((a, b) => {
    if (sortBy === 'total') return b.rangeTotalTokens - a.rangeTotalTokens;
    if (sortBy === 'nonCache') return b.rangeNonCacheTokens - a.rangeNonCacheTokens;
    if (sortBy === 'output') return b.rangeOutput - a.rangeOutput;
    if (sortBy === 'peakContext') return b.rangePeakContext - a.rangePeakContext;
    return b.rangeUpdatedAtMs - a.rangeUpdatedAtMs;
  });

  const dailyTrend = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-30)
    .map((d) => ({
      date: d.date,
      uncachedInput: d.uncachedInput,
      cacheRead: d.cacheRead,
      output: d.output,
      totalTokens: d.totalTokens,
      nonCacheTokens: d.nonCacheTokens,
      stepsCount: d.stepsCount,
      conversationsCount: d.conversationIds.size,
    }));

  const byModel = Array.from(modelMap.values())
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .map((m) => ({
      model: m.model,
      stepsCount: m.stepsCount,
      conversationsCount: m.conversationIds.size,
      uncachedInput: m.uncachedInput,
      cacheRead: m.cacheRead,
      output: m.output,
      totalTokens: m.totalTokens,
      nonCacheTokens: m.nonCacheTokens,
      cacheHitRate: m.uncachedInput + m.cacheRead > 0 ? m.cacheRead / (m.uncachedInput + m.cacheRead) : 0,
    }));

  const totalInput = totalUncachedInput + totalCacheRead;
  const totalTokens = totalInput + totalOutput;

  return {
    generatedAt: new Date().toISOString(),
    activeConversationId: process.env.ANTIGRAVITY_CONVERSATION_ID || null,
    filters: { range, client, sortBy, includeSubagents, search },
    summary: {
      conversationsCount: filtered.length,
      totalStoredConversations: allConvs.length,
      stepsCount: totalSteps,
      turnsCount: totalTurns,
      toolCallsCount: totalToolCalls,
      uncachedInput: totalUncachedInput,
      cacheRead: totalCacheRead,
      output: totalOutput,
      totalInput,
      totalTokens,
      nonCacheTokens: totalUncachedInput + totalOutput,
      cacheHitRate: totalInput > 0 ? totalCacheRead / totalInput : 0,
      maxPeakContext,
    },
    dailyTrend,
    byModel,
    conversations: filtered.slice(0, limit),
  };
}

export async function getConversationDetail(conversationId, clientFilter = 'all') {
  const allConvs = await scanAllTranscripts(clientFilter);
  if (allConvs.length === 0) return null;

  let target = null;
  if (conversationId) {
    const q = conversationId.trim().toLowerCase();
    target =
      allConvs.find((c) => c.id.toLowerCase() === q) ||
      allConvs.find((c) => c.id.toLowerCase().startsWith(q));
  }
  if (!target) {
    target = allConvs[0];
  }

  return {
    generatedAt: new Date().toISOString(),
    conversation: summarizeConversation(target),
    turns: target.turns,
    steps: target.steps.map((s) =>
      s.type === 'compaction'
        ? {
            stepIndex: s.stepIndex,
            type: 'compaction',
            createdAt: s.createdAt,
          }
        : {
            stepIndex: s.stepIndex,
            type: 'model',
            turnIndex: s.turnIndex,
            createdAt: s.createdAt,
            model: s.model,
            uncachedInput: s.uncachedInput,
            cacheRead: s.cacheRead,
            output: s.output,
            contextTokens: s.contextTokens,
            totalTokens: s.totalTokens,
            cacheHitRate: s.cacheHitRate,
            toolCallsCount: s.toolCallsCount,
            toolNames: s.toolNames,
          },
    ),
  };
}

export function formatTokensCompact(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000_000) return `${(v / 1_000_000_000).toFixed(2)}B`;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
}

export function formatOverviewText(overview) {
  const s = overview.summary;
  const pct = `${(s.cacheHitRate * 100).toFixed(1)}%`;
  const lines = [
    `Token Usage Summary (${overview.filters.range}, client=${overview.filters.client})`,
    `- Conversations: ${s.conversationsCount} (steps: ${s.stepsCount}, tool calls: ${s.toolCallsCount})`,
    `- Total Processed: ${formatTokensCompact(s.totalTokens)} (${s.totalTokens.toLocaleString()})`,
    `- Non-Cache (Uncached Input + Output): ${formatTokensCompact(s.nonCacheTokens)} (Uncached In: ${formatTokensCompact(s.uncachedInput)}, Out: ${formatTokensCompact(s.output)})`,
    `- Cache Read: ${formatTokensCompact(s.cacheRead)} (Cache Hit Rate: ${pct})`,
    `- Peak Context: ${formatTokensCompact(s.maxPeakContext)}`,
    '',
    'Recent / Top Conversations:',
  ];
  for (const c of overview.conversations.slice(0, 10)) {
    lines.push(
      `- [${c.shortId}] (${c.client}) ${c.title} | total=${formatTokensCompact(c.rangeTotalTokens)} (newIn=${formatTokensCompact(c.rangeUncachedInput)}, cache=${formatTokensCompact(c.rangeCacheRead)}, out=${formatTokensCompact(c.rangeOutput)}, peakCtx=${formatTokensCompact(c.rangePeakContext)}, steps=${c.rangeStepsCount})`,
    );
  }
  return lines.join('\n');
}

export function formatDetailText(detail) {
  if (!detail) return 'No local Antigravity conversation transcripts found.';
  const c = detail.conversation;
  const lines = [
    `Conversation: ${c.title} [${c.id}] (${c.client})`,
    `- Model: ${c.primaryModel} | Turns: ${c.turnsCount} | Steps: ${c.stepsCount} | Tool Calls: ${c.toolCallsCount} | Compactions: ${c.compactionsCount}`,
    `- Total Processed: ${formatTokensCompact(c.totalTokens)} (${c.totalTokens.toLocaleString()})`,
    `- Uncached Input: ${formatTokensCompact(c.uncachedInput)} | Cache Read: ${formatTokensCompact(c.cacheRead)} (${(c.cacheHitRate * 100).toFixed(1)}%) | Output: ${formatTokensCompact(c.output)}`,
    `- Context Window: Latest ${formatTokensCompact(c.latestContext)} / Peak ${formatTokensCompact(c.peakContext)}`,
    '',
    'Per-Turn Breakdown:',
  ];
  for (const t of detail.turns.slice(0, 20)) {
    lines.push(
      `- Turn ${t.turnIndex}: ${t.prompt} | steps=${t.stepsCount}, newIn=${formatTokensCompact(t.uncachedInput)}, cache=${formatTokensCompact(t.cacheRead)}, out=${formatTokensCompact(t.output)}, endCtx=${formatTokensCompact(t.endContext)}`,
    );
  }
  return lines.join('\n');
}
