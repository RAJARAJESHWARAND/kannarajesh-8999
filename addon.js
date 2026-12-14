(async () => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  document.head.insertAdjacentHTML('beforeend', '<link rel="manifest" href="manifest.webmanifest"><link rel="apple-touch-icon" href="icon-192.png">');
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

  const db = await new Promise((ok, no) => {
    const r = indexedDB.open('stemplayer', 1);
    r.onupgradeneeded = () => ['songs', 'stems', 'model'].forEach((s) => r.result.createObjectStore(s));
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  const op = (store, mode, fn) => new Promise((ok, no) => {
    const t = db.transaction(store, mode), q = fn(t.objectStore(store));
    t.oncomplete = () => ok(q && q.result);
    t.onerror = t.onabort = () => no(t.error);
  });
  const full = () => alert('Not enough phone storage. Could not save.');
  const feed = (input, files) => {
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    input.files = dt.files;
    const e = new Event('change', { bubbles: true });
    e.replay = true;
    input.dispatchEvent(e);
  };
  const savedSongs = () => op('songs', 'readonly', (s) => s.getAll());

  // ---- songs and model: save when picked ----
  document.addEventListener('change', async (e) => {
    const el = e.target;
    if (e.replay) return;
    if (el.id === 'nFile' && el.files[0]) {
      const f = el.files[0];
      op('model', 'readwrite', (s) => s.put(f, 'file')).catch(full);
      return;
    }
    if (el.id !== 'audioFileInput' && el.id !== 'folderInput') return;
    e.stopImmediatePropagation();
    const picked = Array.from(el.files).filter((f) => /\.(mp3|wav|ogg|oga|m4a|aac|flac|opus|webm)$/i.test(f.name) || f.type.startsWith('audio/'));
    try {
      for (const f of picked) await op('songs', 'readwrite', (s) => s.put(f, f.name + '|' + f.size));
      feed(el, await savedSongs());
    } catch (err) { full(); feed(el, picked); }
  }, true);

  // ---- Clear = delete saved songs and stems ----
  document.addEventListener('click', (e) => {
    if (e.target.closest('#clearPlaylistBtn')) {
      if (!confirm('Delete all saved songs and their analysis?')) { e.stopPropagation(); return; }
      op('songs', 'readwrite', (s) => s.clear());
      op('stems', 'readwrite', (s) => s.clear());
      cached.clear();
      const b = $('restoreBtn'); if (b) b.remove();
    }
    if (e.target.closest('#nLoadBtn')) op('model', 'readwrite', (s) => s.put($('nUrl').value.trim(), 'url'));
  }, true);

  // ---- analysed stems: compute once, reuse ----
  const App = window.StemApp;
  const cached = new Set(await op('stems', 'readonly', (s) => s.getAllKeys()));
  const fp = (b = App.buffer()) => {
    if (!b) return '';
    const d = b.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += Math.abs(d[Math.floor(i * d.length / 256)]);
    return b.length + '|' + b.sampleRate + '|' + sum.toFixed(5);
  };
  const pack = (b) => [0, 1].map((c) => { const d = b.getChannelData(c), a = new Int16Array(d.length); for (let i = 0; i < d.length; i++) a[i] = d[i] > 1 ? 32767 : d[i] < -1 ? -32767 : d[i] * 32767; return a; });
  const unpack = (chs) => {
    const b = App.ctx().createBuffer(2, chs[0].length, 44100);
    chs.forEach((a, c) => { const d = b.getChannelData(c); for (let i = 0; i < a.length; i++) d[i] = a[i] / 32767; });
    return b;
  };
  const ready = App.neuralReady, run = App.neuralRun, finish = App.finish;
  App.has = () => cached.has(fp());
  App.store = (st, share, buf) => {
    const key = fp(buf);
    op('stems', 'readwrite', (s) => s.put({ v: pack(st.vocals), m: pack(st.music), share }, key))
      .then(() => cached.add(key)).catch(full);
  };
  App.finish = (st, share) => { const buf = App.buffer(); finish(st, share); App.store(st, share, buf); };
  App.neuralReady = () => ready() || cached.has(fp());
  let busy = false, waiting = false;

  const all = document.createElement('button');
  all.className = 'w-full mt-3 py-3 rounded-2xl bg-indigo-500 text-white text-sm font-bold';
  all.textContent = 'Analyze all songs';
  $('dropZone').after(all);
  all.onclick = async () => {
    if (!ready()) { alert('Load the .onnx model in the Mixer tab first.'); return; }
    if (busy) { alert('An analysis is already running. Try again when it finishes.'); return; }
    busy = true; all.disabled = true;
    let failed = 0;
    const list = await savedSongs();
    for (let i = 0; i < list.length; i++) {
      all.textContent = 'Analyzing ' + (i + 1) + ' / ' + list.length;
      try {
        const buf = await App.ctx().decodeAudioData(await list[i].arrayBuffer());
        if (!cached.has(fp(buf))) await App.analyze(buf);
      } catch (e) { failed++; console.error(e); }
      if (waiting && App.has()) { waiting = false; App.neuralRun(); }
    }
    busy = false; all.disabled = false;
    all.textContent = failed ? 'Done, ' + failed + ' failed' : 'Analyze all songs';
    if (waiting) { waiting = false; App.neuralRun(); }
  };
  App.neuralRun = async () => {
    const buf = App.buffer(), key = fp();
    if (cached.has(key)) {
      const r = await op('stems', 'readonly', (s) => s.get(key));
      if (App.buffer() === buf) finish({ vocals: unpack(r.v), music: unpack(r.m) }, r.share);
      return;
    }
    if (busy) { waiting = true; App.progress(1); return; }
    busy = true;
    try { await run(); } finally { busy = false; }
    if (App.buffer() !== buf && App.neuralReady()) App.neuralRun();
  };

  // ---- on open: reload model and offer saved songs ----
  const file = await op('model', 'readonly', (s) => s.get('file'));
  const url = await op('model', 'readonly', (s) => s.get('url'));
  if (file) feed($('nFile'), [file]);
  else if (url) { $('nUrl').value = url; $('nLoadBtn').click(); }

  const songs = await savedSongs();
  if (songs.length) {
    const b = document.createElement('button');
    b.id = 'restoreBtn';
    b.className = 'w-full mb-3 py-3 rounded-2xl bg-sky-500 text-slate-950 text-sm font-bold';
    b.textContent = 'Open saved songs (' + songs.length + ')';
    b.onclick = () => { b.remove(); feed($('audioFileInput'), songs); };
    $('dropZone').before(b);
  }
})();

// ---- background play, notification and lock screen controls ----
(() => {
  const label = document.getElementById('playPauseText');
  const rate = 8000, n = rate * 10, v = new DataView(new ArrayBuffer(44 + n * 2));
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i % 2, true); // inaudible

  const keeper = new Audio(URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' })));
  keeper.loop = true;
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  let timer;
  const sync = () => {
    clearTimeout(timer);
    if (label.textContent === 'Pause') keeper.play().catch(() => {});
    else timer = setTimeout(() => keeper.pause(), 3000); // gap between songs
  };
  new MutationObserver(sync).observe(label, { childList: true, characterData: true, subtree: true });
  // mobile browsers need one tap before audio can start
  document.addEventListener('click', () => {
    keeper.play().then(() => { if (label.textContent !== 'Pause') keeper.pause(); }).catch(() => {});
  }, { once: true, capture: true });
})();

// ---- auto sort: Melody / Vibe / Kuthu (estimate, user can correct) ----
(async () => {
  const db = await new Promise((ok, no) => {
    const r = indexedDB.open('stemplayer', 1);
    r.onupgradeneeded = () => ['songs', 'stems', 'model'].forEach((s) => r.result.createObjectStore(s));
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  const songs = () => new Promise((ok) => { const q = db.transaction('songs').objectStore('songs').getAll(); q.onsuccess = () => ok(q.result); });
  const TYPES = ['Melody', 'Vibe', 'Kuthu'];
  let tags = {};
  try { tags = JSON.parse(localStorage.getItem('stemMoods') || '{}'); } catch (e) { tags = {}; }
  const id = (f) => f.name + '|' + f.size;
  const save = () => localStorage.setItem('stemMoods', JSON.stringify(tags));

  async function classify(file) {
    const rate = 11025, hop = 256, fps = rate / hop;
    const buf = await new OfflineAudioContext(1, 1, rate).decodeAudioData(await file.arrayBuffer());
    const d = buf.getChannelData(0);
    const len = Math.min(d.length, rate * 90), from = Math.floor((d.length - len) / 2);
    const env = [];
    let low = 0;
    for (let i = from; i + hop <= from + len; i += hop) {
      let e = 0;
      for (let j = i; j < i + hop; j++) { low += 0.08 * (d[j] - low); e += low * low; }
      env.push(Math.sqrt(e / hop));
    }
    const mean = env.reduce((a, b) => a + b, 0) / env.length || 1;
    const on = env.map((v, i) => Math.max(0, v - (env[i - 1] || v)));
    const punch = on.reduce((a, b) => a + b, 0) / on.length / mean;
    let bpm = 0, best = -1;
    for (let lag = Math.floor(fps * 60 / 180); lag <= Math.ceil(fps * 60 / 75); lag++) {
      let s = 0;
      for (let i = lag; i < on.length; i++) s += on[i] * on[i - lag];
      s /= on.length - lag;
      if (s > best) { best = s; bpm = 60 * fps / lag; }
    }
    return punch < 0.09 ? 'Melody' : (punch >= 0.16 && bpm >= 110 ? 'Kuthu' : 'Vibe');
  }

  const card = document.createElement('div');
  card.className = 'mt-4 rounded-2xl bg-surface border border-slate-800 p-3 text-xs';
  document.getElementById('dropZone').after(card);
  let list = [], status = '';

  function render() {
    card.hidden = !list.length;
    card.textContent = status || 'Song type (change it if wrong)';
    const bar = document.createElement('div');
    bar.className = 'grid grid-cols-4 gap-1.5 my-2';
    ['All', ...TYPES].forEach((t) => {
      const group = list.filter((f) => t === 'All' || tags[id(f)] === t);
      const b = document.createElement('button');
      b.className = 'py-2 rounded-xl bg-sky-500 text-slate-950 font-bold';
      b.textContent = t + ' ' + group.length;
      b.disabled = !group.length;
      b.onclick = () => {
        const dt = new DataTransfer();
        group.forEach((f) => dt.items.add(f));
        const input = document.getElementById('audioFileInput');
        input.files = dt.files;
        const ev = new Event('change', { bubbles: true });
        ev.replay = true;
        input.dispatchEvent(ev);
      };
      bar.append(b);
    });
    card.append(bar);
    list.forEach((f) => {
      const row = document.createElement('label');
      row.className = 'flex items-center gap-2 py-1';
      const name = document.createElement('span');
      name.className = 'flex-1 truncate';
      name.textContent = f.name;
      const sel = document.createElement('select');
      sel.className = 'bg-slate-900 rounded-lg px-2 py-1';
      ['?', ...TYPES].forEach((t) => sel.add(new Option(t)));
      sel.value = tags[id(f)] || '?';
      sel.onchange = () => { tags[id(f)] = sel.value; save(); render(); };
      row.append(name, sel);
      card.append(row);
    });
  }

  let busy = false, again = false;
  async function scan() {
    if (busy) { again = true; return; }
    busy = true;
    list = await songs();
    const todo = list.filter((f) => !tags[id(f)]);
    for (let i = 0; i < todo.length; i++) {
      status = 'Sorting songs ' + (i + 1) + '/' + todo.length;
      render();
      try { tags[id(todo[i])] = await classify(todo[i]); save(); } catch (e) { console.error(e); }
    }
    status = '';
    render();
    busy = false;
    if (again) { again = false; scan(); }
  }
  new MutationObserver(scan).observe(document.getElementById('playlistSummary'), { childList: true, characterData: true, subtree: true });
  scan();
})();
