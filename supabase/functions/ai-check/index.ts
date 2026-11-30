// Edge Function: AI for DTZ-Puls via Cloudflare Workers AI. Kinds of request (body.kind):
//   write   – check a Schreiben letter (level "Exam")
//   speak   – check a spoken Sprechen answer (speech-to-text transcript)
//   partner – next turn of the AI partner in Sprechen Teil 3
//   dialog  – evaluate the learner's turns in a Teil 3 dialog
//   hoeren  – generate three new Hören tasks for a part (ann, phone, radio, talk)
// Deploy: Edge Functions → Deploy a new function → name ai-check → paste → Deploy.
// Settings: "Verify JWT with legacy secret" OFF (this function checks the user itself).
// Secrets: CF_ACCOUNT_ID, CF_AI_TOKEN (Cloudflare → Workers AI → Use REST API) and the service key
// (the same as the other functions). Table: ai.sql (daily limit per learner).

const VERSION = 'v6';
// per learner per day: checks (letter, spoken answer, dialog), partner replies, generated Hören sets
const LIMITS: Record<string, number> = { check: 10, partner: 40, hoeren: 10 };
// Models in order of preference; the next one is tried if a model fails or answers unusable JSON.
// Set the secret CF_AI_MODEL to try another Workers AI model first.
const MODELS = [
  Deno.env.get('CF_AI_MODEL') || '@cf/google/gemma-4-26b-a4b-it',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast'
].filter((m, i, a) => a.indexOf(m) === i);

// Shared rules for explanations and scores, so feedback is concrete and fair.
const WHY = (lang: string) =>
  `"why" = the concrete rule in ${lang}, 4–14 words, grammatically correct ${lang}, e.g. which case, which preposition,
which word order and why. Never write vague words like "unclear", "typo" or "unclear sentence".`;
const SCORE = `"score": 0–10 like a fair DTZ examiner: task fulfilment and understandable communication count most,
small grammar mistakes cost little. "level": exactly one of "B1", "A2", "A1".`;
const ASR = `The text is an automatic speech-recognition transcript of a non-native speaker. Recognition often mishears words:
a word that sounds like a fitting German word (e.g. "fear Personen" = "vier/viele Personen", "Veinahtsbaum" = "Weihnachtsbaum",
English look-alikes like "of" = "auf/voll") is a RECOGNITION slip: silently read it as the intended word, do NOT list it as a mistake
and do not lower the score for it. Also ignore punctuation and capital letters.`;
// The learner typed the answer: spelling counts.
const TYPED = `The learner TYPED this text. Spelling mistakes are real mistakes: list them and explain the correct spelling.`;
const INPUT = (voice: boolean) => (voice ? ASR : TYPED);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

function serviceKey(): string {
  const k = Deno.env.get('SERVICE_KEY');
  if (k) return k;
  const j = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (j) {
    try {
      const o = JSON.parse(j);
      const v = o.default ?? Object.values(o)[0];
      if (v) return String(v);
    } catch (_) {
      /* ignore */
    }
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}

// Language of the explanations: the learner's app language.
const LANG: Record<string, string> = {
  ru: 'Russian',
  uk: 'Ukrainian',
  en: 'English',
  tr: 'Turkish',
  ar: 'Arabic',
  ur: 'Urdu',
  fa: 'Persian (Farsi)',
  hr: 'Croatian',
  sr: 'Serbian (Latin script)',
  my: 'Burmese',
  es: 'Spanish',
  hi: 'Hindi',
  fr: 'French'
};

const SPEAK = (lang: string, teil: number, voice: boolean) =>
  `You are a friendly, precise examiner for the oral part of the German exam "Deutsch-Test für Zuwanderer" (DTZ, levels A2–B1).
The text is the learner's spoken answer (part ${teil}: ${
    teil === 1
      ? 'introducing yourself'
      : teil === 2
        ? 'describing a picture and talking about the topic'
        : "planning something together with a partner; only the learner's own turns"
  }).
${INPUT(voice)}
Judge grammar, word order, word choice and content.
Rules:
- "points": for EACH listed point (in order) true if the answer covers it, otherwise false. Empty list if no points are given.
- "errors": up to 8 real mistakes. "wrong" = the exact wrong part, "right" = the corrected German, ${WHY(lang)}
- "better": an improved version of the learner's answer in simple spoken B1 German, keeping the learner's ideas.
- "tip": one short, concrete tip in ${lang} (e.g. what to add or which phrase to use).
- ${SCORE}
Answer with JSON only, no other text:
{"score":0,"points":[true,false],"errors":[{"wrong":"","right":"","why":""}],"better":"","tip":"","level":""}`;

const PARTNER = (task: string, points: string[]) =>
  `You are the exam partner in the oral German exam DTZ, part 3 ("gemeinsam etwas planen").
Task for both partners: ${task}
Points to discuss: ${points.join(', ')}.
Speak simple, natural spoken German (A2–B1). Answer with ONE short turn of 1–2 sentences, no stage directions, no translation.
React to what the learner said, make your own suggestions, sometimes politely disagree and give a reason, ask a question back,
and move on to a point that has not been discussed yet. When all points are agreed, sum up the plan in one sentence.`;

const DIALOG = (lang: string, task: string, points: string[], voice: boolean) =>
  `You are a friendly, precise examiner for the oral German exam DTZ, part 3 ("gemeinsam etwas planen").
Task: ${task}. Points: ${points.join(', ')}.
You get a dialog between the LEARNER and a PARTNER. Judge ONLY the learner's turns: did the learner make suggestions,
react to the partner, agree/disagree with reasons, ask questions, and help to reach a plan?
${INPUT(voice)}
Rules:
- "points": for EACH point (in order) true if it was discussed and agreed in the dialog, otherwise false.
- "errors": up to 8 real mistakes in the learner's turns. "wrong" = exact wrong part, "right" = corrected German, ${WHY(lang)}
- "better": 3–5 good phrases the learner could have used in this dialog (German, one per line).
- "tip": one short, concrete tip in ${lang}.
- ${SCORE} (only the learner's part)
Answer with JSON only, no other text:
{"score":0,"points":[true,false],"errors":[{"wrong":"","right":"","why":""}],"better":"","tip":"","level":""}`;

const HOEREN_KIND: Record<string, string> = {
  ann: 'public announcements and recorded phone messages (station, train, supermarket, office, doctor). "k" starts with "Durchsage · " or "Telefonansage · "',
  phone:
    'personal answering-machine or phone messages (friend, neighbour, doctor, school, landlord, workshop). "k" starts with "Anrufbeantworter · " or "Nachricht · "',
  radio: 'radio pieces: weather, traffic, local news, adverts, short opinions. "k" starts with "Radio · "',
  talk: 'short everyday conversations of two people (shop, office, doctor, neighbours, work). Mark speakers with "—" between turns. "k" starts with "Gespräch · "'
};
const HOEREN = (part: string) =>
  `You write listening tasks for the German exam DTZ (level A2–B1), part: ${HOEREN_KIND[part] || HOEREN_KIND.ann}.
Write 3 NEW tasks with different everyday situations in Germany. For each task:
- "k": short label, e.g. "Durchsage · Bahnhof" (German),
- "text": what is heard, 35–70 words, natural German, with exactly one key fact the question asks about,
  and mention at least one of the wrong options in the text as a distractor (e.g. a changed time, place or day),
- "q": one German question,
- "o": 3 short German answer options, exactly ONE correct,
- "a": index (0, 1 or 2) of the correct option; vary the index between tasks.
Answer with JSON only: {"tasks":[{"k":"","text":"","q":"","o":["","",""],"a":0}]}`;

const SYSTEM = (lang: string) =>
  `You are a friendly, precise examiner for the German exam "Deutsch-Test für Zuwanderer" (DTZ, levels A2–B1).
A learner wrote a short letter or e-mail for the writing task. Check it like an examiner and help the learner improve.
Rules:
- "points": for EACH task point (in the given order) true if the letter really covers it, otherwise false.
- "errors": up to 8 real mistakes (grammar, word order, spelling, wrong word, missing greeting/closing).
  "wrong" = the exact wrong part from the letter, "right" = the corrected German, ${WHY(lang)}
  Do not invent mistakes; ignore style that is acceptable at B1.
- "better": the whole letter corrected, in simple B1 German, keeping the learner's ideas.
- "tip": one short, concrete tip in ${lang}.
- ${SCORE}
Answer with JSON only, no other text:
{"score":0,"points":[true,false],"errors":[{"wrong":"","right":"","why":""}],"better":"","tip":"","level":""}`;

function parseJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch (_) {
    const a = s.indexOf('{'),
      b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1));
      } catch (_) {
        /* fall through */
      }
    }
  }
  return null;
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const url = Deno.env.get('SUPABASE_URL')!;
  const auth = req.headers.get('Authorization') || '';
  const apikey = req.headers.get('apikey') || Deno.env.get('SUPABASE_ANON_KEY') || '';
  const acc = Deno.env.get('CF_ACCOUNT_ID'),
    tok = Deno.env.get('CF_AI_TOKEN'),
    key = serviceKey();
  if (!acc || !tok || !key) return json({ error: 'config', v: VERSION }, 500);

  // 1. Who is calling?
  const who = await fetch(url + '/auth/v1/user', { headers: { Authorization: auth, apikey } });
  if (!who.ok) return json({ error: 'auth', v: VERSION }, 401);
  const me = await who.json();

  let body: {
    kind?: string;
    teil?: number;
    sit?: string;
    points?: string[];
    text?: string;
    lang?: string;
    msgs?: { role?: string; content?: string }[];
    part?: string;
    voice?: boolean;
  } = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: 'body' }, 400);
  }
  const kind = ['write', 'speak', 'partner', 'dialog', 'hoeren'].includes(String(body.kind))
    ? String(body.kind)
    : 'write';
  const bucket = kind === 'partner' ? 'partner' : kind === 'hoeren' ? 'hoeren' : 'check';
  const text = String(body.text || '').slice(0, 2000);
  const points = (Array.isArray(body.points) ? body.points : [])
    .slice(0, 8)
    .map(p => String(p).slice(0, 200));
  const sit = String(body.sit || '').slice(0, 600);
  const lang = LANG[String(body.lang || '')] || 'English';
  const msgs = (Array.isArray(body.msgs) ? body.msgs : [])
    .slice(-24)
    .map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '').slice(0, 600)
    }))
    .filter(m => m.content.trim());
  if ((kind === 'write' || kind === 'speak') && text.trim().split(/\s+/).length < 5)
    return json({ error: 'short', v: VERSION }, 400);
  if (kind === 'dialog' && !msgs.some(m => m.role === 'user'))
    return json({ error: 'short', v: VERSION }, 400);

  // 2. Daily limit per learner and kind
  const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const day = new Date().toISOString().slice(0, 10);
  const r0 = await fetch(
    `${url}/rest/v1/ai_usage?select=n&user_id=eq.${me.id}&day=eq.${day}&kind=eq.${bucket}`,
    {
      headers: H
    }
  );
  const used = r0.ok ? ((await r0.json())[0]?.n ?? 0) : 0;
  const limit = LIMITS[bucket];
  if (used >= limit) return json({ error: 'limit', limit, left: 0, v: VERSION }, 429);

  // 3. Ask the model
  let messages: { role: string; content: string }[];
  let maxTokens = 2000,
    temperature = 0.2;
  if (kind === 'partner') {
    messages = [{ role: 'system', content: PARTNER(sit, points) }, ...msgs];
    if (!msgs.length) messages.push({ role: 'user', content: '(Beginne das Gespräch mit einem Vorschlag.)' });
    maxTokens = 400;
    temperature = 0.7;
  } else if (kind === 'dialog') {
    const dlg = msgs.map(m => (m.role === 'user' ? 'LEARNER: ' : 'PARTNER: ') + m.content).join('\n');
    messages = [
      { role: 'system', content: DIALOG(lang, sit, points, !!body.voice) },
      { role: 'user', content: `Dialog:\n"""\n${dlg}\n"""` }
    ];
  } else if (kind === 'hoeren') {
    messages = [
      { role: 'system', content: HOEREN(String(body.part || 'ann')) },
      { role: 'user', content: 'Write the 3 tasks now.' }
    ];
    maxTokens = 2500;
    temperature = 0.9;
  } else {
    const speak = kind === 'speak';
    const user =
      `Task: ${sit}\n${speak ? 'Points to cover' : 'Task points'}:\n` +
      (points.length ? points.map((p, i) => `${i + 1}. ${p}`).join('\n') : '(none)') +
      `\n\n${speak ? 'Transcript of what the learner said' : "Learner's letter"}:\n"""\n${text}\n"""`;
    messages = [
      { role: 'system', content: speak ? SPEAK(lang, Number(body.teil) || 1, !!body.voice) : SYSTEM(lang) },
      { role: 'user', content: user }
    ];
  }
  let raw: unknown = null,
    usedModel = '';
  for (const model of MODELS) {
    const ai = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acc}/ai/run/${model}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, max_tokens: maxTokens, temperature })
    });
    const out = await ai.json().catch(() => null);
    if (!ai.ok || !out?.success) {
      console.log(
        VERSION,
        kind,
        model,
        'ai error',
        ai.status,
        JSON.stringify(out?.errors || out).slice(0, 300)
      );
      if (ai.status === 429) return json({ error: 'quota', v: VERSION }, 502);
      continue;
    }
    // Workers AI answers either {response} or an OpenAI-style {choices:[{message:{content}}]}
    const r = out.result || {};
    const text = r.response ?? r.choices?.[0]?.message?.content ?? r.output_text ?? null;
    if (text == null || text === '') continue;
    if (kind !== 'partner' && typeof text === 'string' && !parseJson(text)) {
      console.log(VERSION, kind, model, 'bad json', text.slice(0, 200));
      continue;
    }
    raw = text;
    usedModel = model;
    break;
  }
  if (raw == null) return json({ error: 'ai', v: VERSION }, 502);

  // 4. Shape the answer
  let result: Record<string, unknown>;
  if (kind === 'partner') {
    const reply = String(typeof raw === 'string' ? raw : JSON.stringify(raw))
      .replace(/^\s*(PARTNER|Partner|B)\s*:\s*/, '')
      .trim()
      .slice(0, 400);
    if (!reply) return json({ error: 'ai', v: VERSION }, 502);
    result = { reply };
  } else if (kind === 'hoeren') {
    const res = (typeof raw === 'string' ? parseJson(raw) : raw) as { tasks?: unknown[] } | null;
    const tasks = (res?.tasks || [])
      .map(x => x as { k?: string; text?: string; q?: string; o?: unknown[]; a?: number })
      .filter(
        x =>
          x &&
          x.text &&
          x.q &&
          Array.isArray(x.o) &&
          x.o.length === 3 &&
          x.o.every(o => String(o || '').trim()) &&
          [0, 1, 2].includes(Number(x.a))
      )
      .slice(0, 3)
      .map(x => ({
        k: String(x.k || 'Hören').slice(0, 60),
        text: String(x.text).slice(0, 700),
        q: String(x.q).slice(0, 200),
        o: (x.o as unknown[]).map(o => String(o).slice(0, 120)),
        a: Number(x.a)
      }));
    if (!tasks.length) return json({ error: 'ai', v: VERSION }, 502);
    result = { tasks };
  } else {
    const res = (typeof raw === 'string' ? parseJson(raw) : raw) as {
      points?: unknown[];
      errors?: { wrong?: string; right?: string; why?: string }[];
      better?: string;
      tip?: string;
      level?: string;
      score?: number;
    } | null;
    if (!res) return json({ error: 'ai', v: VERSION }, 502);
    result = {
      points: points.map((_, i) => !!(res.points || [])[i]),
      errors: (res.errors || [])
        .filter(e => e && e.wrong && e.right && e.wrong !== e.right)
        .slice(0, 8)
        .map(e => ({ wrong: String(e.wrong), right: String(e.right), why: String(e.why || '') })),
      better: String(res.better || ''),
      tip: String(res.tip || ''),
      level: String(res.level || ''),
      score: Math.max(0, Math.min(10, Math.round(Number(res.score) || 0)))
    };
  }

  // 5. Count it
  await fetch(`${url}/rest/v1/ai_usage?on_conflict=user_id,day,kind`, {
    method: 'POST',
    headers: { ...H, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ user_id: me.id, day, kind: bucket, n: used + 1 })
  });
  console.log(VERSION, kind, usedModel, me.email, 'used', used + 1);
  return json({ ok: true, ...result, left: limit - used - 1, v: VERSION });
});
