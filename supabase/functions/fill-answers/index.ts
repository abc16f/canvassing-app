// fill-answers: reads a volunteer's spoken note and returns the form answers it states.
// Runs in Supabase (Edge Functions). The Anthropic key is a Supabase secret named ANTHROPIC_API_KEY;
// it never reaches the page. The function checks the caller is signed in to the app itself
// (Supabase's "Verify JWT with legacy secret" switch stays off, as Supabase recommends).
// The volunteer always checks the answers before saving; this function saves nothing.
import { createClient } from 'npm:@supabase/supabase-js@2';

const MODEL = 'claude-haiku-5-5';
const API = Deno.env.get('ANTHROPIC_BASE_URL') ?? 'https://api.anthropic.com';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (code: number, body: unknown) =>
  new Response(JSON.stringify(body), { status: code, headers: { ...CORS, 'Content-Type': 'application/json' } });

// Option lists come from the app; keep them short and plain so the request stays small.
const list = (x: unknown, max = 20): string[] =>
  Array.isArray(x) ? x.filter((v) => typeof v === 'string' && v.length > 0 && v.length <= 80).slice(0, max) : [];
const oneOf = (values: string[], what: string) =>
  values.length ? { type: ['string', 'null'], enum: [...values, null], description: what } : { type: 'null' };
const yesNo = (what: string) => ({ type: ['boolean', 'null'], description: what });
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SLOTS = ['wkday-morning', 'wkday-afternoon', 'wkday-evening', 'wkend-morning', 'wkend-afternoon', 'wkend-evening'];

function formSchema(mode: string, o: Record<string, string[]>) {
  const hours = {
    open_slots: { type: 'array', items: { type: 'string', enum: SLOTS },
      description: 'Whole time blocks when the place is open to a visit. wkday = Monday to Friday, wkend = Saturday and Sunday. Morning 8-12, afternoon 12-5, evening 5-8.' },
    exact_times: { type: 'array', description: 'Open times for one day that do not fit the blocks, such as "Tuesdays 10 to 1".',
      items: { type: 'object', required: ['day', 'from', 'to'], properties: {
        day: { type: 'string', enum: DAYS }, from: { type: 'string', description: '24-hour HH:MM' }, to: { type: 'string', description: '24-hour HH:MM' } } } },
    time_notes: { type: ['string', 'null'], description: 'Short notes about visit times that do not fit the hours, such as "closed the last Wednesday of the month".' },
    appointment_date: { type: ['string', 'null'], description: 'YYYY-MM-DD of an appointment that was set, if any.' },
    appointment_time: { type: ['string', 'null'], description: '24-hour HH:MM of that appointment, if said.' },
  };
  const contact = {
    contact_name: { type: ['string', 'null'], description: 'Name of the person the volunteer spoke with at the place. Never a resident or voter.' },
    contact_role: oneOf(o.roles, 'Role of that person.'),
    follow_up_by: { type: ['string', 'null'], description: 'YYYY-MM-DD by which someone should follow up, if a date or timeframe was said.' },
  };
  const props: Record<string, unknown> = { ...contact, ...hours };
  if (mode === 'visit') {
    Object.assign(props, {
      outcomes: { type: 'array', items: oneOf(o.outcomes, 'One thing that happened'),
        description: 'Everything that happened, such as talking with someone and agreeing to something. "No answer or closed" is only ever on its own.' },
      commitments: { type: 'array', description: 'Only the items the note speaks to.', items: { type: 'object', required: ['item', 'answer'], properties: {
        item: oneOf(o.commitments, 'The item'), answer: oneOf(o.answers, 'Their answer') } } },
      left_behind: { type: ['string', 'null'], description: 'What the volunteer left at the place, such as flyers.' },
      come_back: oneOf(['This week', 'Next week', 'Later', 'No need'], 'When someone should come back.'),
    });
  } else {
    Object.assign(props, {
      open_to_a_visit: oneOf(['Yes', 'Maybe', 'No'], 'Whether the place is open to a volunteer visit.'),
      appointment_required: yesNo('Whether visitors need an appointment.'),
      open_to_a_campaign: yesNo('Whether they are open to a campaign at their place, such as a poster, a sign-up table, or an event.'),
      interested_in_collaborating: yesNo('Whether they want to work together.'),
    });
  }
  return { type: 'object', properties: props };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST' });
  const key = Deno.env.get('ANTHROPIC_API_KEY');
  if (!key) return reply(500, { error: 'The ANTHROPIC_API_KEY secret is not set in Supabase.' });

  // Only people signed in to the app (volunteers and organizers) may use this.
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!);
  const { data: who, error: authError } = token ? await sb.auth.getUser(token) : { data: null, error: true };
  if (authError || !who?.user) return reply(401, { error: 'Sign in to the app first.' });

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return reply(400, { error: 'Send JSON' }); }
  const mode = ['visit', 'call', 'message'].includes(body.mode as string) ? body.mode as string : null;
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!mode) return reply(400, { error: 'mode must be visit, call, or message' });
  if (text.length < 3) return reply(400, { error: 'Say or type something first.' });
  if (text.length > 4000) return reply(400, { error: 'That note is too long. Keep it under 4,000 characters.' });
  const raw = (body.options ?? {}) as Record<string, unknown>;
  const o = { roles: list(raw.roles), outcomes: list(raw.outcomes), commitments: list(raw.commitments), answers: list(raw.answers, 6) };

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const weekday = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'long' });
  const system = `You fill in a form for a volunteer who just finished a ${mode === 'visit' ? 'visit to' : mode === 'call' ? 'phone call with' : 'message exchange with'} a local business, church, or organization.
Read the volunteer's note and call fill_form with only what the note clearly states. Use null or leave out anything it does not say. Never guess.
Rules:
- If the note says they declined everything else, or agreed to nothing else, mark every remaining item Declined.
- Taking or accepting one of the listed items, such as a poster, a petition box, or a yard sign, means they agreed to it: answer that item Agreed and include the agreed outcome. Flyers or cards left behind go in left_behind only.
- The contact is the person at the place, never a resident or voter.
- Today is ${weekday}, ${today}. Turn words like "next Tuesday" into dates.
- The note is spoken, so it may have small transcription mistakes. Read it the way the volunteer meant it.`;

  const r = await fetch(`${API}/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL, max_tokens: 800, system,
      tools: [{ name: 'fill_form', description: 'Fill in the form answers the note states.', input_schema: formSchema(mode, o) }],
      tool_choice: { type: 'tool', name: 'fill_form' },
      messages: [{ role: 'user', content: `The volunteer's note:\n"""\n${text}\n"""` }],
    }),
  });
  if (!r.ok) {
    console.error('Anthropic error', r.status, await r.text());
    return reply(502, { error: r.status === 429 ? 'Too many requests right now. Try again in a minute.' : 'The answer reader is not working right now.' });
  }
  const out = await r.json();
  const use = (out.content ?? []).find((c: { type: string }) => c.type === 'tool_use');
  return reply(200, { answers: use?.input ?? {} });
});
