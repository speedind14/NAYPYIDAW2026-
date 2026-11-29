// Episode Maker — cuts one long video into N-minute episodes WITHOUT re-encoding (ffmpeg "-c copy"), inside the browser.
// Uses ffmpeg.wasm (single-thread core, no special server headers needed). The input is mounted with WORKERFS, so a
// 9-hour file is read lazily from disk and is NOT loaded into memory; only one finished episode is in memory at a time.
//
// Engine lookup order (same idea as nara.js):
//   1. your own site:  ffmpeg/ffmpeg.js, ffmpeg/814.ffmpeg.js, ffmpeg/ffmpeg-core.js, ffmpeg/ffmpeg-core.wasm
//   2. jsDelivr CDN (automatic fallback, nothing to upload)
//   Custom location:  localStorage.setItem('neoyangon_ffmpeg_base', 'https://your-host/ffmpeg/')
(function () {
  'use strict';
  const root = document.getElementById('episodeView');
  if (!root) return;

  const FF_VER = '0.12.10', UTIL_VER = '0.12.1', CORE_VER = '0.12.6';
  const PRESETS = [2, 3, 5, 6, 7, 8, 9, 10];
  const $ = s => root.querySelector(s);
  const msg = e => String((e && e.message) || e);
  const pad = (n, w) => String(n).padStart(w, '0');
  const clock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + pad(m, 2) : m) + ':' + pad(s % 60, 2); };
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };

  // ---------- page ----------
  root.innerHTML = `
  <style>
    #episodeView .ep-wrap{max-width:720px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
    #episodeView .ep-card{padding:16px;display:flex;flex-direction:column;gap:12px}
    #episodeView .ep-card h3{font-size:12px;letter-spacing:.14em;color:var(--mute);font-weight:700;text-transform:uppercase}
    #episodeView video{width:100%;max-height:300px;border-radius:16px;background:#000}
    #episodeView .ep-drop{border:2px dashed var(--tline);border-radius:16px;padding:26px 12px;text-align:center;color:var(--mute);cursor:pointer;background:var(--tint)}
    #episodeView .ep-drop i{font-size:26px;color:var(--b1);display:block;margin-bottom:6px}
    #episodeView label.ep-l{display:flex;flex-direction:column;gap:5px;font-size:12.5px;color:var(--mute);font-weight:600}
    #episodeView .ep-chips{display:flex;flex-wrap:wrap;gap:8px}
    #episodeView .ep-chip{min-height:38px!important;padding:0 16px;border-radius:999px!important;background:var(--tint)!important;color:var(--ink)!important;border:1px solid var(--line)!important;box-shadow:none!important}
    #episodeView .ep-chip.on{background:var(--grad)!important;color:#fff!important;border:0!important}
    #episodeView .ep-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    #episodeView .ep-info{font-size:13px;color:var(--mute);line-height:1.6}
    #episodeView .ep-info b{color:var(--ink)}
    #episodeView .ep-bar{height:8px;border-radius:99px;background:var(--tint2);overflow:hidden}
    #episodeView .ep-bar i{display:block;height:100%;width:0;background:var(--grad);transition:width .25s}
    #episodeView .ep-list{max-height:260px;overflow:auto;display:flex;flex-direction:column;gap:6px;font-size:13px}
    #episodeView .ep-item{display:flex;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:12px;background:var(--tint)}
    #episodeView .ep-item.ok em{color:#16a34a}#episodeView .ep-item.err em{color:#dc2626}#episodeView .ep-item em{font-style:normal;font-weight:600}
    #episodeView .ep-note{font-size:12.5px;color:var(--mute);text-align:center}
    #episodeView .ep-chk{display:flex;gap:8px;align-items:center;font-size:13px;color:var(--ink)}
  </style>
  <main class="relative z-20 w-full mx-auto flex-grow"><div class="ep-wrap">
    <div class="holo-glass ep-card">
      <h3><i class="fa-solid fa-film"></i> Video</h3>
      <div id="epDrop" class="ep-drop" tabindex="0"><i class="fa-solid fa-circle-plus"></i><b>Video ရွေးရန် (နှိပ်ပါ)</b><div style="font-size:12.5px;margin-top:4px">MP4 / MOV / MKV / WEBM · ၉ နာရီလောက် ရှည်တာလည်း ရပါတယ်</div></div>
      <input id="epFile" type="file" accept="video/*,.mkv,.mp4,.mov,.m4v,.webm" hidden>
      <div id="epPreview" hidden>
        <video id="epVideo" controls playsinline preload="metadata"></video>
        <div class="ep-info" style="margin-top:8px"><b id="epName"></b><br>ကြာချိန် <b id="epDur">-</b> · <span id="epSize"></span></div>
        <button id="epChange" type="button" style="margin-top:8px;align-self:flex-end">Change video</button>
      </div>
    </div>

    <div class="holo-glass ep-card">
      <h3><i class="fa-solid fa-scissors"></i> Split</h3>
      <label class="ep-l">Title (ဖိုင်နာမည်)<input id="epTitle" type="text" class="w-full p-2.5" placeholder="ဥပမာ - MyMovie"></label>
      <label class="ep-l">Minutes (အပိုင်းတစ်ခုကြာချိန်)<input id="epMin" type="number" class="w-full p-2.5" value="5" min="1" max="120" step="1" inputmode="numeric"></label>
      <div class="ep-chips" id="epChips">${PRESETS.map(m => `<button type="button" class="ep-chip${m === 5 ? ' on' : ''}" data-m="${m}">${m} မိနစ်</button>`).join('')}</div>
      <div class="ep-row">
        <label class="ep-l">စတင်မည့် အပိုင်း (EP)<input id="epFrom" type="number" class="w-full p-2.5" value="1" min="1" step="1" inputmode="numeric"></label>
        <label class="ep-l">ဆုံးမည့် အပိုင်း (အားလုံးဆို ဗလာ)<input id="epTo" type="number" class="w-full p-2.5" placeholder="အားလုံး" min="1" step="1" inputmode="numeric"></label>
      </div>
      <label class="ep-chk"><input id="epAuto" type="checkbox" checked> တစ်ပိုင်းပြီးတိုင်း အလိုအလျောက် ဒေါင်းလုဒ်လုပ်မည်</label>
      <div id="epPlan" class="ep-info">Video ရွေးပါ။</div>
    </div>

    <div class="holo-glass ep-card">
      <div style="display:flex;gap:10px">
        <button id="epGo" type="button" disabled style="flex:1;font-size:16px"><i class="fa-solid fa-scissors"></i> Cutter</button>
        <button id="epStop" type="button" disabled style="min-width:90px"><i class="fa-solid fa-stop"></i> STOP</button>
      </div>
      <div class="ep-note">Splits without re-encoding. (Keyframe နား ဖြတ်သောကြောင့် အပိုင်းတိုင်း ± စက္ကန့်အနည်းငယ် ကွာနိုင်)</div>
      <div id="epProg" hidden><div class="ep-bar"><i id="epBar"></i></div><div id="epStatus" class="ep-info" style="margin-top:6px"></div></div>
      <div id="epList" class="ep-list"></div>
    </div>
  </div></main>`;

  // ---------- state ----------
  let file = null, dur = 0, objUrl = '', running = false, stopFlag = false;
  let ff = null, ffLoading = null, mounted = false;

  const minutes = () => Math.max(1, Math.min(120, Math.floor(Number($('#epMin').value) || 0)));
  const plan = () => {
    if (!dur) return [];
    const len = minutes() * 60, out = []; let t = 0;
    while (t < dur - 0.5) { out.push([t, Math.min(len, dur - t)]); t += len; }
    if (out.length > 1 && out[out.length - 1][1] < 2) { const l = out.pop(); out[out.length - 1][1] += l[1]; } // tiny tail joins the previous episode
    return out;
  };
  function refresh() {
    const p = plan(), from = Math.max(1, Math.floor(Number($('#epFrom').value) || 1)), toRaw = Math.floor(Number($('#epTo').value) || 0);
    const to = toRaw ? Math.min(toRaw, p.length) : p.length, n = Math.max(0, to - from + 1);
    $('#epChips').querySelectorAll('.ep-chip').forEach(b => b.classList.toggle('on', Number(b.dataset.m) === Number($('#epMin').value)));
    $('#epPlan').innerHTML = dur ? `ကြာချိန် <b>${clock(dur)}</b> ÷ <b>${minutes()} မိနစ်</b> = စုစုပေါင်း <b>${p.length} အပိုင်း</b>${n !== p.length ? ` · အခု ဖြတ်မည့်ဟာ <b>EP${pad(from, 2)} – EP${pad(to, 2)}</b> (${n} ခု)` : ''}` : 'Video ရွေးပါ။';
    $('#epGo').disabled = running || !file || !n;
  }

  // ---------- file ----------
  const setFile = f => {
    if (!f) return;
    if (objUrl) URL.revokeObjectURL(objUrl);
    file = f; dur = 0; mounted = false; $('#epList').innerHTML = ''; $('#epProg').hidden = true;
    objUrl = URL.createObjectURL(f);
    const v = $('#epVideo'); v.src = objUrl;
    $('#epDrop').hidden = true; $('#epPreview').hidden = false;
    $('#epName').textContent = f.name; $('#epSize').textContent = (f.size / 1073741824 >= 1 ? (f.size / 1073741824).toFixed(2) + ' GB' : (f.size / 1048576).toFixed(0) + ' MB');
    $('#epDur').textContent = '...';
    if (!$('#epTitle').value.trim()) $('#epTitle').value = f.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60);
    v.onloadedmetadata = () => { dur = isFinite(v.duration) ? v.duration : 0; $('#epDur').textContent = dur ? clock(dur) : 'မသိ'; if (!dur) $('#epPlan').textContent = 'ဒီ video ရဲ့ ကြာချိန် မဖတ်နိုင်ပါ (format မထောက်ပံ့)'; refresh(); };
    v.onerror = () => { $('#epDur').textContent = 'မဖတ်နိုင်'; $('#epPlan').textContent = 'Browser က ဒီ video ကို မဖွင့်နိုင်ပါ (codec မထောက်ပံ့)။ MP4 (H.264) နဲ့ စမ်းပါ။'; };
    refresh();
  };
  $('#epDrop').addEventListener('click', () => $('#epFile').click());
  $('#epDrop').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') $('#epFile').click(); });
  $('#epChange').addEventListener('click', () => { if (!running) $('#epFile').click(); });
  $('#epFile').addEventListener('change', e => { setFile(e.target.files[0]); e.target.value = ''; });
  $('#epChips').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) { $('#epMin').value = b.dataset.m; refresh(); } });
  ['#epMin', '#epFrom', '#epTo'].forEach(s => $(s).addEventListener('input', refresh));

  // ---------- ffmpeg.wasm loading ----------
  // fetch first, then run as a blob script: a missing file (e.g. no ffmpeg/ folder on your site) throws quietly
  // and the next source is tried, instead of showing the red "LOAD FAIL" banner.
  const loadScript = async src => {
    const r = await fetch(src); if (!r.ok) throw new Error('HTTP ' + r.status);
    const u = URL.createObjectURL(new Blob([await r.text()], { type: 'text/javascript' }));
    try { await new Promise((ok, no) => { const s = document.createElement('script'); s.src = u; s.onload = ok; s.onerror = () => no(new Error('script error: ' + src)); document.head.appendChild(s); }); }
    finally { setTimeout(() => URL.revokeObjectURL(u), 5000); }
  };
  const blobOf = async (url, type) => { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url); return URL.createObjectURL(new Blob([await r.arrayBuffer()], { type })); };
  function sources() {
    const list = [], custom = lsGet('neoyangon_ffmpeg_base');
    const mk = (name, ffBase, utilJs, coreBase) => list.push({ name, ffBase, utilJs, coreBase });
    if (custom) { const b = custom.endsWith('/') ? custom : custom + '/'; mk('custom', b, b + 'util.js', b); }
    const lb = new URL('ffmpeg/', document.baseURI).href; mk('website ffmpeg/', lb, lb + 'util.js', lb);
    ['cdn', 'fastly', 'gcore'].forEach(h => {
      const j = 'https://' + h + '.jsdelivr.net/npm/';
      mk('CDN ' + h, j + '@ffmpeg/ffmpeg@' + FF_VER + '/dist/umd/', j + '@ffmpeg/util@' + UTIL_VER + '/dist/umd/index.js', j + '@ffmpeg/core@' + CORE_VER + '/dist/umd/');
    });
    return list;
  }
  function getFF(say) {
    if (ff) return Promise.resolve(ff);
    if (ffLoading) return ffLoading;
    ffLoading = (async () => {
      const errs = [];
      for (const s of sources()) {
        try {
          say('FFmpeg engine ရှာနေသည်... (' + s.name + ')');
          if (!window.FFmpegWASM) await loadScript(s.ffBase + 'ffmpeg.js');
          const { FFmpeg } = window.FFmpegWASM, inst = new FFmpeg();
          say('FFmpeg ဖိုင် ဒေါင်းနေသည်... (~30 MB၊ တစ်ခါပဲ)');
          const [classWorkerURL, coreURL, wasmURL] = await Promise.all([
            blobOf(s.ffBase + '814.ffmpeg.js', 'text/javascript'),
            blobOf(s.coreBase + 'ffmpeg-core.js', 'text/javascript'),
            blobOf(s.coreBase + 'ffmpeg-core.wasm', 'application/wasm')
          ]);
          await inst.load({ classWorkerURL, coreURL, wasmURL });
          ff = inst; mounted = false;
          return ff;
        } catch (e) { errs.push(s.name + ' → ' + msg(e)); }
      }
      throw new Error('FFmpeg engine မရပါ။ အင်တာနက်စစ်ပါ၊ သို့မဟုတ် ffmpeg/ folder ကို website ထဲ ထည့်ပါ။\n' + errs.join('\n'));
    })().finally(() => { ffLoading = null; });
    return ffLoading;
  }

  // ---------- cutting ----------
  const save = (blob, name) => { const u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = name; a.style.display = 'none'; document.body.appendChild(a); a.click(); setTimeout(() => { a.remove(); URL.revokeObjectURL(u); }, 60000); };
  const addRow = (id, text) => { const d = document.createElement('div'); d.className = 'ep-item'; d.id = id; d.innerHTML = `<span>${esc(text)}</span><em>...</em>`; $('#epList').appendChild(d); $('#epList').scrollTop = 1e9; return d; };
  const rowState = (d, cls, t) => { d.className = 'ep-item ' + cls; d.querySelector('em').textContent = t; };

  async function run() {
    if (running || !file || !dur) return;
    running = true; stopFlag = false; refresh(); $('#epStop').disabled = false; $('#epList').innerHTML = ''; $('#epProg').hidden = false;
    const say = t => { $('#epStatus').textContent = t; };
    const p = plan(), from = Math.max(1, Math.floor(Number($('#epFrom').value) || 1)), toRaw = Math.floor(Number($('#epTo').value) || 0), to = toRaw ? Math.min(toRaw, p.length) : p.length;
    const title = ($('#epTitle').value.trim() || 'Episode').replace(/[\\/:*?"<>|]+/g, '_'), auto = $('#epAuto').checked;
    const m = file.name.match(/\.([A-Za-z0-9]+)$/), inExt = m ? m[1].toLowerCase() : 'mp4';
    const ext = ['mp4', 'mov', 'm4v'].includes(inExt) ? 'mp4' : (inExt === 'webm' ? 'webm' : 'mkv');
    const mime = ext === 'mp4' ? 'video/mp4' : ext === 'webm' ? 'video/webm' : 'video/x-matroska';
    let okCount = 0;
    try {
      const f = await getFF(say);
      if (!mounted) {
        try { await f.createDir('/in'); } catch (e) { /* exists */ }
        try { await f.unmount('/in'); } catch (e) { /* not mounted */ }
        await f.mount('WORKERFS', { files: [file] }, '/in'); mounted = true;
      }
      const inPath = '/in/' + file.name;
      for (let i = from; i <= to && !stopFlag; i++) {
        const [st, len] = p[i - 1], name = title + '_EP' + pad(i, p.length > 99 ? 3 : 2) + '.' + ext, row = addRow('ep' + i, name + ' (' + clock(st) + ' → ' + clock(st + len) + ')');
        say('EP' + pad(i, 2) + ' ဖြတ်နေသည်... (' + (i - from + 1) + '/' + (to - from + 1) + ')');
        try {
          const args = ['-ss', st.toFixed(3), '-i', inPath, '-t', len.toFixed(3), '-map', '0:v?', '-map', '0:a?', '-c', 'copy', '-avoid_negative_ts', 'make_zero'];
          if (ext === 'mp4') args.push('-movflags', '+faststart');
          args.push('/' + name);
          const code = await f.exec(args);
          if (stopFlag) { try { await f.deleteFile('/' + name); } catch (e) { /* */ } break; }
          if (code !== 0) throw new Error('ffmpeg exit ' + code);
          const data = await f.readFile('/' + name);
          if (!data || !data.length) throw new Error('ဖိုင်ဗလာ');
          const blob = new Blob([data], { type: mime });
          try { await f.deleteFile('/' + name); } catch (e) { /* */ }
          if (auto) { save(blob, name); await new Promise(r => setTimeout(r, 700)); }
          rowState(row, 'ok', '✓ ' + (blob.size / 1048576).toFixed(0) + ' MB');
          if (!auto) { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'Download'; b.style.minHeight = '30px'; b.onclick = () => save(blob, name); row.appendChild(b); }
          okCount++;
        } catch (e) {
          if (stopFlag) break;
          rowState(row, 'err', '✗ ' + msg(e));
        }
        $('#epBar').style.width = Math.round((i - from + 1) / (to - from + 1) * 100) + '%';
      }
      say(stopFlag ? 'ရပ်လိုက်ပါပြီ — ' + okCount + ' ပိုင်း ပြီးခဲ့သည်' : 'ပြီးပါပြီ ✓ ' + okCount + ' ပိုင်း' + (auto ? ' (Download folder ထဲ ကြည့်ပါ)' : ''));
    } catch (e) {
      say('မအောင်မြင်ပါ: ' + msg(e));
    } finally {
      running = false; $('#epStop').disabled = true; refresh();
    }
  }
  $('#epGo').addEventListener('click', run);
  $('#epStop').addEventListener('click', () => {
    stopFlag = true; $('#epStatus').textContent = 'ရပ်နေသည်...';
    if (ff) { try { ff.terminate(); } catch (e) { /* */ } ff = null; mounted = false; } // aborts the running cut immediately; engine reloads next time
  });
  window.EpisodeMaker = { plan };
  refresh();
})();
