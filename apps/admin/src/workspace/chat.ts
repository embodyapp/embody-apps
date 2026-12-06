import Anthropic from '@anthropic-ai/sdk';
import { BadRequestError, ConflictError, definePlugin, z, type EntityStoreAccessor, type KernelContext } from '@embody/core';
import type { CatalogApp } from '@embody/gateway';
import { can, caller, type Platform } from '../platform.js';

/**
 * Chat with every app in the workspace at once. The tool list comes from the gateway's catalog,
 * limited to apps the caller may call. This plugin only talks to Claude: the person's page runs
 * each tool call through the gateway with their own credential and sends the results back.
 */

/** Same names as the gateway's MCP tools (the app id as it is: `time-off__time_off_approve`), which app views call. */
export const toolName = (app: string, target: string) =>
  `${app}__${target.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}`.slice(0, 128);

/** Never offered to the model: chat itself, and handing out tokens (they would land in the transcript). */
const HIDDEN = new Set(['admin:chat.reply', 'admin:access.issue']);

export interface WorkspaceTool {
  readonly name: string;
  readonly app: string;
  readonly target: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly effect: 'read' | 'write' | 'destructive';
  readonly view?: ToolView;
}
export interface ToolView {
  readonly id: string;
  readonly resourceUri: string;
  readonly generation: string;
  /** What the view may call, with the names its page uses. */
  readonly callable: readonly { readonly target: string; readonly name: string; readonly inputSchema: Record<string, unknown> }[];
}

export function workspaceTools(apps: readonly CatalogApp[]): WorkspaceTool[] {
  const tools: WorkspaceTool[] = [];
  for (const app of apps) {
    const name = app.registration.appId;
    const { actions, views = {} } = app.registration.manifest;
    for (const [target, action] of Object.entries(actions)) {
      if (HIDDEN.has(`${name}:${target}`)) continue;
      const view = action.presentation ? views[action.presentation.view] : undefined;
      tools.push({
        name: toolName(name, target), app: name, target,
        description: [action.title, action.description].filter(Boolean).join('. ').slice(0, 1000) || target,
        inputSchema: { type: 'object', ...(action.inputSchema as Record<string, unknown>) },
        effect: action.effect ?? 'write',
        ...(view ? { view: { id: view.id, resourceUri: view.resourceUri, generation: String(app.generation),
          callable: view.callableTargets.filter(t => actions[t]).map(t => ({ target: t, name: toolName(name, t),
            inputSchema: actions[t]!.inputSchema as Record<string, unknown> })) } } : {}),
      });
    }
  }
  return tools;
}

const SYSTEM = `You are the assistant for an Embody workspace. The person is signed in and every app they can use is already connected: their tools are below, named <app>__<action>.
- Use the tools to answer and to make changes. Read before you write.
- Destructive actions (deleting, disabling, revoking) need the person's go-ahead in the chat first; their page also asks them before running one.
- Some tools show the person a view (a board, a pipeline). When a tool result says a view was shown, describe briefly what you did instead of repeating the data.
- Keep replies short and plain.`;

const block = z.record(z.string(), z.unknown());
const message = z.object({ role: z.enum(['user', 'assistant']), content: z.array(block) });
export const conversationSchema = z.object({
  title: z.string().max(120),
  messages: z.array(message).max(400),
  savedAt: z.iso.datetime(),
});
type Conversation = z.output<typeof conversationSchema>;
const conversations = (ctx: KernelContext) =>
  ctx.entities.conversation as unknown as EntityStoreAccessor<Conversation>;

export type ChatModel = (request: {
  system: string; messages: Conversation['messages']; tools: readonly WorkspaceTool[];
}) => Promise<{ content: Record<string, unknown>[]; stopReason: string | null }>;

export function claudeChat(apiKey = process.env.ANTHROPIC_API_KEY): ChatModel {
  return async ({ system, messages, tools }) => {
    if (!apiKey) throw new BadRequestError('The admin app has no ANTHROPIC_API_KEY set');
    const client = new Anthropic({ apiKey });
    try {
      const response = await client.messages.create({
        model: 'claude-opus-5-5', max_tokens: 8000, system,
        messages: messages as unknown as Anthropic.MessageParam[],
        tools: tools.map(t => ({ name: t.name, description: t.description,
          input_schema: t.inputSchema as Anthropic.Tool.InputSchema })),
      });
      return { content: response.content as unknown as Record<string, unknown>[], stopReason: response.stop_reason };
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) throw new BadRequestError('The Claude API key is missing or invalid');
      if (error instanceof Anthropic.RateLimitError) throw new BadRequestError('Claude is rate limited. Try again in a moment');
      if (error instanceof Anthropic.APIError) throw new BadRequestError(`Claude API error ${error.status ?? ''}`.trim());
      throw error;
    }
  };
}

const MAX_RESULT = 20_000;
const replyInput = z.object({
  conversationId: z.string().optional(),
  message: z.string().trim().min(1).max(8000).optional(),
  toolResults: z.array(z.object({ toolUseId: z.string(), content: z.string(), isError: z.boolean() })).max(50).optional(),
});
export const toolViewSchema = z.object({ id: z.string(), resourceUri: z.string(), generation: z.string(),
  callable: z.array(z.object({ target: z.string(), name: z.string(), inputSchema: z.record(z.string(), z.unknown()) })) });
const toolCall = z.object({
  id: z.string(), name: z.string(), app: z.string(), target: z.string(), input: z.record(z.string(), z.unknown()),
  effect: z.enum(['read', 'write', 'destructive']),
  view: toolViewSchema.optional(),
});
const replyOutput = z.object({
  conversationId: z.string(), title: z.string(), text: z.string(), toolCalls: z.array(toolCall), done: z.boolean(),
});
export type ChatReply = z.output<typeof replyOutput>;
export type ChatToolCall = z.output<typeof toolCall>;

export const chatPlugin = (platform?: Platform, model: ChatModel = claudeChat()) => definePlugin({
  id: 'chat', version: '0.1.0',
  entities: { conversation: { schema: conversationSchema, description: 'A chat with every app in the workspace.' } },
  actions: {
    reply: {
      title: 'Chat with the workspace', effect: 'write',
      description: 'Send a message, or the results of the tool calls from the last reply. Returns the next reply and any tool calls for the page to run.',
      input: replyInput, output: replyOutput,
      handler: async (input: z.output<typeof replyInput>, ctx: KernelContext) => {
        if (!platform) throw new BadRequestError('This admin app is not connected to a workspace gateway');
        if (!input.message === !input.toolResults) throw new BadRequestError('Send either a message or tool results');
        const you = await caller(platform, ctx);
        const snapshot = await platform.store.snapshot(you.workspaceId);
        const callable = (snapshot?.apps ?? []).filter(app =>
          (app.state === 'idle' || app.state === 'ready') && can(you, app, 'app:call'));
        const tools = workspaceTools(callable);

        const record = input.conversationId ? await conversations(ctx).get(input.conversationId) : undefined;
        const messages = [...(record?.data.messages ?? [])];
        if (input.toolResults) {
          // Results must answer exactly the tool calls the last reply asked for.
          const last = messages.at(-1);
          const asked = last?.role === 'assistant' ? last.content.filter(b => b['type'] === 'tool_use').map(b => String(b['id'])) : [];
          const answered = input.toolResults.map(r => r.toolUseId);
          if (asked.length === 0 || asked.length !== answered.length || asked.some(id => !answered.includes(id)))
            throw new ConflictError('These tool results do not match the last reply');
          messages.push({ role: 'user', content: input.toolResults.map(r => ({ type: 'tool_result', tool_use_id: r.toolUseId,
            content: r.content.length > MAX_RESULT ? `${r.content.slice(0, MAX_RESULT)}\n[truncated]` : r.content, is_error: r.isError })) });
        } else messages.push({ role: 'user', content: [{ type: 'text', text: input.message! }] });

        const answer = await model({ system: SYSTEM, messages, tools });
        messages.push({ role: 'assistant', content: answer.content });
        const title = record?.data.title || (input.message ?? 'Chat').slice(0, 80);
        const data = { title, messages: messages.slice(-400), savedAt: new Date().toISOString() };
        const saved = record ? await conversations(ctx).update(record.id, data) : await conversations(ctx).create(data);

        const byName = new Map(tools.map(t => [t.name, t]));
        const toolCalls = answer.content.filter(b => b['type'] === 'tool_use').map(b => {
          const tool = byName.get(String(b['name']));
          // An unknown name still needs a result; the page reports it as an error.
          return { id: String(b['id']), name: String(b['name']), app: tool?.app ?? '', target: tool?.target ?? '',
            input: (b['input'] ?? {}) as Record<string, unknown>, effect: tool?.effect ?? 'destructive',
            ...(tool?.view ? { view: { ...tool.view, callable: [...tool.view.callable] } } : {}) };
        });
        const text = answer.content.filter(b => b['type'] === 'text').map(b => String(b['text'])).join('\n\n');
        return { conversationId: saved.id, title, text, toolCalls, done: toolCalls.length === 0 };
      },
    },
  },
});
