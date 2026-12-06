import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { BadRequestError, definePlugin, z, type KernelContext } from '@embody/core';
import { BuilderReplySchema, checkDraft, type Draft } from './spec.js';
import { drafts } from './store.js';
import { saveDraft } from './drafts.js';

export const SYSTEM = `You help a business user design a small Embody app by chatting. You are also its product designer: every draft should look like a well-designed app, not a database dump.
An app here is exactly one record type with fields, one view (a card showing one record, or a list of records), buttons on the view that set a choice field to a value, and a few realistic sample rows.
Every turn, return the complete updated draft plus a one or two sentence reply in plain language about what you changed.

Rules:
- Keep everything the user did not ask to change.
- Field and record names are lower camelCase; the app id is kebab-case.
- A button may only set a field of type "choice" to one of its choice values. If the user wants a button that needs anything else, explain in the reply that buttons can only set a choice field, and offer that instead.
- Put a choice field's starting value first in its choices.
- Write 3 to 5 sample rows with realistic, varied values for every field (different statuses, so the preview shows several states). Dates as YYYY-MM-DD, times as HH:MM (24h), date-times as YYYY-MM-DDTHH:MM, money and numbers as plain digits.
- previewPrompt is a short request a person would type to Claude that this view answers.
- If the request is outside what this builder can do (more than one record type, custom code, charts), say so briefly and keep the draft as it was.

Design:
- Pick the most specific field type: money for amounts, time for times of day, dateTime when date and time belong together.
- Roles decide the layout. Exactly one field (two only for first/last name) is the title: what a person would call this record. Use subtitle for the 1 to 3 facts someone scans first (when, who, how much); they appear on one line. The main state field is the status pill. Put secondary facts in detail (at most 2 in a list, 6 in a card). Hide ids, notes and anything nobody needs at a glance.
- Status colours carry meaning: success for done or approved, info for in progress or confirmed, warning for waiting on someone, danger for cancelled, failed or rejected, neutral for not started.
- Buttons: verb-first labels. At most one primary (the usual next step). Cancel, reject and delete-like actions are destructive. Use showWhen so a button only appears when it makes sense (Confirm only while Scheduled; Mark completed only once Confirmed).
- Lists of things that happen on a day (bookings, shifts, deliveries) group by their date field; queues may group by status. Cards are for one record someone acts on.
- Write titles and labels in sentence case, short and plain.`;

export interface Turn { readonly role: 'user' | 'assistant'; readonly text: string }
/** One design step: the conversation so far and the current spec in, a reply and a full spec out. */
export type AskDesigner = (history: readonly Turn[], draft: Draft | null) => Promise<{ reply: string; draft: Draft }>;

export function claudeDesigner(apiKey = process.env.ANTHROPIC_API_KEY): AskDesigner {
  return async (history, draft) => {
    if (!apiKey) throw new BadRequestError('The admin app has no ANTHROPIC_API_KEY set');
    const client = new Anthropic({ apiKey });
    // The current spec rides along with the newest user turn so Claude edits it in place.
    const messages: Anthropic.MessageParam[] = history.map((turn, index) => ({ role: turn.role,
      content: index === history.length - 1 && turn.role === 'user'
        ? `${turn.text}\n\nCurrent draft:\n${draft ? JSON.stringify(draft) : 'none yet'}` : turn.text }));
    let response;
    try {
      response = await client.messages.parse({ model: 'claude-opus-5-5', max_tokens: 16000, system: SYSTEM,
        output_config: { effort: 'low', format: zodOutputFormat(BuilderReplySchema) }, messages });
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) throw new BadRequestError('The Claude API key is missing or invalid');
      if (error instanceof Anthropic.RateLimitError) throw new BadRequestError('Claude is rate limited. Try again in a moment');
      if (error instanceof Anthropic.APIError) throw new BadRequestError(`Claude API error ${error.status ?? ''}`.trim());
      throw error;
    }
    if (response.stop_reason === 'refusal') throw new BadRequestError('Claude declined this request');
    if (!response.parsed_output) throw new BadRequestError('Claude\'s answer did not match the draft format');
    return response.parsed_output;
  };
}

const replyInput = z.object({
  draftId: z.string().optional().describe('Omit to start a new draft.'),
  message: z.string().trim().min(1).max(4000),
});
const replyOutput = z.object({ draftId: z.string().nullable(), reply: z.string(), problems: z.array(z.string()) });

/** The Builder's designer: turns a chat message into an updated, validated, saved draft. */
export const assistantPlugin = (ask: AskDesigner = claudeDesigner()) => definePlugin({
  id: 'assistant', version: '0.1.0', dependsOn: ['drafts'],
  actions: {
    reply: {
      title: 'Design step', effect: 'write',
      description: 'Ask the app designer to change a draft. Saves the new spec and the chat on the draft.',
      input: replyInput, output: replyOutput,
      handler: async ({ draftId, message }: z.output<typeof replyInput>, ctx: KernelContext) => {
        const record = draftId ? await drafts(ctx).get(draftId) : undefined;
        const history: Turn[] = [...(record?.data.history ?? []), { role: 'user', text: message }];
        let answer = await ask(history, record?.data.spec ?? null);
        let problems = checkDraft(answer.draft);
        if (problems.length) {
          // One repair round: show Claude exactly what the checks found.
          answer = await ask([...history, { role: 'assistant', text: answer.reply },
            { role: 'user', text: `Your draft has these problems. Fix them and keep everything else:\n- ${problems.join('\n- ')}` }],
          answer.draft);
          problems = checkDraft(answer.draft);
        }
        const reply = problems.length ? `${answer.reply}\n\nI couldn't apply this yet: ${problems.join(' ')}` : answer.reply;
        const saved = problems.length ? record : await saveDraft(ctx, answer.draft, record?.id);
        if (saved) await drafts(ctx).update(saved.id, { history: [...history, { role: 'assistant' as const, text: reply }].slice(-80) });
        return { draftId: saved?.id ?? null, reply, problems };
      },
    },
  },
});
