/*
 * Sprechen Teil 2 pictures on slow connections: a blurred preview (js/pics.js) fills the frame at once
 * with a "loading" label, the full picture fades in when it arrives, and the next pictures of the
 * run are fetched in the background.
 */
var PIC_OK = {};
function picHtml(x) {
  var m = (typeof PICS !== 'undefined' && PICS[x.img]) || null,
    ok = PIC_OK[x.img],
    st = 'aspect-ratio:' + (m ? m.w + '/' + m.h : '4/3') + (m ? ';background-image:url(' + m.p + ')' : '');
  setTimeout(picPreload, 0);
  return (
    '<div class="bildbox' +
    (ok ? ' ok' : '') +
    '" style="' +
    st +
    '"><img class="bild" src="' +
    esc(x.img) +
    '" alt="' +
    esc(x.alt || '') +
    '" decoding="async"><span class="bildload" aria-hidden="true">' +
    esc(t('pic.load')) +
    '</span><button class="bildretry btn small" data-a="picretry">↻ ' +
    esc(t('pic.retry')) +
    '</button></div>'
  );
}
/* fetch the pictures of the next tasks in this run while the learner is busy */
function picPreload() {
  if (!R || !R.q) return;
  for (var i = R.pos + 1, n = 0; i < R.q.length && n < 3; i++) {
    var x = R.q[i].t;
    if (x && x.img && !PIC_OK[x.img]) {
      n++;
      (function (src) {
        var im = new Image();
        im.onload = function () {
          PIC_OK[src] = 1;
        };
        im.src = src;
      })(x.img);
    }
  }
}
document.addEventListener(
  'load',
  function (e) {
    var el = e.target;
    if (el && el.classList && el.classList.contains('bild') && el.parentNode) {
      PIC_OK[el.getAttribute('src')] = 1;
      el.parentNode.classList.add('ok');
      el.parentNode.classList.remove('err');
    }
  },
  true
);
document.addEventListener(
  'error',
  function (e) {
    var el = e.target;
    if (el && el.classList && el.classList.contains('bild') && el.parentNode)
      el.parentNode.classList.add('err');
  },
  true
);
function picRetry(btn) {
  var box = btn.parentNode,
    im = box && box.querySelector('img');
  if (!im) return;
  box.classList.remove('err');
  var src = im.getAttribute('src').split('?')[0];
  im.src = src + '?r=' + Date.now();
}
