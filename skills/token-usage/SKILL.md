---
name: token-usage
description: Inspect per-conversation, per-turn, and per-step Antigravity token consumption (uncached input, cache read, output, context growth, and model breakdown) using the local Token Usage MCP App plugin. Use when the user asks how many tokens a conversation, turn, or time period consumed, or wants to open the token dashboard.
---

# Token Usage Inspector

Use the `token-usage` plugin's MCP tools to answer token consumption questions and open the interactive dashboard:

- Call `open_token_dashboard` when the user wants to browse recent conversations, compare usage across time ranges (`today`, `7d`, `30d`, `all`), or open the interactive Token Usage side panel.
- Call `inspect_conversation_tokens` when the user asks about a specific conversation's token breakdown or wants an inline summary card in chat (pass `conversationId` if known; omit to inspect the latest/current conversation).

All data is read locally from Antigravity's `transcript.jsonl` logs across App, CLI, and IDE data directories without external network requests.

When summarizing numbers for the user, always distinguish:
- **Uncached Input** (`input_tokens`): new non-cached prompt tokens sent to the model.
- **Cache Read** (`cache_read_tokens`): cached prefix tokens reused from prompt cache.
- **Output** (`output_tokens`): generated response + thinking tokens.
- **Context Size** (`input_tokens + cache_read_tokens`): total active context window on a step.
