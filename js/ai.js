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
    text = speak ? T.said : T.free;
  if (!SB || !ME || !SB.functions || (T.ai && T.ai.busy)) return;
  if (!text || text.trim().split(/\s+/).length < 5) return toast(t('toast.empty'));
  recStop();
  T.ai = { busy: true };
  render();
  var body = speak
    ? { kind: 'speak', teil: x.teil, sit: x.q, points: x.pts || [], text: text, lang: S.lang || LANG }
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
    '</textarea></div>';
  return h + vAi(x);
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
