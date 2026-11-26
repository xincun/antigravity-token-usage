import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import {
  formatDetailText,
  formatOverviewText,
  getConversationDetail,
  getOverview,
} from './transcripts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = process.env.PLUGIN_ROOT || path.resolve(__dirname, '..');
const APP_URI = 'ui://token-usage/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

function getAppHtmlPath() {
  return process.env.TOKEN_USAGE_APP_HTML || path.join(PLUGIN_ROOT, 'dist', 'app.html');
}

const TOOLS = [
  {
    name: 'open_token_dashboard',
    title: 'Token Usage',
    description:
      'Open the local Antigravity Token Usage dashboard showing per-conversation, per-turn, and per-step token consumption (uncached input, cache read, output, context growth, and model breakdown) from local transcript logs.',
    inputSchema: {
      type: 'object',
      properties: {
        range: {
          type: 'string',
          enum: ['today', '7d', '30d', 'all'],
          description: 'Time range filter (default: 7d).',
        },
        client: {
          type: 'string',
          enum: ['all', 'app', 'cli', 'ide'],
          description: 'Filter by Antigravity client surface (default: all).',
        },
        sortBy: {
          type: 'string',
          enum: ['recent', 'total', 'nonCache', 'output', 'peakContext'],
          description: 'Conversation sort order (default: recent).',
        },
        conversationId: {
          type: 'string',
          description: 'Optional conversation ID (or prefix) to pre-select in the dashboard.',
        },
        includeSubagents: {
          type: 'boolean',
          description: 'Include subagent conversations (default: true).',
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Token Usage' },
          { type: 'global', title: 'Token Usage' },
        ],
      },
    },
  },
  {
    name: 'inspect_conversation_tokens',
    title: 'Inspect Conversation Tokens',
    description:
      'Inspect token consumption (uncached input, cache read, output, cache hit rate, context growth, and per-turn breakdown) for a specific or the most recent local Antigravity conversation, rendering an inline interactive card.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: {
          type: 'string',
          description: 'Conversation ID (or 8-char prefix). Defaults to the most recently active conversation.',
        },
        client: {
          type: 'string',
          enum: ['all', 'app', 'cli', 'ide'],
          description: 'Optional client filter (default: all).',
        },
      },
    },
    _meta: {
      ui: { resourceUri: APP_URI },
    },
  },
  {
    name: 'app_get_overview',
    title: 'Refresh Token Usage Overview',
    description: 'Internal app tool to query filtered token usage overview and conversation list.',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', enum: ['today', '7d', '30d', 'all'] },
        client: { type: 'string', enum: ['all', 'app', 'cli', 'ide'] },
        sortBy: { type: 'string', enum: ['recent', 'total', 'nonCache', 'output', 'peakContext'] },
        search: { type: 'string' },
        includeSubagents: { type: 'boolean' },
        limit: { type: 'number' },
      },
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  {
    name: 'app_get_conversation_detail',
    title: 'Get Conversation Token Detail',
    description: 'Internal app tool to fetch per-turn and per-step token breakdown for one conversation.',
    inputSchema: {
      type: 'object',
      properties: {
        conversationId: { type: 'string' },
        client: { type: 'string', enum: ['all', 'app', 'cli', 'ide'] },
      },
      required: ['conversationId'],
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
];

const server = new Server(
  {
    name: 'token-usage',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  },
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: 'Token Usage Dashboard',
      description: 'Interactive Antigravity local token consumption viewer',
      mimeType: APP_MIME,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const html = await fs.readFile(getAppHtmlPath(), 'utf8');
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS,
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === 'open_token_dashboard') {
    const overview = await getOverview({
      range: args.range || '7d',
      client: args.client || 'all',
      sortBy: args.sortBy || 'recent',
      includeSubagents: args.includeSubagents !== false,
      limit: 120,
    });

    const targetId = args.conversationId || overview.conversations[0]?.id || null;
    const initialDetail = targetId
      ? await getConversationDetail(targetId, args.client || 'all')
      : null;

    // Keep trajectory payload safely compact (< 200 KiB)
    const compactDetail = initialDetail
      ? {
          ...initialDetail,
          steps: initialDetail.steps.slice(-250),
          stepsTruncated: initialDetail.steps.length > 250,
          totalStepsAvailable: initialDetail.steps.length,
        }
      : null;

    return {
      content: [{ type: 'text', text: formatOverviewText(overview) }],
      structuredContent: {
        view: 'dashboard',
        selectedId: args.conversationId ? compactDetail?.conversation?.id || null : null,
        overview,
        initialDetail: compactDetail,
      },
    };
  }

  if (name === 'inspect_conversation_tokens') {
    const detail = await getConversationDetail(args.conversationId, args.client || 'all');
    if (!detail) {
      return {
        content: [{ type: 'text', text: 'No local Antigravity transcripts found.' }],
        structuredContent: {
          view: 'detail',
          detail: null,
        },
      };
    }
    const compactDetail = {
      ...detail,
      steps: detail.steps.slice(-250),
      stepsTruncated: detail.steps.length > 250,
      totalStepsAvailable: detail.steps.length,
    };
    return {
      content: [{ type: 'text', text: formatDetailText(detail) }],
      structuredContent: {
        view: 'detail',
        detail: compactDetail,
      },
    };
  }

  if (name === 'app_get_overview') {
    const overview = await getOverview(args);
    return {
      content: [{ type: 'text', text: formatOverviewText(overview) }],
      structuredContent: overview,
    };
  }

  if (name === 'app_get_conversation_detail') {
    const detail = await getConversationDetail(args.conversationId, args.client || 'all');
    if (!detail) {
      return {
        isError: true,
        content: [{ type: 'text', text: `Conversation not found: ${args.conversationId}` }],
      };
    }
    return {
      content: [{ type: 'text', text: formatDetailText(detail) }],
      structuredContent: detail,
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
