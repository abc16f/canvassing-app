// The volunteer app: sign in with a group code, plan a route of nearby places, and log each visit.
// Screens are drawn into #app. Anything that must survive a page reload is kept in localStorage.

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d = null) { try { const v = localStorage.getItem('outreach.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('outreach.' + k, JSON.stringify(v)); } catch { /* private browsing: keep going without saving */ } },
  del(k) { try { localStorage.removeItem('outreach.' + k); } catch { /* same as above */ } },
};

// Error messages from the database, rewritten in plain words.
function plain(err) {
  const m = String(err && err.message || err);
  if (/Wrong sign-in code/i.test(m)) return 'That code did not work. Check it with your organizer.';
  if (/anonymous sign-ins are disabled/i.test(m)) return 'Sign-in without an email is turned off for this app. Ask Alex or Amir to turn it on.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'No connection. Check your signal and try again.';
  if (/Not signed in/i.test(m)) return 'You are signed out. Start over with your group code.';
  if (/no map point/i.test(m)) return 'One of the places has no map location yet. Take it off and try again.';
  return 'Something went wrong: ' + m;
}
function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.style.display = 'none'; }, ms);
}
const chip = (text, on, attrs = '') => `<button type="button" class="chip" aria-pressed="${on ? 'true' : 'false'}" ${attrs}>${esc(text)}</button>`;
const topbar = (title, { back = null, count = null, right = '' } = {}) =>
  `<div class="top">${back ? `<button class="back" aria-label="Back" data-go="${back}">&#8249;</button>` : ''}<h1>${title}</h1>${count !== null ? `<span class="count">${count}</span>` : ''}${right}</div>`;
const MIC = '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#534AB7" stroke-width="2"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

let ME = null;        // { person_id, full_name } once joined
let LOOK = null;      // short lists from the database
const go = (screen) => SCREENS[screen]();
document.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) go(b.dataset.go); });

async function lookups() {
  if (!LOOK) LOOK = await API.lookups();
  return LOOK;
}

// Full-screen bird moments. Tapping anywhere or waiting closes the plain ones.
function mascot(pose, head, sub, buttons = null, ms = 2200) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'mascot';
    el.innerHTML = `<img src="img/bird-${pose}.svg" alt=""><h2>${head}</h2><p>${sub}</p>`
      + (buttons ? `<div class="btns">${buttons.map((b, i) => `<button class="btn ${i ? 'sec' : ''}" data-i="${i}">${b}</button>`).join('')}</div>`
        : '<p class="small">Tap anywhere to continue</p>');
    document.body.appendChild(el);
    const done = (v) => { el.remove(); resolve(v); };
    if (buttons) el.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) done(+b.dataset.i); });
    else { el.addEventListener('click', () => done(0)); setTimeout(() => el.isConnected && done(0), ms); }
  });
}
function confirmBox(title, text, yes, no) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'overlay';
    el.innerHTML = `<div class="dialog" role="dialog" aria-modal="true"><h2>${title}</h2><div class="hint">${text}</div>
      <button class="btn" data-a="1">${yes}</button><button class="btn sec" data-a="0">${no}</button></div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) { el.remove(); resolve(b.dataset.a === '1'); } });
  });
}

const SCREENS = {
  // ---------- Getting in ----------
  code(msg = '') {
    app.innerHTML = topbar('Welcome') + `<div class="body">
      <div style="margin-top: 48px; display: flex; flex-direction: column; gap: 8px">
        <div class="big">Community outreach</div>
        <div class="hint" style="font-size: 15px">Enter the volunteer code from your organizer. This phone will remember it.</div>
      </div>
      <div><div class="label">Volunteer code</div><input id="code" class="field" autocomplete="off" autocapitalize="none" placeholder="Code from your organizer" value="${esc(store.get('code', ''))}"></div>
      ${msg ? `<div class="err">${esc(msg)}</div>` : ''}
      <div style="flex: 1"></div>
      <button class="btn" id="next">Continue</button>
      <div class="small" style="text-align: center">No code? Ask the organizer at your event, or check your Mobilize sign-up email.</div></div>`;
    const next = () => {
      const code = $('#code').value.trim();
      if (!code) { $('#code').focus(); return; }
      store.set('code', code);
      go('start');
    };
    $('#next').onclick = next;
    $('#code').onkeydown = (e) => { if (e.key === 'Enter') next(); };
  },

  start(msg = '') {
    const route = store.get('route');
    app.innerHTML = topbar('Get started', { right: ME ? '<button class="link" id="over">Start over</button>' : '' }) + `<div class="body">
      ${ME ? `<div class="card acc"><b>Welcome back, ${esc(ME.full_name)}!</b><span class="hint">You are signed in on this phone.</span></div>`
        : `<div><div class="label">Your full name</div><input id="name" class="field" autocomplete="name" placeholder="First and last name" value="${esc(store.get('name', ''))}"></div>`}
      ${route ? `<button class="btn" id="resume">Continue my route</button>` : ''}
      <div><div class="label">Right now, I would like to…</div><div class="chips">
        ${chip('Canvass', true)}<button type="button" class="chip soon" disabled>Phone bank (coming soon)</button>
        <button type="button" class="chip soon" disabled>Research (coming soon)</button><button type="button" class="chip soon" disabled>Organize (coming soon)</button></div></div>
      <div><div class="label">How would you like to canvass?</div><div style="display: flex; flex-direction: column; gap: 8px">
        <button class="option" id="solo"><b>Canvass on my own</b><span>My own route, starting wherever I choose</span></button>
        <div class="option soon"><b>Canvass at an organized event (coming soon)</b><span>Event routes are planned by organizers, which this version cannot do yet.</span></div>
        <a href="https://www.mobilize.us/" target="_blank" rel="noopener" style="font-size: 13px; padding: 4px 2px">Sign up for an organized event on Mobilize</a></div></div>
      <div id="msg">${msg ? `<div class="err">${esc(msg)}</div>` : ''}</div></div>`;
    if ($('#resume')) $('#resume').onclick = () => go('visit');
    if ($('#over')) $('#over').onclick = async () => {
      if (!(await confirmBox('Start over?', 'This phone forgets your sign-in. You will need your group code again. Visits you saved stay saved.', 'Start over', 'Cancel'))) return;
      await API.signOut(); ME = null; store.del('route'); store.del('skipped'); store.del('code'); go('code');
    };
    $('#solo').onclick = async () => {
      if (!ME) {
        const name = $('#name').value.trim();
        if (name.split(/\s+/).length < 2) { $('#msg').innerHTML = '<div class="err">Type your first and last name.</div>'; $('#name').focus(); return; }
        store.set('name', name);
        $('#solo').disabled = true;
        try {
          if (!(await API.session())) await API.signInAnonymously();
          await API.join(store.get('code', ''), name);
          ME = await API.me();
          if (!ME) throw new Error('Not signed in');
        } catch (e) {
          $('#solo').disabled = false;
          if (/Wrong sign-in code/i.test(e.message)) return SCREENS.code(plain(e));
          $('#msg').innerHTML = `<div class="err">${esc(plain(e))}</div>`;
          return;
        }
      }
      go('nearme');
    };
  },

  // ---------- Planning a route ----------
  async nearme() {
    app.innerHTML = topbar('Canvass on my own', { back: 'start' }) + '<div class="loading">Loading…</div>';
    let LK;
    try { LK = await lookups(); } catch (e) { app.innerHTML = topbar('Canvass on my own', { back: 'start' }) + `<div class="body"><div class="err">${esc(plain(e))}</div></div>`; return; }
    const walkin = LK.groups.filter((g) => g.good_for_walk_ins), callfirst = LK.groups.filter((g) => !g.good_for_walk_ins);
    const st = {
      start: store.get('start'),            // { lat, lng } where the route starts
      groups: new Set(store.get('groups', walkin.map((g) => g.place_group_id))),
      count: store.get('count', 5),
      must: [], skip: [], stops: [], undo: [], busy: false,
    };
    const groupChips = (list) => list.map((g) => chip(g.place_group_name, st.groups.has(g.place_group_id), `data-g="${g.place_group_id}"`)).join('');
    app.innerHTML = topbar('Canvass on my own', { back: 'start' }) + `<div id="map"></div><div class="body" style="gap: 16px">
      <div id="startmsg" class="hint">Finding your location…</div>
      <div><div class="label">What kinds of places?</div>
        <div class="small">Walk-in places are picked. Places that are usually better to call first are picked only if you choose them, and any that said yes to a visit are added anyway.</div>
        <div class="small" style="font-weight: 600; margin: 8px 0 6px">Good for walk-ins</div><div class="chips">${groupChips(walkin)}</div>
        <div class="small" style="font-weight: 600; margin: 8px 0 6px">Usually better to call first</div><div class="chips">${groupChips(callfirst)}</div></div>
      <div><div class="label">How many places?</div><div class="stepper"><button id="minus" aria-label="Fewer">&#8722;</button><output id="count">${st.count}</output><button id="plus" aria-label="More">+</button></div></div>
      <div><div class="label">Add a place you want to visit</div><div class="small" style="margin: -2px 0 8px">Type a business or place name, then tap Find. It goes on your route as a must visit.</div>
        <div style="display: flex; gap: 8px"><input id="q" class="field" placeholder="Business or place name" style="flex: 1; min-width: 0"><button class="btn-sm" id="find">Find</button></div>
        <div id="results"></div></div>
      <div id="warn"></div>
      <div class="small">Stops are listed in route order. Tap &#9734; to make a stop a must visit, so it stays even if you lower the number of places. Tap &#215; to take a stop off.</div>
      <div id="stops"></div>
      <div style="display: flex; flex-direction: column; gap: 10px">
        <button class="btn" id="go" disabled>Start this route</button>
        <button class="btn sec" id="reroll" disabled>Show me another route</button></div></div><div id="undo"></div>`;

    // The map. Tapping it moves the starting point.
    const map = L_map();
    function L_map() {
      const m = L.map('map', { zoomControl: true }).setView([33.749, -84.388], 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(m);
      m.on('click', (e) => { tapped = true; setStart(e.latlng.lat, e.latlng.lng, 'Starting from the spot you tapped. Tap the map again to move it.'); });
      return m;
    }
    const layer = window.L.layerGroup().addTo(map);
    let youMarker = null, tapped = false;
    function setStart(lat, lng, note) {
      st.start = { lat, lng }; store.set('start', st.start);
      $('#startmsg').textContent = note;
      if (youMarker) youMarker.setLatLng([lat, lng]);
      else youMarker = window.L.marker([lat, lng], { icon: window.L.divIcon({ className: '', html: '<div class="you"></div>', iconSize: [18, 18] }), zIndexOffset: 1000 }).addTo(map);
      st.skip = []; refresh(true);
    }

    async function refresh(fit = false) {
      if (!st.start) return;
      if (!st.groups.size) { $('#warn').innerHTML = '<div class="err">Pick at least one kind of place.</div>'; st.stops = []; draw(); return; }
      st.busy = true; $('#go').disabled = true; $('#reroll').disabled = true;
      try {
        st.stops = await API.placesNear({ p_lat: st.start.lat, p_lng: st.start.lng, p_count: st.count,
          p_must_visit: st.must.map((m) => m.place_id), p_skip: st.skip, p_place_group_ids: [...st.groups] });
        $('#warn').innerHTML = st.stops.length < st.count
          ? `<div class="err">Only ${st.stops.length} ${st.stops.length === 1 ? 'place matches' : 'places match'} these kinds of places nearby. Pick more kinds, or move the start.</div>` : '';
      } catch (e) { $('#warn').innerHTML = `<div class="err">${esc(plain(e))}</div>`; st.stops = []; }
      st.busy = false; draw(fit);
    }

    function draw(fit = false) {
      layer.clearLayers();
      const pts = st.start ? [[st.start.lat, st.start.lng]] : [];
      st.stops.forEach((s, i) => {
        pts.push([s.latitude, s.longitude]);
        window.L.marker([s.latitude, s.longitude], { icon: window.L.divIcon({ className: '', html: `<div class="pin ${s.must_visit ? 'must' : ''}">${i + 1}</div>`, iconSize: [28, 28] }) })
          .bindTooltip(esc(s.place_name)).addTo(layer);
      });
      if (pts.length > 1) window.L.polyline(pts, { color: '#534AB7', weight: 3, opacity: .7, dashArray: '6 6' }).addTo(layer);
      if (fit && pts.length) map.fitBounds(pts, { padding: [30, 30], maxZoom: 16, animate: false });
      $('#stops').innerHTML = st.stops.map((s, i) => `<div class="stop ${s.must_visit ? 'must' : ''}"><div class="n">${i + 1}</div>
        <div class="t"><div class="name">${esc(s.place_name)}</div><div class="kind">${esc(s.place_type_name)} · ${Number(s.miles_from_start).toFixed(1)} mi</div>
        ${s.must_visit ? '<div class="tag">&#9733; Must visit</div>' : ''}${s.said_yes_to_a_visit ? '<div class="tag yes">Said yes to a visit</div>' : ''}</div>
        <button class="iconbtn ${s.must_visit ? 'on' : ''}" data-star="${s.place_id}" aria-label="${s.must_visit ? 'No longer a must visit' : 'Make a must visit'}">${s.must_visit ? '&#9733;' : '&#9734;'}</button>
        <button class="iconbtn x" data-x="${s.place_id}" aria-label="Take off this route">&#215;</button></div>`).join('');
      $('#go').disabled = !st.stops.length || st.busy;
      $('#reroll').disabled = !st.stops.length || st.busy;
      drawUndo();
    }

    function drawUndo() {
      const u = st.undo[st.undo.length - 1];
      $('#undo').innerHTML = u ? `<div class="undo" role="status"><div style="display: flex; gap: 8px"><b style="flex: 1">${esc(u.text)}</b>
        <button class="back" id="undoclose" aria-label="Hide this message">&#215;</button></div>
        <div class="row"><button class="btn" id="undobtn">Undo</button>${st.undo.length > 1 ? `<button class="btn sec" id="undoall">Undo all ${st.undo.length}</button>` : ''}</div></div>` : '';
      if (!u) return;
      $('#undoclose').onclick = () => { st.undo = []; drawUndo(); };
      $('#undobtn').onclick = () => { const x = st.undo.pop(); x.revert(); refresh(); };
      if ($('#undoall')) $('#undoall').onclick = () => { while (st.undo.length) st.undo.pop().revert(); refresh(); };
    }

    $('#stops').onclick = (e) => {
      const star = e.target.closest('[data-star]'), x = e.target.closest('[data-x]');
      if (star) {
        const id = +star.dataset.star, s = st.stops.find((p) => p.place_id === id);
        if (s.must_visit) st.must = st.must.filter((m) => m.place_id !== id);
        else st.must.push({ place_id: id, place_name: s.place_name });
        refresh();
      }
      if (x) {
        const id = +x.dataset.x, s = st.stops.find((p) => p.place_id === id);
        const wasMust = st.must.find((m) => m.place_id === id);
        st.must = st.must.filter((m) => m.place_id !== id);
        st.skip.push(id);
        st.undo.push({ text: `${s.place_name} was taken off.`, revert: () => { st.skip = st.skip.filter((k) => k !== id); if (wasMust) st.must.push(wasMust); } });
        refresh();
      }
    };
    $$('[data-g]').forEach((b) => b.onclick = () => {
      const id = +b.dataset.g;
      if (st.groups.has(id)) st.groups.delete(id); else st.groups.add(id);
      b.setAttribute('aria-pressed', st.groups.has(id));
      store.set('groups', [...st.groups]); st.skip = []; refresh();
    });
    const setCount = (n) => { st.count = Math.max(1, Math.min(50, n)); $('#count').textContent = st.count; store.set('count', st.count); refresh(); };
    $('#minus').onclick = () => setCount(st.count - 1);
    $('#plus').onclick = () => setCount(st.count + 1);
    $('#reroll').onclick = () => {
      const before = st.skip.slice();
      st.skip.push(...st.stops.filter((s) => !s.must_visit).map((s) => s.place_id));
      st.undo.push({ text: 'You asked for another route.', revert: () => { st.skip = before; } });
      refresh(true);
    };
    const find = async () => {
      const q = $('#q').value.trim();
      if (q.length < 2) { $('#results').innerHTML = '<div class="small">Type at least 2 letters.</div>'; return; }
      $('#results').innerHTML = '<div class="small">Searching…</div>';
      try {
        const rows = await API.searchPlaces(q);
        $('#results').innerHTML = rows.length ? rows.map((r) => `<div class="result"><div>${esc(r.place_name)}<small>${esc([r.street_address, r.city].filter(Boolean).join(', ') || 'No address yet')}</small></div>
          <button class="btn-sm" data-add="${r.place_id}" data-name="${esc(r.place_name)}">Add</button></div>`).join('')
          : '<div class="small">No place by that name is in the list yet. Adding new places is coming soon.</div>';
      } catch (e) { $('#results').innerHTML = `<div class="err">${esc(plain(e))}</div>`; }
    };
    $('#find').onclick = find;
    $('#q').onkeydown = (e) => { if (e.key === 'Enter') find(); };
    $('#results').onclick = (e) => {
      const b = e.target.closest('[data-add]');
      if (!b) return;
      const id = +b.dataset.add;
      if (!st.must.find((m) => m.place_id === id)) st.must.push({ place_id: id, place_name: b.dataset.name });
      st.skip = st.skip.filter((k) => k !== id);
      $('#results').innerHTML = `<div class="ok">&#10003; ${esc(b.dataset.name)} is on your route as a must visit.</div>`; $('#q').value = '';
      refresh(true);
    };
    $('#go').onclick = async () => {
      $('#go').disabled = true;
      try {
        const id = await API.startRoute({ p_place_ids: st.stops.map((s) => s.place_id), p_must_visit: st.stops.filter((s) => s.must_visit).map((s) => s.place_id),
          p_start_lat: st.start.lat, p_start_lng: st.start.lng, p_place_group_ids: [...st.groups] });
        store.set('route', id); store.set('skipped', []);
        go('visit');
      } catch (e) { $('#go').disabled = false; toast(plain(e), 4000); }
    };

    // Start from the phone's location if allowed, otherwise from where the person taps.
    if (st.start) { setStart(st.start.lat, st.start.lng, 'Starting from your last spot. Tap the map to move the start.'); }
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (p) => !tapped && setStart(p.coords.latitude, p.coords.longitude, 'Starting from your location. Tap the map to start somewhere else.'),
        () => { if (!st.start) $('#startmsg').textContent = 'Your location is not available. Tap the map where you want to start.'; },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    } else if (!st.start) $('#startmsg').textContent = 'Tap the map where you want to start.';
  },

  // ---------- Visiting each stop ----------
  async visit() {
    const routeId = store.get('route');
    if (!routeId) return go('start');
    app.innerHTML = topbar('Your route', { back: 'start' }) + '<div class="loading">Loading your route…</div>';
    let stops, visited, LK;
    try {
      [stops, LK] = await Promise.all([API.routeStops(routeId), lookups()]);
      visited = new Set(await API.visitedStopIds(stops.map((s) => s.planned_route_stop_id)));
    } catch (e) { app.innerHTML = topbar('Your route', { back: 'start' }) + `<div class="body"><div class="err">${esc(plain(e))}</div></div>`; return; }
    if (!stops.length) { store.del('route'); return go('start'); }
    const skipped = new Set(store.get('skipped', []));
    const cur = stops.find((s) => !visited.has(s.planned_route_stop_id) && !skipped.has(s.planned_route_stop_id));
    if (!cur) return finish(routeId, visited.size, stops.length);
    const k = stops.indexOf(cur) + 1, p = cur.place || {}, t = p.place_type || {};
    const walk = t.place_group && t.place_group.good_for_walk_ins;
    const ans = {};   // commitment_id -> commitment_answer_id
    app.innerHTML = topbar(`Stop ${k} of ${stops.length}`, { count: `${visited.size} visited`, right: '<button class="link" id="end">End route</button>' }) + `<div class="body" style="gap: 16px">
      <div><div style="font-size: 20px; font-weight: 600">${esc(p.place_name)}</div>
        <div class="hint">${esc([p.street_address, p.city].filter(Boolean).join(', ') || 'No address yet')}${t.place_type_name ? ' · ' + esc(t.place_type_name) : ''} · ${walk ? 'Walk-in' : 'Usually better to call first'}</div>
        ${cur.must_visit ? '<div class="small" style="font-weight: 600; color: #7A5200">&#9733; Must visit</div>' : ''}</div>
      <button class="mic" id="mic">${MIC}<span>Tap and say what happened</span></button>
      <textarea id="dict" class="field" placeholder="What you said shows up here. You can also type, or use the microphone on your keyboard."></textarea>
      <div class="small" style="margin-top: -8px">This version does not fill in the answers below from what you say yet. Tap the answers too.</div>
      <div><div class="label">Who did you talk to?</div>
        <input id="cname" class="field" placeholder="Name (first name is fine)" autocomplete="off">
        <div class="chips" id="role" style="margin-top: 10px">${LK.roles.filter((r) => !/Volunteer|Resident/.test(r.person_role_name)).map((r) => chip(r.person_role_name, false, `data-v="${r.person_role_id}"`)).join('')}</div></div>
      <div><div class="label">What happened?</div><div class="chips" id="outcome">${LK.outcomes.map((o) => chip(o.visit_outcome_name.replace(/ \(see Commitments\)/, ''), false, `data-v="${o.visit_outcome_id}"`)).join('')}</div></div>
      <div><div class="label">What did they agree to?</div><div class="small">Skip any that did not come up.</div>
        ${LK.commitments.map((c) => `<div class="commit"><div class="label">${esc(c.commitment_name)}</div><div class="chips" data-c="${c.commitment_id}">
          ${LK.answers.map((a) => chip(a.commitment_answer_name, false, `data-v="${a.commitment_answer_id}"`)).join('')}</div></div>`).join('')}</div>
      <div><div class="label">What did you leave behind?</div><input id="left" class="field" placeholder="Flyer, poster, sign-up sheet"></div>
      <div><div class="label">When should someone come back?</div><div class="chips" id="back">${['This week', 'Next week', 'Later', 'No need'].map((x) => chip(x, false, `data-v="${x}"`)).join('')}</div></div>
      <div><div class="label">Follow up by</div><input id="follow" class="field" type="date"><div class="small">A date, if someone should follow up.</div></div>
      <div><div class="label">General notes</div><textarea id="notes" class="field" placeholder="Anything else about this visit"></textarea></div>
      <div id="msg"></div>
      <button class="btn" id="save">${k === stops.length ? 'Save and finish the route' : 'Save and go to next stop'}</button>
      <button class="btn sec" id="skip">Skip this stop</button></div>`;

    // One answer per row of chips; tapping the picked one again clears it.
    const single = (box) => box.addEventListener('click', (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      const was = b.getAttribute('aria-pressed') === 'true';
      $$('.chip', box).forEach((c) => c.setAttribute('aria-pressed', 'false'));
      b.setAttribute('aria-pressed', was ? 'false' : 'true');
    });
    ['#role', '#outcome', '#back'].forEach((s) => single($(s)));
    $$('[data-c]').forEach(single);
    const picked = (box) => { const b = $('.chip[aria-pressed="true"]', box); return b ? b.dataset.v : null; };

    // Speech to text, where the phone's browser supports it.
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let rec = null;
    $('#mic').onclick = () => {
      if (!SR) { $('#dict').focus(); toast('Tap the microphone on your keyboard to talk.'); return; }
      if (rec) { rec.stop(); return; }
      rec = new SR(); rec.continuous = true; rec.interimResults = false; rec.lang = 'en-US';
      const before = $('#dict').value;
      let said = '';
      rec.onresult = (ev) => { for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) said += ev.results[i][0].transcript + ' '; $('#dict').value = (before ? before + ' ' : '') + said.trim(); };
      rec.onend = () => { rec = null; $('#mic').classList.remove('on'); $('#mic span').textContent = 'Tap and say what happened'; };
      rec.onerror = (ev) => { if (ev.error === 'not-allowed') toast('Allow the microphone for this site, or use the microphone on your keyboard.', 4000); };
      rec.start(); $('#mic').classList.add('on'); $('#mic span').textContent = 'Listening… tap to stop';
    };

    $('#end').onclick = async () => {
      if (!(await confirmBox('End the route early?', 'Visits you logged are saved. Stops you did not reach are not marked as visited.', 'End the route', 'Keep going'))) return;
      try { await API.endRoute({ p_planned_route_id: routeId, p_ended_early: true }); } catch (e) { return toast(plain(e), 4000); }
      store.del('route'); store.del('skipped');
      await routeDone(visited.size);
    };
    $('#skip').onclick = () => { skipped.add(cur.planned_route_stop_id); store.set('skipped', [...skipped]); go('visit'); window.scrollTo(0, 0); };
    $('#save').onclick = async () => {
      const outcome = picked($('#outcome'));
      if (!outcome) { $('#msg').innerHTML = '<div class="err">Tap what happened before saving.</div>'; $('#outcome').scrollIntoView({ block: 'center' }); return; }
      const commitments = $$('[data-c]').map((box) => ({ commitment_id: +box.dataset.c, commitment_answer_id: picked(box) && +picked(box) })).filter((c) => c.commitment_answer_id);
      $('#save').disabled = true; $('#msg').innerHTML = '';
      try {
        let contact = null;
        const cname = $('#cname').value.trim();
        if (cname) contact = await API.addContact({ p_place: cur.place_id, p_name: cname, p_person_role_id: picked($('#role')) ? +picked($('#role')) : null });
        await API.logVisit({ p_place_id: cur.place_id, p_visit_outcome_id: +outcome, p_planned_route_stop_id: cur.planned_route_stop_id, p_commitments: commitments,
          p_left_behind: $('#left').value.trim() || null, p_when_to_come_back: picked($('#back')), p_visit_notes: $('#notes').value.trim() || null,
          p_visit_dictation: $('#dict').value.trim() || null, p_follow_up_by: $('#follow').value || null, p_person_id_contact: contact });
      } catch (e) {
        if (!/already has a visit saved/i.test(e.message)) { $('#save').disabled = false; $('#msg').innerHTML = `<div class="err">${esc(plain(e))}</div>`; return; }
      }
      visited.add(cur.planned_route_stop_id);
      const left = stops.filter((s) => !visited.has(s.planned_route_stop_id) && !skipped.has(s.planned_route_stop_id)).length;
      if (left) await mascot('done', 'Visit saved!', `${esc(p.place_name)} is logged. ${visited.size} of ${stops.length} visited.`);
      window.scrollTo(0, 0);
      go('visit');
    };

    async function finish(id, nVisited, n) {
      try { await API.endRoute({ p_planned_route_id: id, p_ended_early: nVisited < n }); } catch (e) { toast(plain(e), 4000); return; }
      store.del('route'); store.del('skipped');
      await routeDone(nVisited);
    }
  },
};

async function routeDone(n) {
  const i = await mascot('cheer', 'Route finished!', `You visited ${n} ${n === 1 ? 'place' : 'places'} today. Thank you!`, ['Start another route', 'Home']);
  go(i === 0 ? 'nearme' : 'start');
}

// On open: go straight to the right screen for this phone.
(async () => {
  app.innerHTML = '<div class="loading">Loading…</div>';
  try { ME = await API.me(); } catch { ME = null; }
  go(ME || store.get('code') ? 'start' : 'code');
})();
