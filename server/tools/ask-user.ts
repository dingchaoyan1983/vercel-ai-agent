import { tool } from 'ai';
import { z } from 'zod';

/**
 * `ask_user` is a CLIENT-SIDE tool: it has no `execute`. When the model calls
 * it, the call is streamed to the UI, which renders an interactive question
 * card. The user's answer is sent back with `addToolOutput`, and the agent
 * automatically continues.
 *
 * This mirrors opencode's "question" tool: pause mid-run and ask the user,
 * optionally with predefined options.
 */
export const askUserTool = tool({
  description:
    'Ask the user a clarifying question and wait for their answer. Use this when you are blocked by decisions that only the user can make (ambiguous requirements, destructive actions, choosing between approaches). Provide concise options when there are obvious choices; the user can also type a custom answer. IMPORTANT: If you need several pieces of information, do NOT ask them one at a time across multiple turns. Instead, call this tool MULTIPLE TIMES IN THE SAME STEP (in parallel) — one call per question — so the user sees all questions at once and answers them together.',
  inputSchema: z.object({
    question: z.string().describe('The question to ask the user.'),
    options: z
      .array(z.string())
      .max(6)
      .optional()
      .describe(
        'Optional predefined answer choices. Keep them short. The user can also type a custom answer.',
      ),
    allowMultiple: z
      .boolean()
      .optional()
      .describe('Allow selecting multiple options. Defaults to false.'),
    context: z
      .string()
      .optional()
      .describe('Optional short context/reason shown above the question.'),
  }),
  // Intentionally no execute: handled on the client.
});
