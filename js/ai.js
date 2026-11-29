/*
 * AI check of the exam-level letter in Schreiben practice.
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
function aiCheckWrite() {
  var x = R.q[R.pos].t;
  if (!SB || !ME || !SB.functions || (T.ai && T.ai.busy)) return;
  T.ai = { busy: true };
  render();
  SB.functions
    .invoke('ai-check', { body: { sit: x.sit, points: x.p, text: T.free, lang: S.lang || LANG } })
    .then(
      function (r) {
        var d = r && r.data;
        if (d && d.ok) {
          T.ai = { res: d };
          if (T.chk) T.chk.pts = d.points.slice();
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
function vAi() {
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
      '<div class="aibox"><div class="eyebrow">🤖 ' +
      esc(t('ai.h')) +
      (d.level ? ' · ' + esc(d.level) : '') +
      '</div>';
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
  if (d.better)
    h +=
      '<details class="trans"><summary>' +
      esc(t('ai.better')) +
      '</summary><div class="tx" lang="de" dir="ltr">' +
      esc(d.better).replace(/\n/g, '<br>') +
      '</div></details>';
  h +=
    '<p class="small muted" style="margin:8px 0 0">' +
    esc(t('ai.left', { n: d.left })) +
    ' · ' +
    esc(t('ai.note')) +
    '</p></div>';
  return h;
}
