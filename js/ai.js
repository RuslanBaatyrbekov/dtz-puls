/*
 * AI check of the exam-level letter in Schreiben practice and of spoken answers in Sprechen.
 * Edge Function ai-check sends the letter to Cloudflare Workers AI and answers with
 * covered points, mistakes with corrections, a corrected letter and a tip in the learner's language.
 */
function aiErrCode(r) {
  /* non-2xx answers arrive as r.error with the response in r.error.context */
  var res = r && r.error && r.error.context;
  if (res && typeof res.json === 'function')
    return res.json().then(
      function (d) {
        return (d && d.error) || 'ai';
      },
      function () {
        return 'ai';
      }
    );
  return Promise.resolve(r && r.error ? 'ai' : 'ai');
}
function aiCheck() {
  var x = R.q[R.pos].t,
    speak = x.t === 'speak',
    dialog = speak && x.teil === 3,
    text = speak ? T.said : T.free;
  if (dialog)
    text = (T.dlg || [])
      .filter(function (m) {
        return m.role === 'user';
      })
      .map(function (m) {
        return m.content;
      })
      .join(' ');
  if (!SB || !ME || !SB.functions || (T.ai && T.ai.busy)) return;
  if (!text || text.trim().split(/\s+/).length < (dialog ? 2 : 5))
    return toast(t(dialog ? 'ai.dlgfirst' : 'toast.empty'));
  recStop();
  T.ai = { busy: true };
  render();
  var body = dialog
    ? { kind: 'dialog', sit: x.q, points: x.pts || [], msgs: T.dlg, voice: !!T.voice, lang: S.lang || LANG }
    : speak
      ? {
          kind: 'speak',
          voice: !!T.voice,
          teil: x.teil,
          sit: x.q,
          points: x.pts || [],
          text: text,
          lang: S.lang || LANG
        }
      : { kind: 'write', sit: x.sit, points: x.p, text: text, lang: S.lang || LANG };
  SB.functions.invoke('ai-check', { body: body }).then(
    function (r) {
      var d = r && r.data;
      if (d && d.ok) {
        T.ai = { res: d };
        if (!speak && T.chk) T.chk.pts = d.points.slice();
        render();
        return;
      }
      return aiErrCode(r).then(function (code) {
        T.ai = { err: code };
        render();
      });
    },
    function () {
      T.ai = { err: 'ai' };
      render();
    }
  );
}

/* Sprechen: the browser turns speech into text (Chrome, Edge, Safari); the learner can fix it before the check. */
var REC = null;
function recApi() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}
function recStop() {
  if (REC)
    try {
      REC.stop();
    } catch (e) {}
}
function recToggle() {
  if (REC) return recStop();
  var C = recApi();
  if (!C) return;
  try {
    stopSay();
  } catch (e) {}
  var r = new C(),
    base = T.said ? T.said.replace(/\s+$/, '') + ' ' : '';
  r.lang = 'de-DE';
  r.continuous = true;
  r.interimResults = true;
  r.onresult = function (e) {
    var txt = '';
    for (var i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript + ' ';
    T.said = (base + txt).replace(/\s+/g, ' ').trim();
    T.voice = true; // speech recognition was used: the check forgives its slips
    var ta = document.getElementById('said');
    if (ta) ta.value = T.said;
  };
  r.onerror = function (e) {
    T.recErr = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'mic' : '';
  };
  r.onend = function () {
    REC = null;
    render();
  };
  T.recErr = '';
  REC = r;
  try {
    r.start();
  } catch (e) {
    REC = null;
  }
  render();
}
function vSpeakAi(x) {
  if (x.teil === 3) return vDialog(x);
  var h = '<div class="aibox"><div class="eyebrow">🎤 ' + esc(t('ai.sayh')) + '</div>';
  if (recApi())
    h +=
      '<div class="row"><button class="btn small' +
      (REC ? ' recon' : '') +
      '" data-a="rec" aria-pressed="' +
      !!REC +
      '">' +
      (REC ? '⏹ ' + esc(t('ai.stop')) : '🎤 ' + esc(t('ai.rec'))) +
      '</button></div>';
  else h += '<p class="small muted">' + esc(t('ai.norec')) + '</p>';
  if (T.recErr === 'mic') h += '<p class="small" role="status">' + esc(t('ai.micerr')) + '</p>';
  h +=
    '<textarea id="said" class="txt wfree" lang="de" dir="ltr" rows="4" spellcheck="false" placeholder="' +
    esc(t('ai.saidph')) +
    '" aria-label="' +
    esc(t('ai.sayh')) +
    '">' +
    esc(T.said || '') +
    '</textarea>';
  /* one box: speak, fix the text, check */
  return h + vAi(x) + '</div>';
}
function vAi(x) {
  var a = T.ai;
  if (!a)
    return (
      '<div class="aibox"><button class="btn aibtn" data-a="aicheck">🤖 ' +
      esc(t('ai.btn')) +
      '</button><p class="small muted" style="margin:6px 0 0">' +
      esc(t('ai.note')) +
      '</p></div>'
    );
  if (a.busy)
    return '<div class="aibox"><p class="small" role="status">⏳ ' + esc(t('ai.wait')) + '</p></div>';
  if (a.err)
    return (
      '<div class="aibox"><p class="small" role="status">' +
      esc(a.err === 'limit' ? t('ai.limit') : t('ai.err')) +
      '</p>' +
      (a.err === 'limit'
        ? ''
        : '<button class="btn small ghost" data-a="aicheck">↻ ' + esc(t('ai.btn')) + '</button>') +
      '</div>'
    );
  var d = a.res,
    h =
      '<div class="aibox"><div class="aihead"><span class="eyebrow">🤖 ' +
      esc(t('ai.h')) +
      '</span><span class="aiscore num">' +
      (d.score != null ? esc(d.score) + '/10' : '') +
      (d.level ? ' · ' + esc(d.level) : '') +
      '</span></div>';
  /* Sprechen: which of the task's points the answer covered */
  if (x && x.t === 'speak' && x.pts && x.pts.length)
    h +=
      '<ul class="wchk">' +
      x.pts
        .map(function (p, i) {
          var ok = !!d.points[i];
          return (
            '<li class="' +
            (ok ? 'good' : 'bad') +
            '">' +
            (ok ? '✓ ' : '✗ ') +
            '<span lang="de">' +
            esc(p) +
            '</span></li>'
          );
        })
        .join('') +
      '</ul>';
  h += d.errors.length
    ? '<ul class="aierr">' +
      d.errors
        .map(function (e) {
          return (
            '<li><span class="wrong" lang="de" dir="ltr">' +
            esc(e.wrong) +
            '</span> → <b class="right" lang="de" dir="ltr">' +
            esc(e.right) +
            '</b>' +
            (e.why ? '<div class="small muted" dir="auto">' + esc(e.why) + '</div>' : '') +
            '</li>'
          );
        })
        .join('') +
      '</ul>'
    : '<p>✓ ' + esc(t('ai.noerr')) + '</p>';
  if (d.tip) h += '<p class="small" dir="auto"><b>' + esc(t('ai.tip')) + ':</b> ' + esc(d.tip) + '</p>';
  /* improved version shown openly, with a listen button (as in the exam trainer) */
  if (d.better)
    h +=
      '<div class="eyebrow" style="margin-top:10px">' +
      esc(t(x && x.t === 'speak' ? 'ai.betters' : 'ai.better')) +
      '</div><div class="tx" lang="de" dir="ltr">' +
      esc(d.better).replace(/\n/g, '<br>') +
      '</div><div>' +
      sayBtn(d.better, t('btn.listen')) +
      '</div>';
  h +=
    '<p class="small muted" style="margin:8px 0 0">' +
    esc(t('ai.left', { n: d.left })) +
    ' · ' +
    esc(t('ai.note')) +
    '</p></div>';
  return h;
}

/* Sprechen Teil 3: a dialog with an AI partner who speaks its turns aloud; at the end the learner's turns are evaluated. */
function aiPartner() {
  var x = R.q[R.pos].t;
  if (!SB || !ME || !SB.functions) return;
  T.dbusy = true;
  T.derr = '';
  render();
  SB.functions
    .invoke('ai-check', {
      body: { kind: 'partner', sit: x.q, points: x.pts || [], msgs: T.dlg, lang: S.lang || LANG }
    })
    .then(
      function (r) {
        var d = r && r.data;
        T.dbusy = false;
        if (d && d.ok && d.reply) {
          T.dlg.push({ role: 'assistant', content: d.reply });
          render();
          try {
            say(document.createElement('i'), d.reply, 1);
          } catch (e) {}
          return;
        }
        return aiErrCode(r).then(function (code) {
          T.derr = code;
          render();
        });
      },
      function () {
        T.dbusy = false;
        T.derr = 'ai';
        render();
      }
    );
}
function dlgStart() {
  T.dlg = [];
  aiPartner();
}
function dlgSend() {
  var txt = (T.said || '').trim();
  if (!txt) return toast(t('toast.empty'));
  recStop();
  if (!T.dlg) T.dlg = [];
  T.dlg.push({ role: 'user', content: txt });
  T.said = '';
  T.ai = null;
  aiPartner();
}
function vDialog(x) {
  var d = T.dlg || [],
    h = '<div class="aibox"><div class="eyebrow">🤝 ' + esc(t('ai.dlgh')) + '</div>';
  if (!d.length && !T.dbusy)
    return (
      h +
      '<p class="small muted" style="margin:4px 0 8px">' +
      esc(t('ai.dlghow')) +
      '</p><button class="btn aibtn" data-a="dstart">▶ ' +
      esc(t('ai.dlgstart')) +
      '</button>' +
      (T.derr
        ? '<p class="small" role="status">' + esc(T.derr === 'limit' ? t('ai.limit') : t('ai.err')) + '</p>'
        : '') +
      '</div>'
    );
  h +=
    '<div class="chat" aria-live="polite">' +
    d
      .map(function (m) {
        var me = m.role === 'user';
        return (
          '<div class="msg ' +
          (me ? 'me' : 'pt') +
          '"><span class="who">' +
          esc(me ? t('ai.me') : t('ai.partner')) +
          '</span><span lang="de" dir="ltr">' +
          esc(m.content) +
          '</span>' +
          (me ? '' : ' ' + sayBtn(m.content, '🔊')) +
          '</div>'
        );
      })
      .join('') +
    (T.dbusy
      ? '<div class="msg pt"><span class="small muted">⏳ ' + esc(t('ai.thinking')) + '</span></div>'
      : '') +
    '</div>';
  if (T.derr)
    h += '<p class="small" role="status">' + esc(T.derr === 'limit' ? t('ai.limit') : t('ai.err')) + '</p>';
  if (recApi())
    h +=
      '<div class="row"><button class="btn small' +
      (REC ? ' recon' : '') +
      '" data-a="rec" aria-pressed="' +
      !!REC +
      '">' +
      (REC ? '⏹ ' + esc(t('ai.stop')) : '🎤 ' + esc(t('ai.rec'))) +
      '</button></div>';
  else h += '<p class="small muted">' + esc(t('ai.norec')) + '</p>';
  if (T.recErr === 'mic') h += '<p class="small" role="status">' + esc(t('ai.micerr')) + '</p>';
  h +=
    '<textarea id="said" class="txt wfree" lang="de" dir="ltr" rows="3" spellcheck="false" placeholder="' +
    esc(t('ai.saidph')) +
    '" aria-label="' +
    esc(t('ai.me')) +
    '">' +
    esc(T.said || '') +
    '</textarea><div class="row" style="margin-top:6px"><button class="btn small" data-a="dsend"' +
    (T.dbusy ? ' disabled' : '') +
    '>➤ ' +
    esc(t('ai.send')) +
    '</button>' +
    (d.some(function (m) {
      return m.role === 'user';
    })
      ? '<button class="btn small aibtn" data-a="aicheck"' +
        (T.dbusy ? ' disabled' : '') +
        '>🤖 ' +
        esc(t('ai.dlgeval')) +
        '</button>'
      : '') +
    '<button class="btn small ghost" data-a="dstart">↺ ' +
    esc(t('ai.dlgnew')) +
    '</button></div>';
  return h + (T.ai ? vAi(x) : '') + '</div>';
}

/* Hören: three new listening tasks written by the AI for the chosen part */
var AIH_BUSY = '';
function aiHoerenRow() {
  if (!ME) return '';
  return (
    '<div class="secparts aihrow"><span class="small" style="font-weight:700;color:#7c5cff">🤖 ' +
    esc(t('ai.hnew')) +
    '</span>' +
    ['ann', 'phone', 'radio', 'talk']
      .map(function (p) {
        return (
          '<button class="chip aichip" data-a="aihoer" data-v="' +
          p +
          '"' +
          (AIH_BUSY ? ' disabled' : '') +
          '>' +
          (AIH_BUSY === p ? '⏳ ' : '') +
          esc(t('part.' + p)) +
          '</button>'
        );
      })
      .join('') +
    '</div>'
  );
}
/* same idea as the course build: which hint fits the task (key words heard, trap, or paraphrase) */
function aiHeard(opt, text) {
  var stop =
      ' im in am an der die das den dem des ein eine einen einem einer mit um zu zum zur für von vom bei auf aus nach ab bis und oder es er sie man uhr ',
    ws = (opt.toLowerCase().match(/[a-zäöüß0-9]+/g) || []).filter(function (w) {
      return stop.indexOf(' ' + w + ' ') < 0;
    }),
    tx = text.toLowerCase();
  return (
    ws.length > 0 &&
    ws.every(function (w) {
      return tx.indexOf(w.length > 4 ? w.slice(0, Math.max(4, w.length - 2)) : w) >= 0;
    })
  );
}
function aiHoeren(part) {
  if (!SB || !ME || !SB.functions || AIH_BUSY) return;
  AIH_BUSY = part;
  render();
  SB.functions.invoke('ai-check', { body: { kind: 'hoeren', part: part, lang: S.lang || LANG } }).then(
    function (r) {
      var d = r && r.data;
      AIH_BUSY = '';
      if (d && d.ok && d.tasks && d.tasks.length) {
        delete S.seen._ai;
        delete S.missed._ai;
        var tasks = d.tasks.map(function (x, i) {
          var trap = x.o.some(function (o, j) {
              return j !== x.a && aiHeard(o, x.text);
            }),
            key = aiHeard(x.o[x.a], x.text);
          return {
            id: 'ai' + i,
            _k: '_ai',
            _s: 'hoeren',
            t: 'listen',
            k: x.k,
            text: x.text,
            q: x.q,
            o: x.o,
            a: x.a,
            r: [trap ? 'hoer_trap' : key ? 'hoer_key' : 'hoer_para'],
            ai: 1
          };
        });
        startRun(
          {
            id: 'prac-hoeren-ai',
            title: t('sec.hoeren') + ' · 🤖 ' + t('part.' + part),
            kind: 'practice',
            sec: 'hoeren',
            part: part
          },
          tasks.map(function (x) {
            return { k: 'task', t: x, first: true };
          }),
          false
        );
        return;
      }
      render();
      return aiErrCode(r).then(function (code) {
        toast(code === 'limit' ? t('ai.limit') : t('ai.err'));
      });
    },
    function () {
      AIH_BUSY = '';
      render();
      toast(t('ai.err'));
    }
  );
}
