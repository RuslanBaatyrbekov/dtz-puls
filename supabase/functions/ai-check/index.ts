// Edge Function: checks a learner's Schreiben letter or spoken Sprechen answer with an AI model
// (Cloudflare Workers AI). Called by the app: Schreiben at level "Exam" and every Sprechen task.
// Deploy: Edge Functions → Deploy a new function → name ai-check → paste → Deploy.
// Settings: "Verify JWT with legacy secret" OFF (this function checks the user itself).
// Secrets: CF_ACCOUNT_ID, CF_AI_TOKEN (Cloudflare → Workers AI → Use REST API) and the service key
// (the same as the other functions). Table: ai.sql (daily limit per learner).

const VERSION = 'v3';
const DAILY_LIMIT = 10; // checks per learner per day
const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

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

const SPEAK = (lang: string, teil: number) =>
  `You are a friendly, precise examiner for the oral part of the German exam "Deutsch-Test für Zuwanderer" (DTZ, levels A2–B1).
The text is an automatic speech-to-text transcript of what the learner SAID (part ${teil}: ${
    teil === 1
      ? 'introducing yourself'
      : teil === 2
        ? 'describing a picture and talking about the topic'
        : "planning something together with a partner; only the learner's own turns"
  }).
Ignore punctuation, capital letters and obvious speech-recognition slips; judge grammar, word order, word choice and content.
Rules:
- "points": for EACH listed point (in order) true if the answer covers it, otherwise false. Empty list if no points are given.
- "errors": up to 8 real mistakes. "wrong" = the exact wrong part, "right" = the corrected German, "why" = a very short explanation in ${lang}.
- "better": an improved version of the learner's answer in simple spoken B1 German, keeping the learner's ideas.
- "tip": one short, concrete tip in ${lang} (e.g. what to add or which phrase to use).
- "score": 0–10 as a DTZ examiner would give.
- "level": "B1", "A2" or "below A2".
Answer with JSON only, no other text:
{"score":0,"points":[true,false],"errors":[{"wrong":"","right":"","why":""}],"better":"","tip":"","level":""}`;

const SYSTEM = (lang: string) =>
  `You are a friendly, precise examiner for the German exam "Deutsch-Test für Zuwanderer" (DTZ, levels A2–B1).
A learner wrote a short letter or e-mail for the writing task. Check it like an examiner and help the learner improve.
Rules:
- "points": for EACH task point (in the given order) true if the letter really covers it, otherwise false.
- "errors": up to 8 real mistakes (grammar, word order, spelling, wrong word, missing greeting/closing).
  "wrong" = the exact wrong part from the letter, "right" = the corrected German, "why" = a very short explanation in ${lang}.
  Do not invent mistakes; ignore style that is acceptable at B1.
- "better": the whole letter corrected, in simple B1 German, keeping the learner's ideas.
- "tip": one short, concrete tip in ${lang}.
- "score": 0–10 as a DTZ examiner would give.
- "level": "B1", "A2" or "below A2" for this letter.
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

  let body: { kind?: string; teil?: number; sit?: string; points?: string[]; text?: string; lang?: string } =
    {};
  try {
    body = await req.json();
  } catch {
    return json({ error: 'body' }, 400);
  }
  const text = String(body.text || '').slice(0, 2000);
  const points = (Array.isArray(body.points) ? body.points : [])
    .slice(0, 8)
    .map(p => String(p).slice(0, 200));
  const sit = String(body.sit || '').slice(0, 600);
  const lang = LANG[String(body.lang || '')] || 'English';
  if (text.trim().split(/\s+/).length < 5) return json({ error: 'short', v: VERSION }, 400);

  // 2. Daily limit per learner
  const H = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const day = new Date().toISOString().slice(0, 10);
  const r0 = await fetch(`${url}/rest/v1/ai_usage?select=n&user_id=eq.${me.id}&day=eq.${day}`, {
    headers: H
  });
  const used = r0.ok ? ((await r0.json())[0]?.n ?? 0) : 0;
  if (used >= DAILY_LIMIT) return json({ error: 'limit', limit: DAILY_LIMIT, left: 0, v: VERSION }, 429);

  // 3. Ask the model
  const speak = body.kind === 'speak';
  const user =
    `Task: ${sit}\n${speak ? 'Points to cover' : 'Task points'}:\n` +
    (points.length ? points.map((p, i) => `${i + 1}. ${p}`).join('\n') : '(none)') +
    `\n\n${speak ? 'Transcript of what the learner said' : "Learner's letter"}:\n\"\"\"\n${text}\n\"\"\"`;
  const ai = await fetch(`https://api.cloudflare.com/client/v4/accounts/${acc}/ai/run/${MODEL}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [
        { role: 'system', content: speak ? SPEAK(lang, Number(body.teil) || 1) : SYSTEM(lang) },
        { role: 'user', content: user }
      ],
      max_tokens: 1200,
      temperature: 0.2
    })
  });
  const out = await ai.json().catch(() => null);
  if (!ai.ok || !out?.success) {
    console.log(VERSION, 'ai error', ai.status, JSON.stringify(out?.errors || out).slice(0, 300));
    return json({ error: ai.status === 429 ? 'quota' : 'ai', v: VERSION }, 502);
  }
  const raw = out.result?.response;
  const res = (typeof raw === 'string' ? parseJson(raw) : raw) as {
    points?: unknown[];
    errors?: { wrong?: string; right?: string; why?: string }[];
    better?: string;
    tip?: string;
    level?: string;
    score?: number;
  } | null;
  if (!res) return json({ error: 'ai', v: VERSION }, 502);

  // 4. Count it
  await fetch(`${url}/rest/v1/ai_usage?on_conflict=user_id,day`, {
    method: 'POST',
    headers: { ...H, Prefer: 'resolution=merge-duplicates' },
    body: JSON.stringify({ user_id: me.id, day, n: used + 1 })
  });
  console.log(VERSION, me.email, 'used', used + 1);

  return json({
    ok: true,
    points: points.map((_, i) => !!(res.points || [])[i]),
    errors: (res.errors || [])
      .filter(e => e && e.wrong && e.right && e.wrong !== e.right)
      .slice(0, 8)
      .map(e => ({ wrong: String(e.wrong), right: String(e.right), why: String(e.why || '') })),
    better: String(res.better || ''),
    tip: String(res.tip || ''),
    level: String(res.level || ''),
    score: Math.max(0, Math.min(10, Math.round(Number(res.score) || 0))),
    left: DAILY_LIMIT - used - 1,
    v: VERSION
  });
});
