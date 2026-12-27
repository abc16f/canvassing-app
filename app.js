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

// ---------- Places that are not on our list yet ----------
// They come from OpenStreetMap, fresh each time, and live only on this phone. Chains are left out.
// A new place joins our list only when someone logs a visit, call, or message there.
let KNOWN = null;   // every place on our list, for spotting new places we already have
async function knownPlaces() {
  if (!KNOWN) KNOWN = await API.placeNames();
  return KNOWN;
}
// New places someone marked as closed or not real, kept on this phone so they stay out.
const goneSet = () => new Set(store.get('osmGone', []));
function markGone(key) { const g = goneSet(); g.add(key); store.set('osmGone', [...g]); }
async function newPlacesNear(lat, lng, maxMiles, groupIds = null) {
  const [LK, known, els] = await Promise.all([lookups(), knownPlaces(), OSM.fetchNear(lat, lng, maxMiles)]);
  const groups = LK.groups.filter((g) => g.place_group_name !== 'Houses');
  return OSM.candidates(els, { lat, lng, maxMiles, types: LK.types, groups, known, groupIds, gone: goneSet() });
}
// Adds a new place to our list, right before its first logged contact. Returns its new id.
async function addNewPlace(p) {
  if (!p.is_new) return p.place_id;
  const base = { p_place_name: p.place_name, p_place_type_id: p.place_type_id, p_lat: p.latitude, p_lng: p.longitude,
    p_street_address: p.street_address || null, p_city: p.city || null, p_zip: p.zip || null };
  let id;
  // OpenStreetMap phone numbers and websites are sometimes in odd formats; if the database refuses them, add the place without them.
  try { id = await API.addPlace({ ...base, p_place_phone: p.place_phone || null, p_place_website: p.place_website || null }); }
  catch (e) { if (!p.place_phone && !p.place_website) throw e; id = await API.addPlace({ ...base, p_place_phone: null, p_place_website: null }); }
  p.place_id = id; p.is_new = false; p.needs_check = true;
  if (KNOWN) KNOWN.push({ place_name: p.place_name, street_address: p.street_address });
  for (const k of ['email', 'contact_form']) {
    if (p.pending && p.pending[k]) try { await API.setPlaceContact({ p_place_id: id, p_kind: k, p_value: p.pending[k] }); } catch (e) { /* the place is saved; the extra detail can be added later */ }
  }
  try { await API.noteNewPlace({ p_place_id: id, p_note: 'Found on OpenStreetMap, not checked yet.' }); } catch (e) { /* the note is a nice-to-have */ }
  return id;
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

// Shows a list of choices and resolves with the index tapped, or -1 for the last button.
function pickBox(title, text, choices, none) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'overlay';
    el.innerHTML = `<div class="dialog" role="dialog" aria-modal="true"><h2>${title}</h2><div class="hint">${text}</div>
      ${choices.map((c, i) => `<button class="btn" data-i="${i}">${esc(c)}</button>`).join('')}
      <button class="btn sec" data-i="-1">${none}</button></div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) { el.remove(); resolve(+b.dataset.i); } });
  });
}

// ---------- Pieces shared by the visit, call, and message forms ----------
let CTX = { mode: 'visit', place: null };   // what the volunteer is logging, and where
const MODE = {
  visit: { verb: 'Log a visit', noun: 'visit', saved: 'Visit saved!' },
  call: { verb: 'Log a phone call', noun: 'call', saved: 'Call saved!' },
  message: { verb: 'Log a message', noun: 'message', saved: 'Message saved!' },
};
const daysAgo = (d) => { const n = Math.round((Date.now() - new Date(d + 'T12:00:00').getTime()) / 86400000); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`; };

// Makes each row of chips accept one answer; tapping the picked one again clears it.
function singleChoice(box) {
  box.addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    const was = b.getAttribute('aria-pressed') === 'true';
    $$('.chip', box).forEach((c) => { c.setAttribute('aria-pressed', 'false'); c.classList.remove('ai'); });
    b.setAttribute('aria-pressed', was ? 'false' : 'true');
  });
}
// Lets a row of chips take several answers. The "alone" answer clears the others, and the others clear it.
function multiChoice(box, alone) {
  box.addEventListener('click', (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    const on = b.getAttribute('aria-pressed') !== 'true';
    b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.classList.remove('ai');
    if (!on) return;
    const isAlone = b.textContent.trim() === alone;
    $$('.chip', box).forEach((c) => { if (c !== b && (isAlone || c.textContent.trim() === alone)) { c.setAttribute('aria-pressed', 'false'); c.classList.remove('ai'); } });
  });
}
const pickedAll = (box) => $$('.chip[aria-pressed="true"]', box).map((c) => c.dataset.v);
const picked = (box) => { const b = box && $('.chip[aria-pressed="true"]', box); return b ? b.dataset.v : null; };

const micHTML = (what) => `<button class="mic" id="mic">${MIC}<span>Tap and say ${what}</span></button>
  <textarea id="dict" class="field" placeholder="What you said shows up here. You can also type, or use the microphone on your keyboard."></textarea>
  <button type="button" class="btn sec" id="fillai" disabled>Fill in the answers from what I said</button>
  <div class="small" id="fillmsg" style="margin-top: -8px">When you stop talking, the app fills in the answers below. Check them before saving. Do not say residents' names.</div>`;
// Speech to text, where the phone's browser supports it. When talking stops, the answers get filled in.
function wireMic(what, mode) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, filledFor = '';
  const fill = async () => {
    const text = $('#dict').value.trim();
    if (text.length < 3 || text === filledFor) return;
    filledFor = text;
    $('#fillai').disabled = true; $('#fillmsg').textContent = 'Reading what you said…';
    try {
      const n = applyAnswers(await API.fillAnswers({ mode, text, options: formOptions() }));
      if (n && $('#msg')) $('#msg').innerHTML = '';   // clears an old "tap what happened" message
      $('#fillmsg').innerHTML = n ? `<b>Filled in ${n} answer${n === 1 ? '' : 's'}</b>, marked with an orange ring. Check them before saving.`
        : 'Nothing below matched what you said. Tap the answers yourself.';
    } catch (e) { filledFor = ''; $('#fillmsg').textContent = 'The answers could not be filled in right now. Tap them yourself.'; }
    $('#fillai').disabled = !$('#dict').value.trim();
  };
  $('#dict').addEventListener('input', () => { $('#fillai').disabled = !$('#dict').value.trim(); });
  $('#fillai').onclick = fill;
  $('#mic').onclick = () => {
    if (!SR) { $('#dict').focus(); toast('Tap the microphone on your keyboard to talk.'); return; }
    if (rec) { rec.stop(); return; }
    rec = new SR(); rec.continuous = true; rec.interimResults = false; rec.lang = 'en-US';
    const before = $('#dict').value;
    let said = '';
    rec.onresult = (ev) => { for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) said += ev.results[i][0].transcript + ' '; $('#dict').value = (before ? before + ' ' : '') + said.trim(); $('#fillai').disabled = false; };
    rec.onend = () => { rec = null; $('#mic').classList.remove('on'); $('#mic span').textContent = `Tap and say ${what}`; if (said.trim()) fill(); };
    rec.onerror = (ev) => { if (ev.error === 'not-allowed') toast('Allow the microphone for this site, or use the microphone on your keyboard.', 4000); };
    rec.start(); $('#mic').classList.add('on'); $('#mic span').textContent = 'Listening… tap to stop';
  };
}
// The choices on screen, sent along so the answers come back in the same words.
// Typing in a filled box removes its orange ring.
document.addEventListener('input', (e) => { if (e.target.classList && e.target.classList.contains('ai')) e.target.classList.remove('ai'); });
const chipTexts = (sel) => $$(`${sel} .chip`).map((c) => c.textContent.trim());
function formOptions() {
  const firstCommit = $('.commit [data-c]');
  return { roles: chipTexts('#role'), outcomes: chipTexts('#outcome'), commitments: $$('.commit > .label').map((l) => l.textContent.trim()),
    answers: firstCommit ? $$('.chip', firstCommit).map((c) => c.textContent.trim()) : [] };
}
// Puts the returned answers on the form. Never changes an answer the volunteer already gave. Returns how many it filled.
function applyAnswers(a) {
  let n = 0;
  const mark = (el) => { el.classList.add('ai'); n++; };
  const chipIn = (box, label) => {
    if (!box || label === null || label === undefined || picked(box) !== null) return;
    const c = $$('.chip', box).find((x) => x.textContent.trim() === String(label));
    if (c) { c.setAttribute('aria-pressed', 'true'); mark(c); }
  };
  const field = (sel, v) => { const el = $(sel); if (el && v && !el.value.trim()) { el.value = v; mark(el); } };
  const yes = (v) => (v === true ? 'Yes' : v === false ? 'No' : null);
  field('#cname', a.contact_name); chipIn($('#role'), a.contact_role);
  // What happened takes several answers; fill them only when the volunteer has tapped none.
  const outs = (a.outcomes || (a.outcome ? [a.outcome] : [])).filter((x) => x !== 'No answer or closed' || (a.outcomes || []).length <= 1);
  if ($('#outcome') && !pickedAll($('#outcome')).length) outs.forEach((label) => {
    const c = $$('#outcome .chip').find((x) => x.textContent.trim() === label);
    if (c) { c.setAttribute('aria-pressed', 'true'); mark(c); }
  });
  (a.commitments || []).forEach((c) => {
    const box = $$('.commit').find((x) => $('.label', x).textContent.trim() === c.item);
    chipIn(box && $('[data-c]', box), c.answer);
  });
  if ((a.commitments || []).length) refreshCheckins();
  field('#left', a.left_behind); chipIn($('#back'), a.come_back); field('#follow', a.follow_up_by);
  if (a.follow_up_by) field('#nsdesc', 'Follow up');
  chipIn($('#openvisit'), a.open_to_a_visit); chipIn($('#apptreq'), yes(a.appointment_required));
  chipIn($('#campaign'), yes(a.open_to_a_campaign)); chipIn($('#collab'), yes(a.interested_in_collaborating));
  if ($('#slots') && !$('.slot[aria-pressed="true"]') && !$('#exact .exact')) {
    (a.open_slots || []).forEach((k) => { const b = $(`.slot[data-slot="${k}"]`); if (b) { b.setAttribute('aria-pressed', 'true'); mark(b); } });
    const DAYNAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    (a.exact_times || []).forEach((t) => {
      if (!DAYNAMES.includes(t.day) || !/^\d\d:\d\d$/.test(t.from || '') || !/^\d\d:\d\d$/.test(t.to || '')) return;
      $('#addexact').click();
      const row = $$('#exact .exact').pop(), [from, to] = row.querySelectorAll('input');
      row.querySelector('select').value = DAYNAMES.indexOf(t.day); from.value = t.from; to.value = t.to; mark(row);
    });
  }
  field('#timenotes', a.time_notes); field('#apptday', a.appointment_date); field('#appttime', a.appointment_time);
  return n;
}

const contactHTML = (LK) => `<div><div class="label">Who did you talk to?</div>
  <input id="cname" class="field" placeholder="Name (first name is fine)" autocomplete="off">
  <div class="chips" id="role" style="margin-top: 10px">${LK.roles.filter((r) => !/Volunteer|Resident/.test(r.person_role_name)).map((r) => chip(r.person_role_name, false, `data-v="${r.person_role_id}"`)).join('')}</div></div>`;
async function saveContact(placeId) {
  const cname = $('#cname').value.trim();
  if (!cname) return null;
  return API.addContact({ p_place: placeId, p_name: cname, p_person_role_id: picked($('#role')) ? +picked($('#role')) : null });
}

// When the place is open to a visit: the grid fills whole time blocks; extra rows hold one day and time range each.
const hoursHTML = () => `<div><div class="label">When are they open to a visit?</div><div class="small">Tap every time that works for them. Skip this if it did not come up.</div>
  <div class="slotgrid" id="slots"><span></span><b>Morning</b><b>Afternoon</b><b>Evening</b>
    ${['wkday', 'wkend'].map((d) => `<b>${d === 'wkday' ? 'Weekdays' : 'Weekends'}</b>` + ['morning', 'afternoon', 'evening'].map((p) => `<button type="button" class="slot" data-slot="${d}-${p}" aria-pressed="false" aria-label="${d === 'wkday' ? 'Weekday' : 'Weekend'} ${p}s"></button>`).join('')).join('')}</div>
  <div id="exact"></div><button type="button" class="linkbtn" id="addexact">+ Add a specific day and time</button>
  <input id="timenotes" class="field" placeholder="Notes about visit times, such as: closed the last Wednesday of the month" style="margin-top: 8px">
  <div class="label" style="margin-top: 12px">Appointment, if one was set</div>
  <div style="display: flex; gap: 8px"><input id="apptday" class="field" type="date" style="flex: 1; min-width: 0"><input id="appttime" class="field" type="time" style="flex: 1; min-width: 0"></div></div>`;
function wireHours() {
  const SLOT = { morning: ['08:00', '12:00'], afternoon: ['12:00', '17:00'], evening: ['17:00', '20:00'] };
  const DAYS = { wkday: [1, 2, 3, 4, 5], wkend: [0, 6] };
  const DAYNAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  $('#slots').onclick = (e) => { const b = e.target.closest('.slot'); if (b) { b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') !== 'true'); b.classList.remove('ai'); } };
  $('#addexact').onclick = () => {
    const row = document.createElement('div'); row.className = 'exact';
    row.innerHTML = `<select class="field" aria-label="Day">${DAYNAMES.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select>
      <input class="field" type="time" value="10:00" aria-label="From"><span>to</span><input class="field" type="time" value="13:00" aria-label="Until">
      <button type="button" class="iconbtn x" aria-label="Remove this time">&#215;</button>`;
    row.querySelector('.x').onclick = () => row.remove();
    $('#exact').appendChild(row);
  };
  // Returns the answers, or { error } with a plain message.
  return () => {
    const out = [];
    $$('.slot[aria-pressed="true"]').forEach((b) => { const [d, p] = b.dataset.slot.split('-'); DAYS[d].forEach((day) => out.push({ day_of_week: day, starts_at: SLOT[p][0], ends_at: SLOT[p][1] })); });
    for (const r of $$('#exact .exact')) {
      const [sel, from, to] = [r.querySelector('select'), ...r.querySelectorAll('input')];
      if (!from.value || !to.value || to.value <= from.value) return { error: 'Each specific time needs an end time later than its start time.' };
      out.push({ day_of_week: +sel.value, starts_at: from.value, ends_at: to.value });
    }
    if ($('#appttime').value && !$('#apptday').value) return { error: 'Add the appointment day, or clear the time.' };
    return { p_windows: out, p_visit_time_notes: $('#timenotes').value.trim() || null,
      p_appointment_at: $('#apptday').value ? new Date(`${$('#apptday').value}T${$('#appttime').value || '09:00'}`).toISOString() : null };
  };
}

// The visit questions, used on route stops and for visits logged on their own.
const visitFieldsHTML = (LK) => `${micHTML('what happened')}${contactHTML(LK)}
  <div><div class="label">What happened?</div><div class="small">Tap all that apply.</div><div class="chips" id="outcome">${LK.outcomes.map((o) => chip(o.visit_outcome_name.replace(/ \(see Commitments\)/, ''), false, `data-v="${o.visit_outcome_id}"`)).join('')}</div></div>
  <div><div class="label">What did they agree to?</div><div class="small">Skip any that did not come up.</div>
    ${commitRowsHTML(LK)}</div>
  <div><div class="label">What did you leave behind?</div><input id="left" class="field" placeholder="Flyer, poster, sign-up sheet"></div>
  <div><div class="label">When should someone come back?</div><div class="chips" id="back">${['This week', 'Next week', 'Later', 'No need'].map((x) => chip(x, false, `data-v="${x}"`)).join('')}</div></div>
  ${hoursHTML()}
  <div><div class="label">General notes</div><textarea id="notes" class="field" placeholder="Anything else about this visit"></textarea></div>
  ${warmthHTML()}${nextStepHTML()}`;
// Commitments: one row per kind, with Agreed, Maybe, and Declined. Agreed or Maybe opens a check-in under it,
// filled in from the usual wording and days, which the volunteer can reword, re-date, or clear.
const commitRowsHTML = (LK) => LK.commitments.map((c) => `<div class="commit" data-txt="${esc(c.check_in_text || '')}" data-days="${c.check_in_days ?? ''}">
  <div class="label">${esc(c.commitment_name)}</div><div class="chips" data-c="${c.commitment_id}">
  ${LK.answers.map((a) => chip(a.commitment_answer_name, false, `data-v="${a.commitment_answer_id}" data-a="${esc(a.commitment_answer_name)}"`)).join('')}</div>
  <div class="checkin" hidden><div class="small">Check-in, added to next steps. Change it, or clear it if none is needed.</div>
    <input class="field cktext" autocomplete="off" aria-label="Check-in">
    <div style="display: flex; align-items: center; gap: 8px; margin-top: 6px"><span class="small" style="white-space: nowrap">Due date</span><input class="field ckdate" type="date" style="flex: 1; min-width: 0" aria-label="Due date"></div>
    <div class="small cknote"></div></div></div>`).join('');
const commitsSectionHTML = (LK) => `<div><div class="label">Did they agree to anything?</div><div class="small">Skip any that did not come up.</div>${commitRowsHTML(LK)}</div>`;
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysOut = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDay(d); };
// Shows or hides each check-in to match its answer, filling it in unless the volunteer already changed it.
function refreshCheckins() {
  $$('.commit').forEach((row) => {
    const box = $('[data-c]', row), on = $('.chip[aria-pressed="true"]', box), ck = $('.checkin', row);
    if (!ck) return;
    const ans = on ? on.dataset.a : null;
    ck.hidden = !(ans === 'Agreed' || ans === 'Maybe');
    if (ck.hidden || ck.dataset.edited) return;
    const name = $('.label', row).textContent.trim();
    const days = ans === 'Maybe' ? 7 : (row.dataset.days === '' ? null : +row.dataset.days);
    $('.cktext', ck).value = ans === 'Maybe' ? `Follow up on the maybe: ${name.toLowerCase()}` : (row.dataset.txt || 'Follow up on what they agreed to');
    $('.ckdate', ck).value = days === null ? '' : daysOut(days);
    $('.cknote', ck).textContent = days === null ? 'Pick the due date.' : '';
  });
}
function wireCommitments() {
  $$('.commit [data-c]').forEach((box) => { singleChoice(box); box.addEventListener('click', () => setTimeout(refreshCheckins, 0)); });
  $$('.commit .checkin').forEach((ck) => ck.addEventListener('input', () => { ck.dataset.edited = '1'; $('.cknote', ck).textContent = ''; }));
}
// The commitments to save, each with its check-in; { error } when a check-in has words but no date.
function readCommitments() {
  const out = [];
  for (const row of $$('.commit')) {
    const box = $('[data-c]', row), a = picked(box);
    if (!a) continue;
    const item = { commitment_id: +box.dataset.c, commitment_answer_id: +a };
    const ck = $('.checkin', row);
    if (ck && !ck.hidden) {
      item.check_in = $('.cktext', ck).value.trim();
      item.due_on = $('.ckdate', ck).value || null;
      if (item.check_in && !item.due_on) return { error: `Pick a due date for the ${$('.label', row).textContent.trim().toLowerCase()} check-in, or clear it.`, focus: '.commit .checkin:not([hidden]) .ckdate' };
    }
    out.push(item);
  }
  return { list: out };
}
// Wires the visit questions; returns a function that gives the log_visit answers or { error }.
function wireVisitFields() {
  ['#role', '#back', '#nstype'].forEach((s) => singleChoice($(s)));
  wireWarmth();
  multiChoice($('#outcome'), 'No answer or closed');
  wireCommitments();
  wireMic('what happened', 'visit');
  const hours = wireHours();
  return () => {
    const outcomes = pickedAll($('#outcome'));
    if (!outcomes.length) return { error: 'Tap what happened before saving.', focus: '#outcome' };
    const h = hours(); if (h.error) return h;
    const cm = readCommitments(); if (cm.error) return cm;
    return { p_visit_outcome_ids: outcomes.map(Number), p_commitments: cm.list,
      p_left_behind: $('#left').value.trim() || null, p_when_to_come_back: picked($('#back')), p_visit_notes: $('#notes').value.trim() || null,
      p_visit_dictation: $('#dict').value.trim() || null, ...h };
  };
}

// The answers a call or a message records about visiting and working together.
const answerFieldsHTML = () => `<div><div class="label">Are they open to a visit?</div><div class="chips" id="openvisit">${['Yes', 'Maybe', 'No'].map((x) => chip(x, false, `data-v="${x}"`)).join('')}</div></div>
  <div><div class="label">Do visitors need an appointment?</div><div class="chips" id="apptreq">${chip('Yes', false, 'data-v="1"')}${chip('No', false, 'data-v="0"')}</div></div>
  ${hoursHTML()}
  <div><div class="label">Open to a campaign at their place?</div><div class="small">Such as a poster, a voter sign-up table, or an event.</div><div class="chips" id="campaign">${chip('Yes', false, 'data-v="1"')}${chip('No', false, 'data-v="0"')}</div></div>
  <div><div class="label">Interested in working together?</div><div class="chips" id="collab">${chip('Yes', false, 'data-v="1"')}${chip('No', false, 'data-v="0"')}</div></div>`;
function wireAnswerFields(what) {
  ['#role', '#openvisit', '#apptreq', '#campaign', '#collab'].forEach((s) => singleChoice($(s)));
  wireMic(what, CTX.mode);
  const hours = wireHours();
  const yn = (s) => (picked($(s)) === null ? null : picked($(s)) === '1');
  return () => {
    const h = hours(); if (h.error) return h;
    return { p_open_to_a_visit: picked($('#openvisit')), p_appointment_required: yn('#apptreq'), p_open_to_a_campaign: yn('#campaign'),
      p_interested_in_collaborating: yn('#collab'), ...h };
  };
}

// Creates the volunteer's record the first time they do anything; a wrong code sends them back to the code screen.
// On a new phone, volunteers whose names start the same way are offered first, so one person keeps one record.
async function ensureJoined(msgBox) {
  if (ME) return true;
  const name = $('#name').value.trim().replace(/\s+/g, ' ');
  const err = (t) => { $(msgBox).innerHTML = `<div class="err">${esc(t)}</div>`; $('#name').focus(); return false; };
  if (name.length < 2) return err('Type your first and last name.');
  store.set('name', name);
  const code = store.get('code', '');
  try {
    if (!(await API.session())) await API.signInAnonymously();
    const matches = await API.nameMatches(code, name);
    let pick = null;
    if (matches.length) {
      const i = await pickBox('Is this you?', 'If you have used this app before, pick your name so your entries stay together.',
        matches.map((m) => m.full_name), "No, I'm someone new");
      if (i >= 0) pick = matches[i].person_id;
    }
    if (!pick && name.split(' ').length < 2) return err('Type your first and last name.');
    await API.join(code, name, pick);
    ME = await API.me();
    if (!ME) throw new Error('Not signed in');
    return true;
  } catch (e) {
    if (/Wrong sign-in code/i.test(e.message)) { SCREENS.code(plain(e)); return false; }
    $(msgBox).innerHTML = `<div class="err">${esc(plain(e))}</div>`;
    return false;
  }
}

// The call form's phone area: the number with Copy and Call, or a box to add a number that was looked up.
function phoneHTML(p) {
  if (p.place_phone) return `<div class="phonebox"><span class="phonenum" id="phonenum">${esc(p.place_phone)}</span>
    <button type="button" class="btn-sm" id="copyphone">Copy</button>
    <a class="callnow" href="tel:${esc(p.place_phone.replace(/[^0-9+]/g, ''))}">Call</a></div>`;
  const q = encodeURIComponent([p.place_name, p.street_address, p.city, 'phone'].filter(Boolean).join(' '));
  return `<div class="phonebox add"><div class="small" style="width: 100%">No phone number on file.
      <a href="https://www.google.com/search?q=${q}" target="_blank" rel="noopener">Look it up on the web</a>, then add it here.</div>
    <input id="newphone" class="field" type="tel" placeholder="404-555-0123" style="flex: 1; min-width: 0" autocomplete="off">
    <button type="button" class="btn-sm" id="savephone">Add</button>
    <div id="phonemsg" style="width: 100%"></div></div>`;
}
// Checks OpenStreetMap once for this place's number and puts it in the box for the volunteer to confirm.
async function findPhone(p) {
  if (!p.latitude || !p.longitude) return;
  $('#phonemsg').innerHTML = '<div class="small" style="margin-top: 6px">Checking OpenStreetMap for a number…</div>';
  let hit = null;
  try {
    const near = (x) => Math.hypot(x.lat - p.latitude, (x.lng - p.longitude) * Math.cos(p.latitude * Math.PI / 180)) * 69 * 5280;  // feet
    hit = (await API.findOnMap(p.place_name, p.latitude, p.longitude)).filter((x) => x.phone && near(x) < 500).sort((a, b) => near(a) - near(b))[0];
  } catch (e) { /* the web link still works */ }
  if (!$('#newphone') || !$('#phonemsg')) return;   // left the screen, or a number was already added
  if (hit && !$('#newphone').value.trim()) {
    $('#newphone').value = hit.phone; $('#newphone').classList.add('ai');
    $('#phonemsg').innerHTML = `<div class="small" style="margin-top: 6px">Found on OpenStreetMap for ${esc(hit.name)}. Check it, then tap Add.</div>`;
  } else $('#phonemsg').innerHTML = hit ? '' : '<div class="small" style="margin-top: 6px">OpenStreetMap has no number for this place.</div>';
}
function wirePhone(p) {
  if ($('#copyphone')) $('#copyphone').onclick = async () => {
    // Copies the number, for volunteers who call from another phone or app.
    const num = p.place_phone;
    try { await navigator.clipboard.writeText(num); }
    catch (e) { const r = document.createRange(); r.selectNodeContents($('#phonenum')); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); document.execCommand('copy'); }
    $('#copyphone').textContent = 'Copied'; toast(`Copied ${num}`);
    setTimeout(() => { if ($('#copyphone')) $('#copyphone').textContent = 'Copy'; }, 2000);
  };
  if ($('#savephone')) {
    const save = async () => {
      $('#savephone').disabled = true;
      try {
        // A new place is not on our list yet, so its number is kept with it until the call is saved.
        p.place_phone = p.is_new ? $('#newphone').value.trim() : await API.setPlacePhone({ p_place_id: p.place_id, p_place_phone: $('#newphone').value });
        $('#phonearea').innerHTML = phoneHTML(p); wirePhone(p); toast(p.is_new ? 'The number is saved with this place when you save the call.' : 'Phone number saved for everyone.');
      } catch (e) { $('#savephone').disabled = false; $('#phonemsg').innerHTML = `<div class="err" style="margin-top: 6px">${esc(plain(e))}</div>`; }
    };
    $('#savephone').onclick = save;
    $('#newphone').onkeydown = (e) => { if (e.key === 'Enter') save(); };
    findPhone(p);
  }
}

// The message form's contact card: email, contact form, phone for texts, and website.
// Each has Copy and a button that opens it; a blank one gets a box to add it (blanks only).
const CONTACT = {
  email: { label: 'Email', field: 'place_email', type: 'email', ph: 'info@example.org', open: (v) => `mailto:${v}`, go: 'Write email', sent: 'Email' },
  contact_form: { label: 'Contact form', field: 'place_contact_form_url', type: 'url', ph: 'https://example.org/contact', open: (v) => v, go: 'Open form', sent: 'Web form',
    hint: 'If their website has a contact page, paste its address.' },
  phone: { label: 'Phone, for texts', field: 'place_phone', type: 'tel', ph: '404-555-0123', open: (v) => `sms:${v.replace(/[^0-9+]/g, '')}`, go: 'Text', sent: 'Text' },
};
function contactCardHTML(p) {
  const q = (what) => encodeURIComponent([p.place_name, p.street_address, p.city, what].filter(Boolean).join(' '));
  const row = (k) => {
    const c = CONTACT[k], v = p[c.field];
    if (v) return `<div class="crow"><div class="clabel">${c.label}</div><div class="cval" data-val="${k}">${esc(v)}</div>
      <div class="cline" style="margin-top: 8px"><button type="button" class="btn-sm" data-copy="${k}">Copy</button>
      <a class="btn-sm go" data-sent="${c.sent}" href="${esc(c.open(v))}"${k === 'contact_form' ? ' target="_blank" rel="noopener"' : ''}>${c.go}</a></div></div>`;
    return `<div class="crow"><div class="clabel">${c.label}</div>${c.hint ? `<div class="small">${c.hint}</div>` : ''}
      <div class="cline"><input class="field" type="${c.type}" data-new="${k}" placeholder="${c.ph}" autocomplete="off" style="flex: 1; min-width: 0">
      <button type="button" class="btn-sm" data-add="${k}">Add</button></div><div data-msg="${k}"></div></div>`;
  };
  const missing = !p.place_email || !p.place_contact_form_url;
  return `<div class="contactcard">${row('email')}${row('contact_form')}${row('phone')}
    ${p.place_website ? `<div class="crow"><div class="clabel">Website</div><a href="${esc(/^https?:/i.test(p.place_website) ? p.place_website : 'https://' + p.place_website)}" target="_blank" rel="noopener">${esc(p.place_website)}</a></div>` : ''}
    ${missing ? `<div class="small">Missing something? <a href="https://www.google.com/search?q=${q('email contact')}" target="_blank" rel="noopener">Look it up on the web</a>, then add it above.</div>` : ''}</div>`;
}
function wireContactCard(p) {
  const card = $('.contactcard'); if (!card) return;
  card.onclick = async (e) => {
    const copy = e.target.closest('[data-copy]'), add = e.target.closest('[data-add]'), go = e.target.closest('[data-sent]');
    if (copy) {
      const v = p[CONTACT[copy.dataset.copy].field];
      try { await navigator.clipboard.writeText(v); } catch (err) { const r = document.createRange(); r.selectNodeContents($(`[data-val="${copy.dataset.copy}"]`)); getSelection().removeAllRanges(); getSelection().addRange(r); document.execCommand('copy'); }
      copy.textContent = 'Copied'; toast(`Copied ${v}`); setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
    }
    if (go && $('#mtype') && picked($('#mtype')) === null) {
      // Opening the email, text, or form also answers "How was it sent?"
      const c = $$('#mtype .chip').find((x) => x.textContent.trim() === go.dataset.sent);
      if (c) c.setAttribute('aria-pressed', 'true');
    }
    if (add) {
      const k = add.dataset.add, box = $(`[data-new="${k}"]`), msg = $(`[data-msg="${k}"]`);
      add.disabled = true;
      try {
        const what = CONTACT[k].label.replace(', for texts', '');
        if (p.is_new) {
          // A new place is not on our list yet, so the detail is kept with it until the message is saved.
          p[CONTACT[k].field] = box.value.trim();
          if (k !== 'phone') p.pending = { ...(p.pending || {}), [k]: box.value.trim() };
        } else p[CONTACT[k].field] = k === 'phone' ? await API.setPlacePhone({ p_place_id: p.place_id, p_place_phone: box.value })
          : await API.setPlaceContact({ p_place_id: p.place_id, p_kind: k, p_value: box.value });
        card.outerHTML = contactCardHTML(p); wireContactCard(p); toast(p.is_new ? `${what} is saved with this place when you save the message.` : `${what} saved for everyone.`);
      } catch (err) { add.disabled = false; msg.innerHTML = `<div class="err" style="margin-top: 6px">${esc(plain(err))}</div>`; }
    }
  };
  card.onkeydown = (e) => { if (e.key === 'Enter' && e.target.dataset.new) $(`[data-add="${e.target.dataset.new}"]`).click(); };
}

// ---------- Next steps: what someone should do at a place later ----------
const STEP_FOR_MODE = { visit: 'Visit', call: 'Call', message: 'Message' };
const nextStepHTML = () => `<div><div class="label">Add a next step (optional)</div>
  <div class="small">Something someone should do here later. It shows up for everyone until it is done.</div>
  <input id="nsdesc" class="field" placeholder="Ask the pastor about Sunday announcements" style="margin-top: 8px" autocomplete="off">
  <div class="chips" id="nstype" style="margin-top: 8px">${['Visit', 'Call', 'Message'].map((t) => chip(t, false, `data-v="${t}"`)).join('')}${chip('Any way', false, 'data-v="Any"')}</div>
  <div style="display: flex; align-items: center; gap: 8px; margin-top: 8px"><span class="small" style="white-space: nowrap">Do it by</span><input id="follow" class="field" type="date" style="flex: 1; min-width: 0"></div>
  <div class="small" id="follownote" style="margin-top: 4px"></div></div>`;
// Returns null when the volunteer left it blank, { error } when half filled, or the step.
function readNextStep() {
  if (!$('#nsdesc')) return null;
  const desc = $('#nsdesc').value.trim(), due = $('#follow').value, type = picked($('#nstype'));
  if (!desc && !due && !type) return null;
  if (!due) return { error: 'Pick a date for the next step, or clear it.', focus: '#follow' };
  return { p_step_type: type || 'Any', p_place_next_step_description: desc || 'Follow up', p_due_on: due };
}
// Saves the next step after the visit, call, or message is saved. A failure here does not undo the entry.
async function saveNextStep(ns, placeId, eventId, contactId) {
  if (!ns) return;
  try { await API.addNextStep({ p_place_id: placeId, p_person_id_contact: contactId || null, p_event_id_created_from: eventId || null, ...ns }); }
  catch (e) { toast('Saved, but the next step was not: ' + plain(e), 5000); }
}
// "Overdue since Oct 26 '26", "Today", "Tomorrow", or "Dec 18 '26".
function dueLabel(s) {
  const d = new Date(s.due_on + 'T12:00:00'), t = new Date(); t.setHours(12, 0, 0, 0);
  const shortDate = `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} '${String(d.getFullYear()).slice(2)}`;
  if (s.days_late > 0) return `<span class="pill over">Overdue since ${shortDate}</span>`;
  const n = Math.round((d - t) / 86400000);
  return `<span class="pill due">${n <= 0 ? 'Today' : n === 1 ? 'Tomorrow' : shortDate}</span>`;
}
const stepPlace = (s) => ({ place_id: s.place_id, place_name: s.place_name, street_address: s.street_address, city: s.city,
  place_phone: s.place_phone, latitude: s.latitude, longitude: s.longitude });
// "Last contact Dec 20" from the most recent visit, call, or message at the place.
const lastContactLabel = (s) => (s.last_contact_at ? ` · last contact ${new Date(s.last_contact_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : '');
// The list's order: organizers' top priorities, then the most recent contact, then the due date.
const stepOrder = (a, b) => (!!b.starred - !!a.starred) || ((b.last_contact_at || '') > (a.last_contact_at || '') ? 1 : (b.last_contact_at || '') < (a.last_contact_at || '') ? -1 : 0)
  || String(a.due_on || '9999').localeCompare(String(b.due_on || '9999')) || String(a.place_name).localeCompare(String(b.place_name));
const stepRowHTML = (s, i, withPlace = true) => `<div class="steprow" data-i="${i}"><button type="button" class="stepmain">
  ${s.starred ? '<span class="pill star">&#9733; Top priority</span>' : ''}${s.warmth === 'Hot' || s.warmth === 'Warm' ? `<span class="pill w${s.warmth.toLowerCase()}">${s.warmth}</span>` : ''}${dueLabel(s)}<span class="sp">${withPlace ? esc(s.place_name) : esc(s.place_next_step_description)}</span>
  <span class="sd">${s.step_type === 'Any' ? 'Any way' : s.step_type}${withPlace ? ' · ' + esc(s.place_next_step_description) : ''}${s.contact_name ? ` · ask for ${esc(s.contact_name)}` : ''}${lastContactLabel(s)}</span></button><div class="stepacts" hidden></div></div>`;
// A list of next steps that shows the first few and expands. onPick(step, mode) opens the right form.
// A list of next steps, Hot first, that shows the first few and expands. Once expanded, it can be narrowed
// to one area or kind of place, or shown on a map. onPick(step, mode) opens the right form.
const WARM_COLOR = { Hot: '#D85A30', Warm: '#EF9F27', Cold: '#888780' };
function renderSteps(box, allSteps, { title, show = 3, onPick, actions = true }) {
  if (!box) return;
  if (!allSteps.length) { box.innerHTML = ''; return; }
  let all = false, area = '', kind = '', mapOn = false, map = null;
  const warm = new Set(['Hot', 'Warm', 'Cold']);   // which warmths to show; tap to turn each on or off
  const uniq = (k) => [...new Set(allSteps.map((x) => x[k]).filter(Boolean))].sort();
  const modesFor = (s) => (s.step_type === 'Any' ? ['visit', 'call', 'message'] : [Object.keys(STEP_FOR_MODE).find((m) => STEP_FOR_MODE[m] === s.step_type)]);
  const draw = () => {
    const steps = allSteps.filter((x) => (!area || x.neighborhood_or_town_name === area) && (!kind || x.place_group_name === kind) && warm.has(x.warmth || 'Cold'));
    const list = all ? steps : steps.slice(0, show);
    const filters = all && allSteps.length > show && allSteps[0].place_group_name !== undefined;
    box.innerHTML = `<div class="stepcard"><div class="steptitle">${title} <span class="mut">· ${steps.length} open</span></div>
      ${filters ? `<div class="chips" id="${box.id}-warm" style="margin-top: 8px">${['Hot', 'Warm', 'Cold'].map((w) => chip(w, warm.has(w), `data-w="${w}"`)).join('')}</div>
        <div class="stepfilters">
        <select id="${box.id}-area" class="field" aria-label="Area"><option value="">All areas</option>${uniq('neighborhood_or_town_name').map((v) => `<option${v === area ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <select id="${box.id}-kind" class="field" aria-label="Kind of place"><option value="">All kinds of places</option>${uniq('place_group_name').map((v) => `<option${v === kind ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <button type="button" class="btn-sm" id="${box.id}-map">${mapOn ? 'Hide map' : 'Map'}</button></div>
        ${mapOn ? `<div id="${box.id}-mapbox" class="stepmap"></div><div class="small">Red is Hot, amber is Warm, gray is Cold. Tap a pin for the place.</div>` : ''}` : ''}
      ${list.map((s, i) => stepRowHTML(s, i)).join('')}
      ${steps.length > show ? `<button type="button" class="linkbtn" id="${box.id}-more">${all ? 'Show fewer' : `See all ${steps.length}`}</button>` : ''}</div>`;
    const more = $(`#${box.id}-more`); if (more) more.onclick = () => { all = !all; if (!all) { area = kind = ''; mapOn = false; ['Hot', 'Warm', 'Cold'].forEach((w) => warm.add(w)); } draw(); };
    if (filters) {
      $(`#${box.id}-area`).onchange = (e) => { area = e.target.value; draw(); };
      $(`#${box.id}-kind`).onchange = (e) => { kind = e.target.value; draw(); };
      $(`#${box.id}-map`).onclick = () => { mapOn = !mapOn; draw(); };
      $(`#${box.id}-warm`).onclick = (e) => { const c = e.target.closest('.chip'); if (!c) return; const w = c.dataset.w; if (warm.has(w)) warm.delete(w); else warm.add(w); draw(); };
    }
    if (mapOn && $(`#${box.id}-mapbox`) && window.L) {
      // One pin per step, colored by how warm the place is; a pin opens the same choices as its row.
      map = window.L.map(`${box.id}-mapbox`);
      window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
      const pts = [];
      steps.forEach((s) => {
        if (!s.latitude || !s.longitude) return;
        const mk = window.L.circleMarker([s.latitude, s.longitude], { radius: 8, color: '#FFFFFF', weight: 2, fillColor: WARM_COLOR[s.warmth] || WARM_COLOR.Cold, fillOpacity: 1 }).addTo(map);
        mk.bindPopup(`<b>${esc(s.place_name)}</b><br>${esc(s.place_next_step_description)}<br>${modesFor(s).map((m) => `<button type="button" class="btn-sm" data-pick="${s.place_next_step_id}" data-m="${m}" style="margin-top: 6px">${MODE[m].verb}</button>`).join(' ')}`);
        pts.push([s.latitude, s.longitude]);
      });
      if (pts.length) map.fitBounds(pts, { padding: [20, 20], maxZoom: 15, animate: false }); else map.setView([33.749, -84.388], 11);
      $(`#${box.id}-mapbox`).addEventListener('click', (e) => {
        const b = e.target.closest('[data-pick]'); if (!b) return;
        onPick(steps.find((x) => x.place_next_step_id === +b.dataset.pick), b.dataset.m);
      });
    }
    $$('.steprow', box).forEach((row) => {
      const s = list[+row.dataset.i];
      $('.stepmain', row).onclick = () => {
        if (!actions) return onPick(s, Object.keys(STEP_FOR_MODE).find((m) => STEP_FOR_MODE[m] === s.step_type) || CTX.mode);
        const acts = $('.stepacts', row);
        if (!acts.hidden) { acts.hidden = true; return; }
        acts.innerHTML = modesFor(s).map((m) => `<button type="button" class="btn-sm" data-m="${m}">${MODE[m].verb}</button>`).join('')
          + '<button type="button" class="btn-sm quiet" data-ch="1">Change</button><button type="button" class="btn-sm quiet" data-nn="1">Not needed</button>'
          + (ME && ME.person_type === 'organizer' ? `<button type="button" class="btn-sm quiet" data-star="1">${s.starred ? 'Remove top priority' : '&#9733; Top priority'}</button>` : '');
        acts.hidden = false;
        acts.onclick = async (e) => {
          const b = e.target.closest('button'); if (!b) return;
          if (b.dataset.m) return onPick(s, b.dataset.m);
          if (b.dataset.ch) return changeStepForm(acts, s, draw);
          b.disabled = true;
          // Organizers only: a top priority stays at the top of everyone's list until it is done or unstarred.
          if (b.dataset.star) {
            try { await API.starNextStep({ p_place_next_step_id: s.place_next_step_id, p_on: !s.starred }); }
            catch (err) { b.disabled = false; return toast(plain(err), 4000); }
            s.starred = !s.starred; allSteps.sort(stepOrder); toast(s.starred ? 'Marked top priority for everyone.' : 'No longer top priority.'); return draw();
          }
          try { await API.markNextStepNotNeeded(s.place_next_step_id); allSteps.splice(allSteps.indexOf(s), 1); toast('Marked not needed.'); draw(); }
          catch (err) { b.disabled = false; toast(plain(err), 4000); }
        };
      };
    });
  };
  draw();
}

// Lets anyone change an open step's wording, how to do it, and its due date.
function changeStepForm(acts, s, redraw) {
  acts.onclick = null;
  acts.innerHTML = `<div class="stepedit"><input class="field" id="chdesc" value="${esc(s.place_next_step_description)}" aria-label="Next step">
    <div class="chips" id="chtype" style="margin-top: 8px">${['Visit', 'Call', 'Message'].map((t) => chip(t, s.step_type === t, `data-v="${t}"`)).join('')}${chip('Any way', s.step_type === 'Any', 'data-v="Any"')}</div>
    <div style="display: flex; align-items: center; gap: 8px; margin-top: 8px"><span class="small" style="white-space: nowrap">Due date</span><input id="chdue" class="field" type="date" value="${s.due_on}" style="flex: 1; min-width: 0"></div>
    <div style="display: flex; gap: 8px; margin-top: 8px"><button type="button" class="btn-sm" id="chsave">Save changes</button><button type="button" class="btn-sm quiet" id="chcancel">Cancel</button></div></div>`;
  singleChoice($('#chtype', acts));
  $('#chcancel', acts).onclick = () => redraw();
  $('#chsave', acts).onclick = async (e) => {
    const desc = $('#chdesc', acts).value.trim(), due = $('#chdue', acts).value, type = picked($('#chtype', acts)) || 'Any';
    if (!desc || !due) return toast('Say what needs doing and pick a due date.', 4000);
    e.target.disabled = true;
    try {
      await API.changeNextStep({ p_place_next_step_id: s.place_next_step_id, p_place_next_step_description: desc, p_due_on: due, p_step_type: type });
      Object.assign(s, { place_next_step_description: desc, due_on: due, step_type: type,
        days_late: Math.max(0, Math.round((new Date(isoDay(new Date()) + 'T12:00:00') - new Date(due + 'T12:00:00')) / 864e5)) });
      toast('Next step changed.'); redraw();
    } catch (err) { e.target.disabled = false; toast(plain(err), 4000); }
  };
}

// The place's open next steps as a checklist; the volunteer ticks the ones this entry took care of.
function loadPlaceSteps(placeId, noun) {
  API.nextStepsOpen({ p_place_id: placeId }).then((steps) => {
    const box = $('#placesteps');
    if (!steps.length || !box) return;
    box.innerHTML = `<div class="stepcard"><div class="steptitle">Did this ${noun} take care of any of these?</div>
      <div class="small" style="margin-bottom: 4px">Open next steps here. Tick the ones that are done.</div>
      ${steps.map((st) => `<label class="stepcheck"><input type="checkbox" value="${st.place_next_step_id}"${st.queued && (st.step_type === 'Any' || st.step_type === STEP_FOR_MODE[CTX.mode]) ? ' checked' : ''}>
        <span>${dueLabel(st)}${st.queued ? '<span class="pill tier1">In the queue</span>' : ''}<b>${esc(st.place_next_step_description)}</b>
        <span class="sd">${st.step_type === 'Any' ? 'Any way' : st.step_type}${st.contact_name ? ` · ask for ${esc(st.contact_name)}` : ''}</span></span></label>
        ${st.commitment_name === 'Petition box' ? `<div class="nextpick" data-for="${st.place_next_step_id}" data-c="${st.commitment_id}" hidden>
          <div class="small">Next pickup, added to next steps. Change it, or clear it if the box is gone.</div>
          <input class="field nptext" value="Pick up petition signatures" autocomplete="off" aria-label="Next pickup">
          <div style="display: flex; align-items: center; gap: 8px; margin-top: 6px"><span class="small" style="white-space: nowrap">Due date</span><input class="field npdate" type="date" value="${daysOut(30)}" style="flex: 1; min-width: 0" aria-label="Due date"></div></div>` : ''}`).join('')}</div>`;
    box.addEventListener('change', (e) => {
      const np = e.target.type === 'checkbox' && $(`.nextpick[data-for="${e.target.value}"]`, box);
      if (np) np.hidden = !e.target.checked;
    });
  }).catch(() => {});
}
// The next petition pickups to add; { error } when one has words but no date.
function readNextPickups() {
  const out = [];
  for (const np of $$('#placesteps .nextpick:not([hidden])')) {
    const desc = $('.nptext', np).value.trim(), due = $('.npdate', np).value;
    if (!desc) continue;
    if (!due) return { error: 'Pick a due date for the next petition pickup, or clear it.', focus: '#placesteps .nextpick:not([hidden]) .npdate' };
    out.push({ p_place_next_step_description: desc, p_due_on: due, p_commitment_id: +np.dataset.c, p_step_type: 'Any' });
  }
  return { list: out };
}
async function saveNextPickups(list, placeId, eventId) {
  for (const n of list) {
    try { await API.addNextStep({ p_place_id: placeId, p_event_id_created_from: eventId || null, ...n }); }
    catch (e) { toast('Saved, but the next petition pickup was not: ' + plain(e), 5000); }
  }
}
const tickedSteps = () => $$('#placesteps input:checked').map((c) => +c.value);
// Checks off the ticked steps once the entry is saved. A failure here does not undo the entry.
async function closeTickedSteps(eventId, ids) {
  if (!ids.length || !eventId) return;
  try { await API.closeNextSteps({ p_event_id: eventId, p_place_next_step_ids: ids }); }
  catch (e) { toast('Saved, but the next steps were not checked off: ' + plain(e), 5000); }
}

// How warm the contact was. The app suggests Warm or Cold from the answers until the volunteer picks.
const warmthHTML = () => `<div><div class="label">How warm was this?</div>
  <div class="small">Hot = really into it. Warm = somewhat positive. Cold = neither. Hot adds a follow-up within 30 days.</div>
  <div class="chips" id="warmth" style="margin-top: 8px">${['Hot', 'Warm', 'Cold'].map((w) => chip(w, false, `data-v="${w}"`)).join('')}</div>
  <div class="small" id="warmthnote"></div></div>`;
function wireWarmth() {
  const box = $('#warmth'); if (!box) return;
  let chosen = false;
  box.addEventListener('click', (e) => { if (e.target.closest('.chip')) { chosen = true; $('#warmthnote').textContent = ''; } });
  singleChoice(box);
  const suggest = () => {
    if (chosen) return;
    const on = (sel, label) => $$(`${sel} .chip[aria-pressed="true"]`).some((c) => c.textContent.trim() === label);
    const warm = on('#outcome', 'Agreed to something') || on('#openvisit', 'Yes') || on('#campaign', 'Yes') || on('#collab', 'Yes');
    const cold = on('#outcome', 'Not interested') || on('#outcome', 'No answer or closed') || on('#openvisit', 'No');
    const pick = warm ? 'Warm' : cold ? 'Cold' : null;
    $$('.chip', box).forEach((c) => c.setAttribute('aria-pressed', c.dataset.v === pick ? 'true' : 'false'));
    $('#warmthnote').textContent = pick ? `Suggested from your answers. Tap Hot if they were really into it.` : '';
    followFromWarmth();
  };
  document.addEventListener('click', (e) => { if (e.target.closest('#outcome, #openvisit, #campaign, #collab')) setTimeout(suggest, 0); });
  box.addEventListener('click', () => setTimeout(followFromWarmth, 0));
  // Hot and Warm fill "Do it by" with 30 days from today, unless the volunteer already picked a date.
  let autoDate = false;
  const follow = $('#follow');
  if (follow) follow.addEventListener('input', () => { autoDate = false; $('#follownote').textContent = ''; });
  function followFromWarmth() {
    if (!follow) return;
    const w = picked(box);
    if (w === 'Hot' || w === 'Warm') {
      if (follow.value && !autoDate) return;
      const d = new Date(); d.setDate(d.getDate() + 30);
      follow.value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      autoDate = true;
      $('#follownote').textContent = `Filled in because this was ${w}: follow up within 30 days. Change the date, or clear it if no follow-up is needed.`;
    } else if (autoDate) {
      follow.value = ''; autoDate = false; $('#follownote').textContent = '';
    }
  }
}
// Saves the warmth after the entry is saved. A failure here does not undo the entry.
async function saveWarmth(eventId) {
  const w = picked($('#warmth'));
  if (!w || !eventId) return;
  try { await API.setWarmth({ p_event_id: eventId, p_warmth: w }); }
  catch (e) { toast('Saved, but how warm it was was not: ' + plain(e), 5000); }
}

// ---------- The numbered call list ----------
const callPlace = (r) => ({ place_id: r.place_id, place_name: r.place_name, street_address: r.street_address, city: r.city, place_phone: r.place_phone });
const TIER = { 1: 'In the queue', 2: 'Follow-up due', 3: 'Never contacted', 4: 'Longest since contact' };
// Queued places first, then follow-ups that are due (Hot and Warm first), then never contacted, then the longest since contact.
// Anyone can claim a place for the rest of the day, so two people don't call it.
function callList(box) {
  let rows = [], show = 10;
  const draw = () => {
    if (!box) return;
    if (!rows.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="stepcard"><div class="steptitle">Who to call next <span class="mut">· ${rows.length} places, in order</span></div>
      ${rows.slice(0, show).map((r, i) => {
        const done = r.last_contact_on === isoDay(new Date());   // someone already reached out today
        const other = !done && r.claimed_by && !r.claimed_by_me;
        return `<div class="callrow${other || done ? ' taken' : ''}" data-i="${i}"><span class="num">${done ? '✓' : i + 1}</span>
          <button type="button" class="callmain"><span class="sp">${esc(r.place_name)}</span>
            <span class="sd">${r.warmth === 'Hot' || r.warmth === 'Warm' ? `<span class="pill w${r.warmth.toLowerCase()}">${r.warmth}</span>` : ''}<span class="pill tier${r.tier}">${TIER[r.tier]}</span>${r.tier <= 2 && r.why ? esc(r.why) + (r.due_on ? ` · due ${fmtDay(r.due_on)}` : '') : ''}</span>
            <span class="sd">${esc(r.place_type_name)}${r.neighborhood_or_town_name ? ' · ' + esc(r.neighborhood_or_town_name) : ''}${r.place_phone ? ' · ' + esc(r.place_phone) : ' · no phone yet'}</span>
            ${other ? `<span class="sd claimnote">Claimed today by ${esc(r.claimed_by)}</span>` : ''}</button>
          ${done ? '<span class="pill done">Contacted today</span>' : other ? '' : `<button type="button" class="btn-sm ${r.claimed_by_me ? '' : 'quiet'}" data-claim="${i}">${r.claimed_by_me ? 'Claimed ✓' : 'Claim'}</button>`}</div>`;
      }).join('')}
      ${rows.length > show ? `<button type="button" class="linkbtn" id="callmore">Show 10 more</button>` : ''}
      <div class="small" style="margin-top: 6px">Claim a place to keep it yours for the rest of today, so nobody else calls it.</div></div>`;
    if ($('#callmore')) $('#callmore').onclick = () => { show += 10; draw(); };
    box.onclick = async (e) => {
      const c = e.target.closest('[data-claim]');
      if (c) {
        const r = rows[+c.dataset.claim]; c.disabled = true;
        try {
          if (r.claimed_by_me) { await API.unclaimPlace(r.place_id); r.claimed_by = null; r.claimed_by_me = false; }
          else { await API.claimPlace(r.place_id); r.claimed_by = ME.full_name; r.claimed_by_me = true; }
        } catch (err) { toast(plain(err), 4000); rows = await API.callPriority(); }
        draw(); return;
      }
      const row = e.target.closest('.callmain'); if (!row) return;
      CTX.place = callPlace(rows[+row.closest('.callrow').dataset.i]); go('log');
    };
  };
  API.callPriority().then((r) => { rows = r; draw(); }).catch(() => {});
}
// After a saved call: the first place on the list that nobody else claimed and nobody contacted today.
async function nextCallPlace(justCalled) {
  try {
    const today = isoDay(new Date());
    const r = (await API.callPriority()).find((x) => x.place_id !== justCalled && !(x.claimed_by && !x.claimed_by_me) && x.last_contact_on !== today);
    return r ? callPlace(r) : null;
  } catch (e) { toast(plain(e), 4000); return null; }
}
const fmtDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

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
      ${ME ? '<div id="coming"></div>' : ''}
      ${route ? `<button class="btn" id="resume">Continue my route</button>` : ''}
      <div style="display: flex; flex-direction: column; gap: 10px">
        <button class="option big" data-mode="visit"><b>Log a visit</b><span>You are at a place, or just left one</span></button>
        <button class="option" data-mode="call"><b>Log a phone call</b><span>You called a place</span></button>
        <button class="option" data-mode="message"><b>Log a message</b><span>An email, web form, or text, sent or answered</span></button></div>
      <div><div class="label">Want help choosing where to go?</div>
        <button class="option" id="plan"><b>Plan a route for me</b><span>The app picks nearby places and puts them in order</span></button></div>
      ${ME && ME.person_type === 'organizer' ? `<div><div class="label">Organizers</div>
        <button class="option" id="queue"><b>Add places to the queue</b><span>Pick places on a map or list for volunteers to call, visit, or message</span></button></div>` : ''}
      <a href="https://www.mobilize.us/" target="_blank" rel="noopener" style="font-size: 13px; padding: 0 2px">Sign up for an organized event on Mobilize</a>
      <div id="msg">${msg ? `<div class="err">${esc(msg)}</div>` : ''}</div></div>`;
    if ($('#resume')) $('#resume').onclick = () => go('visit');
    if ($('#over')) $('#over').onclick = async () => {
      if (!(await confirmBox('Start over?', 'This phone forgets your sign-in. You will need your group code again. Everything you saved stays saved.', 'Start over', 'Cancel'))) return;
      await API.signOut(); ME = null; store.del('route'); store.del('skipped'); store.del('code'); go('code');
    };
    const busy = (on) => $$('.option, #plan').forEach((b) => { b.disabled = on; });
    $$('[data-mode]').forEach((b) => b.onclick = async () => {
      busy(true); const ok = await ensureJoined('#msg'); busy(false);
      if (ok) { CTX = { mode: b.dataset.mode, place: null }; go('pick'); }
    });
    $('#plan').onclick = async () => { busy(true); const ok = await ensureJoined('#msg'); busy(false); if (ok) go('nearme'); };
    if ($('#queue')) $('#queue').onclick = () => go('queue');
    // Coming up: the most urgent next steps anywhere, with what to do about each.
    if (ME) API.nextStepsOpen({}).then((steps) => renderSteps($('#coming'), steps, { title: 'Coming up',
      onPick: (st, mode) => { CTX = { mode, place: stepPlace(st) }; go('log'); } })).catch(() => {});
  },

  // ---------- Planning a route ----------
  async nearme() {
    app.innerHTML = topbar('Plan a route', { back: 'start' }) + '<div class="loading">Loading…</div>';
    let LK;
    try { LK = await lookups(); } catch (e) { app.innerHTML = topbar('Plan a route', { back: 'start' }) + `<div class="body"><div class="err">${esc(plain(e))}</div></div>`; return; }
    const HOUSES = 'Houses';
    const walkin = LK.groups.filter((g) => g.good_for_walk_ins), callfirst = LK.groups.filter((g) => !g.good_for_walk_ins);
    const PARTS = { morning: ['Morning', '08:00', '12:00'], afternoon: ['Afternoon', '12:00', '17:00'], evening: ['Evening', '17:00', '20:00'] };
    const MILES = [0.5, 1, 1.5, 2, 3, 5], YESDAYS = [[14, '2 weeks'], [30, '1 month'], [60, '2 months'], [90, '3 months']];
    const savedCall = store.get('callfirst', {});
    const st = {
      start: store.get('start'),            // { lat, lng, label } where the route starts
      walk: new Set(store.get('walkin', walkin.filter((g) => g.place_group_name !== HOUSES).map((g) => g.place_group_id))),
      call: Object.fromEntries(callfirst.map((g) => [g.place_group_id, savedCall[g.place_group_id] ?? 1])),   // 0 off, 1 said yes only, 2 all
      miles: store.get('miles', 2), yesDays: store.get('yesdays', 60),
      when: { mode: 'now', part: 'afternoon', date: '' },
      count: store.get('count', 5),
      must: [], skip: [], stops: [], counts: {}, undo: [], busy: false, seq: 0,
      onlyYes: store.get('onlyYes', false),  // only places that said yes or maybe to a visit
      withNew: store.get('withNew', true),   // mix in places from OpenStreetMap that are not on our list yet
      skipNew: [],                           // OpenStreetMap places taken off this route
    };
    walkin.filter((g) => g.place_group_name === HOUSES).forEach((g) => st.walk.delete(g.place_group_id));
    const today = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
    const hourNow = () => new Date().getHours() + new Date().getMinutes() / 60;

    app.innerHTML = topbar('Plan a route', { back: 'start' }) + `
      <div class="startcard"><div class="label" style="color: var(--acc); font-size: 15px">Where are you starting?</div>
        <div class="hint">Type a street address with the city, or the name of a place on our list.<br>Example: <b>1085 Ponce de Leon Ave NE, Atlanta, GA 30306</b></div>
        <div style="display: flex; gap: 8px; margin-top: 10px"><input id="addr" class="field" placeholder="Street address, city, or place name" style="flex: 1; min-width: 0" autocomplete="street-address"><button class="btn-sm solid" id="addrfind">Find</button></div>
        <div id="addrres"></div>
        <div id="startmsg" class="small" style="margin-top: 8px"></div>
        <button class="linkbtn" id="useloc">Use my location instead</button></div>
      <div id="map"></div><div class="body" style="gap: 18px">
      <details class="more" id="more"><summary>More options: day and time, and places that are better to call first</summary>
      <div><div class="label">When are you going?</div><div class="chips" id="whenmode">${chip('Now', true, 'data-mode="now"')}${chip('Later today', false, 'data-mode="later"')}${chip('Another day', false, 'data-mode="day"')}</div>
        <div id="whendetail" style="margin-top: 8px"></div></div>
      <div><div class="label" style="margin-top: 14px">Usually better to call first</div>
        <div class="small">Tap once for only the places that said yes to a visit. Tap again for all of them. A third tap turns it off.</div>
        <div class="chips" id="callchips" style="margin-top: 10px"></div></div></details>
      <div><div class="label">Which places?</div>
        <div class="chips" id="onlyyes">${chip('Any place', !st.onlyYes, 'data-o="0"')}${chip('Only places that said yes or maybe', st.onlyYes, 'data-o="1"')}</div>
        <div class="small" style="margin-top: 6px">Places that said yes or maybe to a visit always come first.</div>
        <div class="small" style="margin: 10px 0 6px">Count yeses and maybes from the last</div><div class="chips" id="yesdays">${YESDAYS.map(([d, t]) => chip(t, d === st.yesDays, `data-d="${d}"`)).join('')}</div></div>
      <div><div class="label">How far will you go?</div><div class="chips" id="miles">${MILES.map((m) => chip(`${m} mi`, m === st.miles, `data-m="${m}"`)).join('')}</div></div>
      <div><div class="label">What kinds of places?</div>
        <div class="chips" id="walkchips"></div>
        <div class="small" style="margin-top: 6px">Houses are coming after the beta.</div>
        <div id="newbox"><label class="toggle" style="margin-top: 10px"><input type="checkbox" id="withnew"${st.withNew ? ' checked' : ''}> Include places that are not on our list yet</label>
        <div class="small">These come from OpenStreetMap, with chains left out. A place joins our list only when someone logs a visit, call, or message there.</div></div></div>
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
    const map = window.L.map('map', { zoomControl: true }).setView([33.749, -84.388], 12);
    window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
    const layer = window.L.layerGroup().addTo(map);
    let youMarker = null, chosen = false;
    map.on('click', (e) => { chosen = true; setStart(e.latlng.lat, e.latlng.lng, 'the spot you tapped on the map'); });
    function setStart(lat, lng, label) {
      st.start = { lat, lng, label }; store.set('start', st.start);
      $('#startmsg').innerHTML = `<span class="ok">&#10003; Starting from ${esc(label)}.</span> Tap the map to move it.`;
      if (youMarker) youMarker.setLatLng([lat, lng]);
      else youMarker = window.L.marker([lat, lng], { icon: window.L.divIcon({ className: '', html: '<div class="you"></div>', iconSize: [18, 18] }), zIndexOffset: 1000 }).addTo(map);
      st.skip = []; st.skipNew = []; refresh(true);
    }

    // The trip's day and time range, as the database expects it. "Now" lets the database use the next hour.
    function tripTime() {
      const w = st.when;
      if (w.mode === 'now') return {};
      const [, from, to] = PARTS[w.part];
      return { p_visit_date: w.mode === 'later' ? today() : w.date, p_visit_from: from, p_visit_to: to };
    }
    function drawWhen() {
      $$('#whenmode .chip').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === st.when.mode));
      const parts = (dis) => Object.entries(PARTS).map(([k, [t, , to]]) => chip(t, st.when.part === k, `data-part="${k}" ${dis(to) ? 'disabled' : ''}`)).join('');
      if (st.when.mode === 'later') {
        const gone = (to) => +to.slice(0, 2) <= hourNow();
        if (gone(PARTS[st.when.part][2])) st.when.part = Object.keys(PARTS).find((k) => !gone(PARTS[k][2])) || 'evening';
        $('#whendetail').innerHTML = `<div class="chips">${parts(gone)}</div>`;
      } else if (st.when.mode === 'day') {
        $('#whendetail').innerHTML = `<input id="whendate" class="field" type="date" min="${today()}" value="${esc(st.when.date)}" style="margin-bottom: 8px"><div class="chips">${parts(() => false)}</div>`;
        $('#whendate').onchange = () => { st.when.date = $('#whendate').value; refresh(); };
      } else $('#whendetail').innerHTML = '';
      $$('#whendetail [data-part]').forEach((b) => b.onclick = () => { st.when.part = b.dataset.part; drawWhen(); refresh(); });
    }
    $$('#whenmode .chip').forEach((b) => b.onclick = () => {
      st.when.mode = b.dataset.mode;
      if (st.when.mode === 'day' && !st.when.date) { const d = new Date(Date.now() + 86400000); st.when.date = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
      drawWhen(); refresh();
    });

    function drawGroups() {
      const c = (id) => st.counts[id] || { total: 0, said_yes: 0 };
      $('#walkchips').innerHTML = walkin.map((g) => g.place_group_name === HOUSES
        ? `<button type="button" class="chip soon" disabled>${esc(g.place_group_name)}</button>`
        : `<button type="button" class="chip" data-w="${g.place_group_id}" aria-pressed="${st.walk.has(g.place_group_id)}">${esc(g.place_group_name)}<small>${c(g.place_group_id).total} nearby</small></button>`).join('');
      $('#callchips').innerHTML = callfirst.map((g) => {
        const s = st.call[g.place_group_id], n = c(g.place_group_id);
        return `<button type="button" class="chip tri s${s}" data-c="${g.place_group_id}" aria-pressed="${s > 0}">${esc(g.place_group_name)}${s === 1 ? ' · said yes only' : s === 2 ? ' · all' : ''}<small>${n.said_yes} said yes or maybe · ${n.total} nearby</small></button>`;
      }).join('');
      $$('[data-w]').forEach((b) => b.onclick = () => {
        const id = +b.dataset.w;
        if (st.walk.has(id)) st.walk.delete(id); else st.walk.add(id);
        store.set('walkin', [...st.walk]); st.skip = []; drawGroups(); refresh();
      });
      $$('[data-c]').forEach((b) => b.onclick = () => {
        const id = +b.dataset.c;
        st.call[id] = (st.call[id] + 1) % 3;
        store.set('callfirst', st.call); st.skip = []; drawGroups(); refresh();
      });
    }
    const allGroups = () => [...st.walk, ...callfirst.filter((g) => st.call[g.place_group_id] === 2).map((g) => g.place_group_id)];
    const yesGroups = () => callfirst.filter((g) => st.call[g.place_group_id] === 1).map((g) => g.place_group_id);

    async function refresh(fit = false) {
      if (!st.start) return;
      if (!allGroups().length && !yesGroups().length) { $('#warn').innerHTML = '<div class="err">Pick at least one kind of place.</div>'; st.stops = []; draw(); return; }
      if (st.when.mode === 'day' && !st.when.date) { $('#warn').innerHTML = '<div class="err">Pick the day you are going.</div>'; return; }
      const mine = ++st.seq;
      st.busy = true; $('#go').disabled = true; $('#reroll').disabled = true;
      const base = { p_lat: st.start.lat, p_lng: st.start.lng, p_max_miles: st.miles, p_yes_within_days: st.yesDays, ...tripTime() };
      try {
        const [stops, counts] = await Promise.all([
          API.placesNear({ ...base, p_count: st.count, p_must_visit: st.must.map((m) => m.place_id), p_skip: st.skip,
            // "Only places that said yes or maybe" asks for every picked kind of place in its yes-only form.
            p_place_group_ids: st.onlyYes ? [] : allGroups(), p_yes_only_group_ids: st.onlyYes ? [...allGroups(), ...yesGroups()] : yesGroups() }),
          API.groupCounts(base),
        ]);
        if (mine !== st.seq) return;   // a newer request is on its way; ignore this one
        st.newNote = '';
        if (st.withNew && !st.onlyYes && allGroups().length) {
          try { st.stops = await mixInNew(stops); }
          catch (e) { st.stops = stops; st.newNote = 'Places that are not on our list yet could not be loaded right now. The route uses our list only.'; }
          if (mine !== st.seq) return;
        } else st.stops = stops;
        st.counts = Object.fromEntries(counts.map((c) => [c.place_group_id, c]));
        $('#warn').innerHTML = st.stops.length < st.count
          ? `<div class="err">Only ${st.stops.length} ${st.stops.length === 1 ? 'place matches' : 'places match'}${st.onlyYes ? ' that said yes or maybe' : ''} within ${st.miles} ${st.miles === 1 ? 'mile' : 'miles'}. Go farther, pick more kinds of places${st.onlyYes ? ', count yeses from further back, or tap Any place' : ', or move the start'}.</div>` : '';
        if (st.newNote) $('#warn').innerHTML += `<div class="small">${esc(st.newNote)}</div>`;
      } catch (e) { if (mine !== st.seq) return; $('#warn').innerHTML = `<div class="err">${esc(plain(e))}</div>`; st.stops = []; }
      st.busy = false; drawGroups(); draw(fit);
    }

    // Mixes places that are not on our list yet into the route.
    // Must visits and places that said yes stay. The other stops and the new places compete on distance from the start.
    async function mixInNew(stops) {
      const fresh = await newPlacesNear(st.start.lat, st.start.lng, st.miles, allGroups());
      const cands = fresh.filter((c) => !st.skipNew.includes(c.osm_key));
      if (!cands.length) return stops;
      const first = (s) => s.must_visit || s.said_yes_to_a_visit || s.said_maybe_on;
      const keep = stops.filter(first);
      const pool = [...stops.filter((s) => !first(s)), ...cands].sort((a, b) => a.miles_from_start - b.miles_from_start);
      const picked = [...keep, ...pool.slice(0, Math.max(0, st.count - keep.length))];
      return picked.some((s) => s.is_new) ? OSM.walkOrder(picked, st.start.lat, st.start.lng) : stops;
    }
    const keyOf = (s) => (s.is_new ? s.osm_key : String(s.place_id));

    const fmtDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const ageDays = (d) => Math.round((Date.now() - new Date(d + 'T12:00:00').getTime()) / 86400000);
    function tags(s) {
      let h = '';
      if (s.is_new) return '<div class="tag note">New, not on our list yet</div>';
      if (s.must_visit) h += '<div class="tag">&#9733; Must visit</div>';
      if (s.said_yes_on) h += `<div class="tag ${s.said_yes_to_a_visit ? (ageDays(s.said_yes_on) <= 30 ? 'yes' : 'old') : 'old'}">Said yes ${fmtDay(s.said_yes_on)}${s.best_times && !(s.flag || '').startsWith('Best times') ? ' · ' + esc(s.best_times) : ''}</div>`;
      // "Not called yet" only matters for places that are usually better to call first.
      const walkinGroup = walkin.some((g) => g.place_group_name === s.place_group_name);
      // The database's own "Said maybe on …" note is left out; the Said maybe tag below says the same.
      if (s.flag && !s.flag.startsWith('Said maybe') && !(walkinGroup && s.flag.startsWith('Not called yet'))) h += `<div class="tag flag">${esc(s.flag)}</div>`;
      if (s.said_maybe_on) h += `<div class="tag maybe">Said maybe ${fmtDay(s.said_maybe_on)}</div>`;
      if (s.visit_time_notes) h += `<div class="tag note">${esc(s.visit_time_notes)}</div>`;
      return h;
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
        <div class="t"><div class="name">${esc(s.place_name)}</div><div class="kind">${esc(s.place_type_name)} · ${Number(s.miles_from_start).toFixed(1)} mi</div>${tags(s)}</div>
        ${s.is_new ? '<span class="iconbtn" aria-hidden="true" style="visibility: hidden"></span>' : `<button class="iconbtn ${s.must_visit ? 'on' : ''}" data-star="${s.place_id}" aria-label="${s.must_visit ? 'No longer a must visit' : 'Make a must visit'}">${s.must_visit ? '&#9733;' : '&#9734;'}</button>`}
        <button class="iconbtn x" data-x="${esc(keyOf(s))}" aria-label="Take off this route">&#215;</button></div>`).join('');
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
      if (x && x.dataset.x.startsWith('osm:')) {
        const k = x.dataset.x, s = st.stops.find((p) => p.osm_key === k);
        st.skipNew.push(k);
        st.undo.push({ text: `${s.place_name} was taken off.`, revert: () => { st.skipNew = st.skipNew.filter((q) => q !== k); } });
        refresh(); return;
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
    $$('#miles .chip').forEach((b) => b.onclick = () => {
      st.miles = +b.dataset.m; store.set('miles', st.miles);
      $$('#miles .chip').forEach((c) => c.setAttribute('aria-pressed', c === b)); refresh(true);
    });
    $$('#yesdays .chip').forEach((b) => b.onclick = () => {
      st.yesDays = +b.dataset.d; store.set('yesdays', st.yesDays);
      $$('#yesdays .chip').forEach((c) => c.setAttribute('aria-pressed', c === b)); refresh();
    });
    const setCount = (n) => { st.count = Math.max(1, Math.min(50, n)); $('#count').textContent = st.count; store.set('count', st.count); refresh(); };
    $('#minus').onclick = () => setCount(st.count - 1);
    $('#plus').onclick = () => setCount(st.count + 1);
    const showNewBox = () => { $('#newbox').hidden = st.onlyYes; };
    showNewBox();
    $$('#onlyyes .chip').forEach((b) => b.onclick = () => {
      st.onlyYes = b.dataset.o === '1'; store.set('onlyYes', st.onlyYes);
      $$('#onlyyes .chip').forEach((c) => c.setAttribute('aria-pressed', c === b));
      showNewBox(); st.skip = []; refresh(true);
    });
    $('#withnew').onchange = () => { st.withNew = $('#withnew').checked; store.set('withNew', st.withNew); refresh(); };
    $('#reroll').onclick = () => {
      const before = st.skip.slice(), beforeNew = st.skipNew.slice();
      st.skip.push(...st.stops.filter((s) => !s.must_visit && !s.is_new).map((s) => s.place_id));
      st.skipNew.push(...st.stops.filter((s) => s.is_new).map((s) => s.osm_key));
      st.undo.push({ text: 'You asked for another route.', revert: () => { st.skip = before; st.skipNew = beforeNew; } });
      refresh(true);
    };

    // Starting point: our own places first, then street addresses from OpenStreetMap.
    const findStart = async () => {
      const q = $('#addr').value.trim();
      if (q.length < 3) { $('#addrres').innerHTML = '<div class="small err-text">Type a street address with the city, or a place name.</div>'; return; }
      $('#addrres').innerHTML = '<div class="small">Searching…</div>';
      const [ours, addrs] = await Promise.allSettled([API.searchPlaces(q), API.geocode(q)]);
      const o = ours.status === 'fulfilled' ? ours.value : [];
      const a = addrs.status === 'fulfilled' ? addrs.value : [];
      let h = '';
      if (o.length) h += '<div class="small" style="font-weight: 600; margin-top: 8px">From our list</div>' + o.slice(0, 4).map((r) =>
        `<button class="pick" data-place="${r.place_id}" data-label="${esc(r.place_name)}">${esc(r.place_name)}<small>${esc([r.street_address, r.city].filter(Boolean).join(', ') || 'No address yet')}</small></button>`).join('');
      if (a.length) h += '<div class="small" style="font-weight: 600; margin-top: 8px">Street addresses</div>' + a.slice(0, 4).map((r) =>
        `<button class="pick" data-lat="${r.lat}" data-lng="${r.lng}" data-label="${esc(r.label)}">${esc(r.label)}</button>`).join('');
      if (!h) h = addrs.status === 'rejected'
        ? '<div class="small err-text">The address lookup is not answering. Check your connection, or tap the map where you are starting.</div>'
        : '<div class="small err-text">Nothing matched. Check the spelling, add the city and ZIP, or tap the map where you are starting.</div>';
      $('#addrres').innerHTML = h;
    };
    $('#addrfind').onclick = findStart;
    $('#addr').onkeydown = (e) => { if (e.key === 'Enter') findStart(); };
    $('#addrres').onclick = async (e) => {
      const b = e.target.closest('.pick'); if (!b) return;
      chosen = true;
      let lat = +b.dataset.lat, lng = +b.dataset.lng;
      if (b.dataset.place) {
        // A place from our list: its map point comes from the route function, by making it the only must visit.
        try {
          const r = await API.placesNear({ p_lat: 33.749, p_lng: -84.388, p_count: 1, p_must_visit: [+b.dataset.place], p_max_miles: 0.1 });
          const hit = r.find((x) => x.place_id === +b.dataset.place);
          if (!hit) { $('#addrres').innerHTML = '<div class="small err-text">That place has no map point yet. Try its street address.</div>'; return; }
          lat = hit.latitude; lng = hit.longitude;
        } catch (err) { $('#addrres').innerHTML = `<div class="err">${esc(plain(err))}</div>`; return; }
      }
      $('#addrres').innerHTML = ''; $('#addr').value = b.dataset.label;
      setStart(lat, lng, b.dataset.label);
    };
    $('#useloc').onclick = () => {
      if (!navigator.geolocation) { $('#startmsg').textContent = 'This phone does not share its location. Type an address or tap the map.'; return; }
      $('#startmsg').textContent = 'Finding your location…';
      navigator.geolocation.getCurrentPosition(
        (p) => { chosen = true; setStart(p.coords.latitude, p.coords.longitude, 'your location'); },
        () => { $('#startmsg').textContent = 'Your location is not available. Type an address or tap the map.'; },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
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
        // Places on our list are saved as the route. New places wait on this phone, each placed after the stops that come before it.
        const ours = st.stops.filter((s) => !s.is_new);
        let seen = 0;
        const extra = [];
        st.stops.forEach((s) => { if (s.is_new) extra.push({ ...s, after: seen }); else seen++; });
        const id = ours.length ? await API.startRoute({ p_place_ids: ours.map((s) => s.place_id), p_must_visit: ours.filter((s) => s.must_visit).map((s) => s.place_id),
          p_start_lat: st.start.lat, p_start_lng: st.start.lng, p_place_group_ids: [...allGroups(), ...yesGroups()] }) : 'local';
        store.set('newstops', extra);
        // Keep each stop's flags and best times for the visit screen.
        store.set('stopinfo', Object.fromEntries(st.stops.map((s) => [s.place_id, { flag: walkin.some((g) => g.place_group_name === s.place_group_name) && (s.flag || '').startsWith('Not called yet') ? null : s.flag, best_times: s.best_times, said_yes_on: s.said_yes_on, said_maybe_on: s.said_maybe_on, visit_time_notes: s.visit_time_notes }])));
        store.set('route', id); store.set('skipped', []);
        go('visit');
      } catch (e) { $('#go').disabled = false; toast(plain(e), 4000); }
    };

    drawWhen(); drawGroups();
    if (st.start) { $('#addr').value = st.start.label && st.start.label !== 'your location' && st.start.label !== 'the spot you tapped on the map' ? st.start.label : ''; setStart(st.start.lat, st.start.lng, st.start.label || 'your last starting point'); }
    else {
      $('#startmsg').textContent = 'Finding your location…';
      if (navigator.geolocation) navigator.geolocation.getCurrentPosition(
        (p) => !chosen && setStart(p.coords.latitude, p.coords.longitude, 'your location'),
        () => { if (!chosen) $('#startmsg').textContent = 'Type where you are starting, or tap the map.'; },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
      else $('#startmsg').textContent = 'Type where you are starting, or tap the map.';
    }
  },

  // ---------- Visiting each stop ----------
  async visit() {
    const routeId = store.get('route');
    if (!routeId) return go('start');
    const local = routeId === 'local';   // every stop on this route is a new place, so nothing was saved as a route
    app.innerHTML = topbar('Your route', { back: 'start' }) + '<div class="loading">Loading your route…</div>';
    let stops = [], visited = new Set(), LK;
    try {
      [stops, LK] = await Promise.all([local ? [] : API.routeStops(routeId), lookups()]);
      if (stops.length) visited = new Set(await API.visitedStopIds(stops.map((s) => s.planned_route_stop_id)));
    } catch (e) { app.innerHTML = topbar('Your route', { back: 'start' }) + `<div class="body"><div class="err">${esc(plain(e))}</div></div>`; return; }
    // New places from OpenStreetMap wait on this phone, each placed after the saved stops that come before it.
    const extra = store.get('newstops', []);
    const saveExtra = () => store.set('newstops', extra);
    if (!stops.length && !extra.length) { store.del('route'); return go('start'); }
    const skipped = new Set(store.get('skipped', []));
    const all = [];
    for (let i = 0; i <= stops.length; i++) {
      extra.filter((e) => e.after === i).forEach((e) => all.push({ e }));
      if (i < stops.length) all.push({ s: stops[i] });
    }
    const isDone = (x) => (x.e ? x.e.done || x.e.skipped : visited.has(x.s.planned_route_stop_id) || skipped.has(x.s.planned_route_stop_id));
    const nVisited = () => visited.size + extra.filter((e) => e.done).length;
    const curx = all.find((x) => !isDone(x));
    if (!curx) return finish(nVisited(), all.length);
    const cur = curx.s, nw = curx.e;
    const k = all.indexOf(curx) + 1;
    const p = nw || cur.place || {}, t = nw ? { place_type_name: nw.place_type_name } : p.place_type || {};
    const walk = nw ? nw.good_for_walk_ins : t.place_group && t.place_group.good_for_walk_ins;
    const info = nw ? {} : (store.get('stopinfo', {}) || {})[cur.place_id] || {};   // flags and best times from the route planner
    app.innerHTML = topbar(`Stop ${k} of ${all.length}`, { count: `${nVisited()} visited`, right: '<button class="link" id="end">End route</button>' }) + `<div class="body" style="gap: 16px">
      <div><div style="font-size: 20px; font-weight: 600">${esc(p.place_name)}</div>
        <div class="hint">${esc([p.street_address, p.city].filter(Boolean).join(', ') || 'No address yet')}${t.place_type_name ? ' · ' + esc(t.place_type_name) : ''} · ${walk ? 'Walk-in' : 'Usually better to call first'}</div>
        ${nw ? '<div class="tag note">New, not on our list yet. It joins our list when you save this visit.</div>' : ''}
        ${cur && cur.must_visit ? '<div class="small" style="font-weight: 600; color: #7A5200">&#9733; Must visit</div>' : ''}
        ${info.flag && !info.flag.startsWith('Said maybe') ? `<div class="tag flag">${esc(info.flag)}</div>` : ''}${info.best_times && !(info.flag || '').startsWith('Best times') ? `<div class="tag yes">Best times: ${esc(info.best_times)}</div>` : ''}
        ${info.said_maybe_on ? `<div class="maybebox">They said <b>maybe</b> to a visit on ${new Date(info.said_maybe_on + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}. Keep it short and friendly, and ask if now is a good time.</div>` : ''}
        ${info.visit_time_notes ? `<div class="tag note">${esc(info.visit_time_notes)}</div>` : ''}</div>
      <div id="placesteps"></div>
      ${visitFieldsHTML(LK)}
      <div id="msg"></div>
      <button class="btn" id="save">${k === all.length ? 'Save and finish the route' : 'Save and go to next stop'}</button>
      <button class="btn sec" id="skip">Skip this stop</button>
      ${nw ? '<button class="btn sec" id="gone">Closed, or not a real place</button>' : ''}</div>`;

    const collect = wireVisitFields();
    if (!nw) loadPlaceSteps(cur.place_id, 'visit');

    $('#end').onclick = async () => {
      if (!(await confirmBox('End the route early?', 'Visits you logged are saved. Stops you did not reach are not marked as visited.', 'End the route', 'Keep going'))) return;
      if (!local) try { await API.endRoute({ p_planned_route_id: routeId, p_ended_early: true }); } catch (e) { return toast(plain(e), 4000); }
      store.del('route'); store.del('skipped'); store.del('newstops');
      await routeDone(nVisited());
    };
    $('#skip').onclick = () => {
      if (nw) { nw.skipped = true; saveExtra(); } else { skipped.add(cur.planned_route_stop_id); store.set('skipped', [...skipped]); }
      go('visit'); window.scrollTo(0, 0);
    };
    // A new place that is closed or not real is dropped, and stays out of future routes and lists on this phone.
    if (nw) $('#gone').onclick = () => { markGone(nw.osm_key); nw.skipped = true; saveExtra(); toast(`${nw.place_name} was dropped.`); go('visit'); window.scrollTo(0, 0); };
    $('#save').onclick = async () => {
      const a = collect();
      if (a.error) { $('#msg').innerHTML = `<div class="err">${esc(a.error)}</div>`; if (a.focus) $(a.focus).scrollIntoView({ block: 'center' }); return; }
      const ns = readNextStep();
      if (ns && ns.error) { $('#msg').innerHTML = `<div class="err">${esc(ns.error)}</div>`; $(ns.focus).scrollIntoView({ block: 'center' }); return; }
      const picks = readNextPickups();
      if (picks.error) { $('#msg').innerHTML = `<div class="err">${esc(picks.error)}</div>`; $(picks.focus).scrollIntoView({ block: 'center' }); return; }
      $('#save').disabled = true; $('#msg').innerHTML = '';
      try {
        // A new place joins our list first, and keeps its new id on this phone so a retry does not add it twice.
        const placeId = nw ? await addNewPlace(nw).finally(saveExtra) : cur.place_id;
        const contact = await saveContact(placeId);
        const ev = await API.logVisit({ p_place_id: placeId, p_planned_route_stop_id: nw ? null : cur.planned_route_stop_id, p_person_id_contact: contact, ...a });
        await saveNextStep(ns, placeId, ev, contact);
        await closeTickedSteps(ev, tickedSteps());
        await saveNextPickups(picks.list, placeId, ev);
        await saveWarmth(ev);
      } catch (e) {
        if (nw || !/already has a visit saved/i.test(e.message)) { $('#save').disabled = false; $('#msg').innerHTML = `<div class="err">${esc(plain(e))}</div>`; return; }
      }
      if (nw) { nw.done = true; saveExtra(); } else visited.add(cur.planned_route_stop_id);
      const left = all.filter((x) => !isDone(x)).length;
      if (left) await mascot('done', 'Visit saved!', `${esc(p.place_name)} is logged. ${nVisited()} of ${all.length} visited.`);
      window.scrollTo(0, 0);
      go('visit');
    };

    async function finish(nDone, n) {
      if (!local) try { await API.endRoute({ p_planned_route_id: routeId, p_ended_early: nDone < n }); } catch (e) { toast(plain(e), 4000); return; }
      store.del('route'); store.del('skipped'); store.del('newstops');
      await routeDone(nDone);
    }
  },
  // ---------- Picking a place to log ----------
  async pick() {
    const m = MODE[CTX.mode];
    app.innerHTML = topbar(m.verb, { back: 'start' }) + `<div class="body" style="gap: 14px">
      <div class="label" style="font-size: 16px; color: var(--ink); margin: 0">Which place?</div>
      <div class="searchwrap"><input id="q" class="field" type="search" placeholder="Search by name, or type a new place" autocomplete="off" enterkeyhint="search">
        <button type="button" class="addrow" id="addnew" hidden></button></div>
      <div id="due"></div>
      ${CTX.mode === 'call' ? '<div class="label" style="margin: 4px 0 0">Or browse all places</div>' : ''}
      <div><div class="label" style="margin: 0 0 6px">Places near</div>
        <div class="nearrow"><input id="nearaddr" class="field" placeholder="An address or neighborhood" autocomplete="off" enterkeyhint="search" value="${esc(store.get('nearAddr', ''))}">
          <button type="button" class="btn-sm" id="nearfind">Find</button></div>
        <button type="button" class="linkbtn" id="nearme" hidden>Use my location instead</button></div>
      <div id="where" class="small"></div>
      ${CTX.mode === 'visit' ? `<label class="toggle"><input type="checkbox" id="fresh"${store.get('freshOnly', false) ? ' checked' : ''}> Not visited in the last 30 days</label>` : ''}
      <div class="chips small" id="grpchips"></div>
      <div id="list"><div class="loading">Finding places near you…</div></div></div>`;
    // Next steps this kind of work can do, soonest first; tapping one opens the form for that place.
    if (CTX.mode === 'call') callList($('#due'));
    else API.nextStepsOpen({ p_step_types: [STEP_FOR_MODE[CTX.mode]] }).then((steps) => renderSteps($('#due'), steps, {
      title: `Next steps for ${{ visit: 'visits', call: 'calls', message: 'messages' }[CTX.mode]}`, show: 5, actions: false,
      onPick: (st) => { CTX.place = stepPlace(st); go('log'); } })).catch(() => {});
    let here = null, lastSearch = null, nearLabel = null, gps = null;
    const opened = new Set();                             // headers the volunteer opened on this screen
    const hidden = new Set(store.get('hiddenGroups', []));  // groups hidden with the chips, remembered on this phone
    const tagsFor = (p) => {
      if (p.is_new) return '<span class="pill new">New, not on our list yet</span>';
      const t = [];
      if (p.needs_check) t.push('<span class="pill new">New, not checked yet</span>');
      if (p.last_visit_on) t.push(`<span class="pill ${daysAgo(p.last_visit_on).match(/^(today|yesterday|[1-6] days)/) ? 'recent' : ''}">Visited ${daysAgo(p.last_visit_on)}</span>`);
      else if (CTX.mode === 'visit') t.push('<span class="pill none">Never visited</span>');
      if (p.last_call_on) t.push(`<span class="pill">Called ${daysAgo(p.last_call_on)}</span>`);
      if (p.last_message_on) t.push(`<span class="pill">Messaged ${daysAgo(p.last_message_on)}</span>`);
      return t.join('');
    };
    let rows = [], loadSeq = 0;
    async function load(search = null) {
      if (!$('#list')) return;   // the volunteer already left this screen
      const mine = ++loadSeq;
      if ($('#due')) $('#due').hidden = !!search;   // matches go to the top while searching
      if (search) $('#where').textContent = 'Places on the list with that name.';
      else if (here) $('#where').textContent = `Places within a mile of ${nearLabel ? nearLabel : 'you'}. Places marked New are not on our list yet; they come from OpenStreetMap. Tap a kind of place to open it, or tap a chip to hide it.`;
      else $('#where').textContent = 'Your location is not available, so every place is listed. To see places near somewhere, type it in Places near and tap Find. Tap a kind of place to open it, or tap a chip to hide it.';
      $('#list').innerHTML = '<div class="loading">Searching…</div>';
      try {
        // With no location and no search, every place is listed by kind.
        rows = !search && !here ? await API.allPlaces()
          : await API.placesNearby({ p_lat: here && here.lat, p_lng: here && here.lng, p_search: search, p_max_miles: 1, p_limit: 100 });
      } catch (e) { if ($('#list') && mine === loadSeq) $('#list').innerHTML = `<div class="err">${esc(plain(e))}</div>`; return; }
      if (!$('#list') || mine !== loadSeq) return;
      lastSearch = search;
      render();
      if (here) addNew(mine, search);
    }
    // Mixes in places within a mile that are not on our list yet. While searching, only the ones whose names match.
    async function addNew(mine, search) {
      let fresh;
      try { fresh = await newPlacesNear(here.lat, here.lng, 1); }
      catch (e) { if (mine === loadSeq && $('#where')) $('#where').textContent += ' Places that are not on our list yet could not be loaded right now.'; return; }
      if (mine !== loadSeq || !$('#list')) return;
      if (search) { const q = OSM.norm(search); fresh = fresh.filter((c) => OSM.norm(c.place_name).includes(q)); }
      if (!fresh.length) return;
      rows = rows.concat(fresh).sort((a, b) => (a.miles ?? 1e9) - (b.miles ?? 1e9));
      render();
    }
    const rowHTML = (p, i) => `<button class="placerow" data-i="${i}">
        <span class="pn">${esc(p.place_name)}</span>
        <span class="pk">${esc(p.place_type_name)}${p.miles !== null ? ` · ${Number(p.miles).toFixed(1)} mi` : ''}${CTX.mode === 'call' && p.place_phone ? ` · ${esc(p.place_phone)}` : ''}</span>
        <span class="pills">${tagsFor(p)}</span></button>`;
    // Groups the places under one header per kind of place, ordered by the nearest place in each.
    // Headers start closed; a search opens them all so matches show right away.
    function render() {
      if (!rows.length) {
        $('#grpchips').innerHTML = '';
        $('#list').innerHTML = `<div class="hint">${lastSearch ? 'No place by that name is on the list.' : 'No places on the list within a mile.'} To add one, type its name in the search bar.</div>`;
        return;
      }
      if (lastSearch) {
        // A search shows its matches first, as one list: exact names, then names that start with it, then the rest; nearest first within each.
        const q = lastSearch.toLowerCase();
        const rank = (p) => { const n = p.place_name.toLowerCase(); return n === q ? 0 : n.startsWith(q) ? 1 : n.split(/\s+/).some((w) => w.startsWith(q)) ? 2 : 3; };
        const order = rows.map((p, i) => i).sort((a, b) => rank(rows[a]) - rank(rows[b]) || (rows[a].miles ?? 1e9) - (rows[b].miles ?? 1e9));
        $('#grpchips').innerHTML = '';
        $('#list').innerHTML = `<div class="small" style="margin-bottom: 4px">${rows.length === 1 ? '1 place matches' : rows.length + ' places match'}</div>` + order.map((i) => rowHTML(rows[i], i)).join('');
        return;
      }
      const groups = [];
      // Visits can hide places someone walked into in the last 30 days.
      const fresh = $('#fresh') && $('#fresh').checked, cutoff = isoDay(new Date(Date.now() - 30 * 864e5));
      rows.forEach((p, i) => {
        if (fresh && p.last_visit_on && p.last_visit_on >= cutoff) return;
        let g = groups.find((x) => x.name === p.place_group_name);
        if (!g) groups.push(g = { name: p.place_group_name, items: [] });
        g.items.push(rowHTML(p, i));
      });
      $('#grpchips').innerHTML = groups.map((g) => chip(`${g.name} · ${g.items.length}`, !hidden.has(g.name), `data-g="${esc(g.name)}"`)).join('');
      const shown = groups.filter((g) => !hidden.has(g.name));
      $('#list').innerHTML = shown.length ? shown.map((g) => `<details class="grp" data-g="${esc(g.name)}"${lastSearch || opened.has(g.name) ? ' open' : ''}>
          <summary><span>${esc(g.name)}</span><span class="grpcount">${g.items.length}</span></summary>${g.items.join('')}</details>`).join('')
        : '<div class="hint">Every kind of place is hidden. Tap a chip above to show it again.</div>';
      $$('#list details.grp').forEach((d) => d.addEventListener('toggle', () => { if (d.open) opened.add(d.dataset.g); else opened.delete(d.dataset.g); }));
    }
    $('#grpchips').onclick = (e) => {
      const b = e.target.closest('.chip'); if (!b) return;
      const g = b.dataset.g;
      if (hidden.has(g)) hidden.delete(g); else hidden.add(g);
      store.set('hiddenGroups', [...hidden]);
      render();
    };
    if ($('#fresh')) $('#fresh').onchange = () => { store.set('freshOnly', $('#fresh').checked); render(); };
    $('#list').onclick = (e) => {
      const b = e.target.closest('.placerow'); if (!b) return;
      CTX.place = rows[+b.dataset.i]; go('log');
    };
    // Searches as the volunteer types; the pop-up row offers the typed name as a new place.
    let timer = null;
    $('#q').oninput = () => {
      const q = $('#q').value.trim();
      $('#addnew').hidden = q.length < 2;
      $('#addnew').innerHTML = `+ Add <b>${esc(q)}</b> as a new place`;
      clearTimeout(timer);
      timer = setTimeout(() => (q.length >= 2 ? load(q) : load()), 300);
    };
    $('#q').onkeydown = (e) => { if (e.key === 'Enter') { clearTimeout(timer); const q = $('#q').value.trim(); if (q.length >= 2) load(q); $('#q').blur(); } };
    $('#addnew').onclick = () => { clearTimeout(timer); CTX.here = here; CTX.newName = $('#q').value.trim(); go('addplace'); };
    // Places near a typed address or neighborhood, instead of the phone's location.
    const findNear = async () => {
      const t = $('#nearaddr').value.trim();
      if (t.length < 2) { $('#nearaddr').focus(); return; }
      $('#nearfind').disabled = true; $('#where').textContent = 'Looking up that address…';
      try {
        const r = await API.geocode(/georgia|\bga\b/i.test(t) ? t : `${t}, Georgia`);
        if (!r.length) { $('#where').textContent = 'That address was not found. Add a street number or a city, then tap Find.'; return; }
        here = { lat: r[0].lat, lng: r[0].lng }; nearLabel = r[0].street || r[0].label.split(',').slice(0, 2).join(',');
        store.set('nearAddr', t); $('#nearme').hidden = !gps; $('#q').value = ''; $('#addnew').hidden = true;
        load();
      } catch (e) { $('#where').textContent = plain(e); }
      finally { if ($('#nearfind')) $('#nearfind').disabled = false; }
    };
    $('#nearfind').onclick = findNear;
    $('#nearaddr').onkeydown = (e) => { if (e.key === 'Enter') { $('#nearaddr').blur(); findNear(); } };
    $('#nearme').onclick = () => { here = gps; nearLabel = null; $('#nearme').hidden = true; load(); };
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (p) => { gps = { lat: p.coords.latitude, lng: p.coords.longitude }; if (nearLabel) { $('#nearme').hidden = false; return; } here = gps; if (!$('#q').value.trim()) load(); },
        () => { if (!nearLabel && !$('#q').value.trim()) load(); },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    } else load();
  },

  // ---------- Adding a place that is not on the list ----------
  async addplace() {
    const LK = await lookups();
    const groups = LK.groups.filter((g) => g.place_group_name !== 'Houses');
    app.innerHTML = topbar('Add a place', { back: 'pick' }) + `<div class="body" style="gap: 16px">
      <div><div class="label">Name of the place</div><input id="pname" class="field" placeholder="As it appears on the sign" autocomplete="off" value="${esc(CTX.newName || '')}">
        <div id="found"></div></div>
      <div><div class="label">What kind of place is it?</div><select id="ptype" class="field"><option value="">Pick one</option>
        ${groups.map((g) => `<optgroup label="${esc(g.place_group_name)}">${LK.types.filter((t) => t.place_group_id === g.place_group_id).map((t) => `<option value="${t.place_type_id}">${esc(t.place_type_name)}</option>`).join('')}</optgroup>`).join('')}<option disabled>House (coming after the beta)</option></select></div>
      <div><div class="label">Where is it?</div><div class="small" id="pinmsg">The pin starts where your phone is. Drag it onto the place, or look up the address.</div>
        <div id="pmap" style="height: 220px; border: 1px solid var(--line); border-radius: 12px; margin-top: 8px"></div>
        <div style="display: flex; gap: 8px; margin-top: 8px"><input id="paddr" class="field" placeholder="Street address and city" style="flex: 1; min-width: 0"><button class="btn-sm" id="plook">Look up</button></div>
        <div id="pres"></div></div>
      <div><div class="label">Phone (optional)</div><input id="pphone" class="field" type="tel" placeholder="404-555-0123"></div>
      <div><div class="label">Website (optional)</div><input id="pweb" class="field" type="url" placeholder="https://"></div>
      <div id="msg"></div>
      <button class="btn" id="psave">Add this place</button></div>`;
    const start = CTX.here || store.get('start') || { lat: 33.749, lng: -84.388 };
    const map = window.L.map('pmap').setView([start.lat, start.lng], 17);
    window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
    const pin = window.L.marker([start.lat, start.lng], { draggable: true }).addTo(map);
    const addr = { street: '', city: '', zip: '' };
    map.on('click', (e) => pin.setLatLng(e.latlng));
    if (!CTX.here && navigator.geolocation) navigator.geolocation.getCurrentPosition((p) => { pin.setLatLng([p.coords.latitude, p.coords.longitude]); map.setView([p.coords.latitude, p.coords.longitude], 17); }, () => {}, { timeout: 8000 });
    const look = async () => {
      const q = $('#paddr').value.trim(); if (q.length < 4) { $('#paddr').focus(); return; }
      $('#pres').innerHTML = '<div class="small">Looking up…</div>';
      try {
        const r = await API.geocode(q);
        $('#pres').innerHTML = r.length ? r.slice(0, 4).map((x, i) => `<button class="pick" data-i="${i}">${esc(x.label)}</button>`).join('')
          : '<div class="small err-text">Nothing matched. Add the city and ZIP, or drag the pin.</div>';
        $('#pres').onclick = (e) => {
          const b = e.target.closest('.pick'); if (!b) return;
          const x = r[+b.dataset.i];
          pin.setLatLng([x.lat, x.lng]); map.setView([x.lat, x.lng], 18);
          Object.assign(addr, { street: x.street, city: x.city, zip: x.zip });
          $('#pres').innerHTML = `<div class="ok">&#10003; Pin moved to ${esc(x.label)}</div>`;
        };
      } catch (e) { $('#pres').innerHTML = '<div class="small err-text">The address lookup is not answering. Drag the pin instead.</div>'; }
    };
    // When the name is filled in, look for it on the map near the pin and offer the matches.
    let lastName = '';
    const findName = async () => {
      if (!$('#pname')) return;   // the volunteer already left this screen
      const name = $('#pname').value.trim();
      if (name.length < 3 || name === lastName) return;
      lastName = name;
      const at = pin.getLatLng();
      $('#found').innerHTML = '<div class="small">Looking for it on the map…</div>';
      try {
        // Nearest match first; the pin moves there on its own, and any others stay one tap away.
        const d2 = (x) => (x.lat - at.lat) ** 2 + ((x.lng - at.lng) * Math.cos(at.lat * Math.PI / 180)) ** 2;
        const r = (await API.findOnMap(name, at.lat, at.lng)).sort((x, y) => d2(x) - d2(y));
        if (!$('#found') || $('#pname').value.trim() !== name) return;
        const where = (x) => [x.street, x.city].filter(Boolean).join(', ');
        const use = (i) => {
          const x = r[i];
          pin.setLatLng([x.lat, x.lng]); map.setView([x.lat, x.lng], 18);
          Object.assign(addr, { street: x.street, city: x.city, zip: x.zip });
          // Fill the address, phone, and website, without overwriting anything the volunteer typed.
          const fill = (sel, v) => { const el = $(sel); if (!el.value.trim() || el.value === el.dataset.auto) { el.value = v || ''; el.dataset.auto = el.value; } };
          fill('#paddr', [x.street, x.city, x.zip].filter(Boolean).join(', '));
          fill('#pphone', x.phone); fill('#pweb', x.website);
          const others = r.map((y, j) => j === i ? '' : `<button type="button" class="pick" data-i="${j}">${esc(y.name)}<small>${esc(where(y) || y.label)}</small></button>`).join('');
          $('#found').innerHTML = `<div class="ok">&#10003; Found it on the map. Pin moved to ${esc(x.name)}${where(x) ? ', ' + esc(where(x)) : ''}.</div>`
            + (others ? `<div class="small" style="margin-top: 6px">Wrong one? Tap the right place:</div>${others}` : '');
        };
        if (!r.length) { $('#found').innerHTML = '<div class="small">Not found on the map. Drag the pin onto the place, or look up the address.</div>'; return; }
        use(0);
        $('#found').onclick = (e) => { const b = e.target.closest('.pick'); if (b) use(+b.dataset.i); };
      } catch (e) { if ($('#found')) $('#found').innerHTML = '<div class="small">The map lookup is not answering. Drag the pin instead.</div>'; }
    };
    $('#pname').onchange = findName;
    if ($('#pname').value.trim()) setTimeout(findName, 600);
    $('#plook').onclick = look;
    $('#paddr').onkeydown = (e) => { if (e.key === 'Enter') look(); };

    const save = async (skipCheck) => {
      const name = $('#pname').value.trim(), type = $('#ptype').value, at = pin.getLatLng();
      if (!name) { $('#msg').innerHTML = '<div class="err">Type the name of the place.</div>'; $('#pname').focus(); return; }
      if (!type) { $('#msg').innerHTML = '<div class="err">Pick what kind of place it is.</div>'; $('#ptype').focus(); return; }
      $('#psave').disabled = true; $('#msg').innerHTML = '';
      try {
        if (!skipCheck) {
          // Show places it might duplicate before adding it.
          const sims = await API.similarPlaces({ p_place_name: name, p_lat: at.lat, p_lng: at.lng });
          if (sims.length) {
            $('#psave').disabled = false;
            $('#msg').innerHTML = `<div class="card"><b>Is it one of these?</b><div class="small">These places are already on the list, at the same spot or with a similar name.</div>
              ${sims.map((s) => `<button class="pick" data-id="${s.place_id}">${esc(s.place_name)}<small>${esc(s.place_type_name || '')} · ${esc([s.street_address, s.city].filter(Boolean).join(', ') || 'No address yet')} · ${Number(s.miles).toFixed(2)} mi from the pin</small></button>`).join('')}
              <button class="btn sec" id="notdup" style="margin-top: 8px">None of these. Add it as new.</button></div>`;
            $('#msg').scrollIntoView({ block: 'center' });
            $('#notdup').onclick = () => save(true);
            $$('#msg .pick').forEach((b) => b.onclick = () => {
              const s = sims.find((x) => x.place_id === +b.dataset.id);
              CTX.place = { place_id: s.place_id, place_name: s.place_name, place_type_name: s.place_type_name, street_address: s.street_address, city: s.city, latitude: at.lat, longitude: at.lng };
              go('log');
            });
            return;
          }
        }
        const id = await API.addPlace({ p_place_name: name, p_place_type_id: +type, p_lat: at.lat, p_lng: at.lng, p_street_address: addr.street || null,
          p_city: addr.city || null, p_zip: addr.zip || null, p_place_phone: $('#pphone').value.trim() || null, p_place_website: $('#pweb').value.trim() || null });
        const t = LK.types.find((x) => x.place_type_id === +type), g = LK.groups.find((x) => x.place_group_id === t.place_group_id);
        CTX.place = { place_id: id, place_name: name, place_type_name: t.place_type_name, good_for_walk_ins: g.good_for_walk_ins, latitude: at.lat, longitude: at.lng,
          street_address: addr.street, city: addr.city, place_phone: $('#pphone').value.trim(), needs_check: true };
        toast(`${name} was added.`);
        go('log');
      } catch (e) { $('#psave').disabled = false; $('#msg').innerHTML = `<div class="err">${esc(plain(e))}</div>`; }
    };
    $('#psave').onclick = () => save(false);
  },

  // ---------- Logging a visit, call, or message at one place ----------
  async log() {
    const p = CTX.place, m = MODE[CTX.mode];
    if (!p) return go('start');
    const LK = await lookups();
    // The place's current phone, email, website, and contact form, in case someone added one.
    if (!p.is_new) try { Object.assign(p, await API.placeContact(p.place_id)); } catch (e) { /* the form still works with what we have */ }
    const head = `<div><div style="font-size: 20px; font-weight: 600">${esc(p.place_name)}</div>
      <div class="hint">${esc([p.street_address, p.city].filter(Boolean).join(', ') || 'No address yet')}${p.place_type_name ? ' · ' + esc(p.place_type_name) : ''}</div>
      ${CTX.mode === 'call' ? `<div id="phonearea">${phoneHTML(p)}</div>` : ''}
      ${p.needs_check ? '<div class="small" style="margin-top: 6px">New place, not checked yet.</div>' : ''}
      ${p.is_new ? `<div class="tag note">New, not on our list yet. It joins our list when you save this ${m.noun}.</div>
        <button type="button" class="linkbtn" id="gone">Closed, or not a real place</button>` : ''}</div><div id="placesteps"></div>`;
    let fields;
    if (CTX.mode === 'visit') fields = visitFieldsHTML(LK);
    else if (CTX.mode === 'call') fields = `${micHTML('how the call went')}${contactHTML(LK)}${answerFieldsHTML()}${commitsSectionHTML(LK)}
      <div><div class="label">Call notes</div><textarea id="notes" class="field" placeholder="Anything else from the call"></textarea></div>${warmthHTML()}${nextStepHTML()}`;
    else fields = `${contactCardHTML(p)}<div><div class="label">How was it sent?</div><div class="chips" id="mtype">${LK.msgTypes.map((t) => chip(t.message_type_name, false, `data-v="${t.message_type_id}"`)).join('')}</div></div>
      <div><div class="label">Did they reply?</div><div class="chips" id="reply">${chip('Yes', false, 'data-v="1"')}${chip('Not yet', true, 'data-v="0"')}</div></div>
      <div id="replyparts" hidden>${micHTML('what they said')}${contactHTML(LK)}${answerFieldsHTML()}${commitsSectionHTML(LK)}</div>
      <div><div class="label">Message notes</div><textarea id="notes" class="field" placeholder="What you sent, or what they wrote back"></textarea></div>${warmthHTML()}${nextStepHTML()}`;
    app.innerHTML = topbar(m.verb, { back: 'pick' }) + `<div class="body" style="gap: 16px">${head}${fields}<div id="msg"></div><button class="btn" id="save">Save this ${m.noun}</button></div>`;

    if ($('#phonearea')) wirePhone(p);
    wireContactCard(p);
    if (CTX.mode !== 'visit') { singleChoice($('#nstype')); wireWarmth(); }
    if (!p.is_new) loadPlaceSteps(p.place_id, m.noun);
    // A new place that is closed or not real is dropped, and stays out of lists and routes on this phone.
    if ($('#gone')) $('#gone').onclick = () => { markGone(p.osm_key); toast(`${p.place_name} was dropped.`); CTX.place = null; go('pick'); };
    let collect;
    if (CTX.mode === 'visit') collect = wireVisitFields();
    else {
      const answers = wireAnswerFields(CTX.mode === 'call' ? 'how the call went' : 'what they said');
      wireCommitments();
      if (CTX.mode === 'message') {
        singleChoice($('#mtype')); singleChoice($('#reply'));
        $('#reply').addEventListener('click', () => { $('#replyparts').hidden = picked($('#reply')) !== '1'; });
      }
      collect = () => {
        if (CTX.mode === 'message') {
          if (!picked($('#mtype'))) return { error: 'Tap how the message was sent.', focus: '#mtype' };
          const replied = picked($('#reply')) === '1';
          const base = { p_message_type_id: +picked($('#mtype')), p_received_reply: replied, p_message_notes: $('#notes').value.trim() || null };
          if (!replied) return base;
          const a = answers(); if (a.error) return a;
          const cm = readCommitments(); if (cm.error) return cm;
          return { ...base, ...a, p_commitments: cm.list, p_message_dictation: $('#dict').value.trim() || null };
        }
        const a = answers(); if (a.error) return a;
        const cm = readCommitments(); if (cm.error) return cm;
        return { ...a, p_commitments: cm.list, p_call_notes: $('#notes').value.trim() || null, p_call_dictation: $('#dict').value.trim() || null };
      };
    }
    $('#save').onclick = async () => {
      const a = collect();
      if (a.error) { $('#msg').innerHTML = `<div class="err">${esc(a.error)}</div>`; if (a.focus) $(a.focus).scrollIntoView({ block: 'center' }); return; }
      const ns = readNextStep();
      if (ns && ns.error) { $('#msg').innerHTML = `<div class="err">${esc(ns.error)}</div>`; $(ns.focus).scrollIntoView({ block: 'center' }); return; }
      const ticked = tickedSteps();
      const picks = readNextPickups();
      if (picks.error) { $('#msg').innerHTML = `<div class="err">${esc(picks.error)}</div>`; $(picks.focus).scrollIntoView({ block: 'center' }); return; }
      $('#save').disabled = true; $('#msg').innerHTML = '';
      try {
        if (p.is_new) await addNewPlace(p);   // a new place joins our list only now, as the contact is logged
        const replied = CTX.mode !== 'message' || a.p_received_reply;
        const contact = replied ? await saveContact(p.place_id) : null;
        const args = { p_place_id: p.place_id, p_person_id_contact: contact, ...a };
        let ev;
        if (CTX.mode === 'visit') ev = await API.logVisit(args);
        else if (CTX.mode === 'call') ev = await API.logPhoneCall(args);
        else ev = await API.logMessage(args);
        await saveNextStep(ns, p.place_id, ev, contact);
        await closeTickedSteps(ev, ticked);
        await saveNextPickups(picks.list, p.place_id, ev);
        await saveWarmth(ev);
      } catch (e) { $('#save').disabled = false; $('#msg').innerHTML = `<div class="err">${esc(plain(e))}</div>`; return; }
      const btns = CTX.mode === 'call' ? ['Next place on the call list', `Log another ${m.noun}`, 'Home'] : [`Log another ${m.noun}`, 'Home'];
      const i = await mascot('done', m.saved, `${esc(p.place_name)} is logged.`, btns);
      window.scrollTo(0, 0);
      if (CTX.mode === 'call' && i === 0) { app.innerHTML = topbar(m.verb, { back: 'start' }) + '<div class="loading">Finding the next place…</div>'; const nx = await nextCallPlace(p.place_id); if (nx) { CTX.place = nx; go('log'); return; } toast('The call list is empty.', 4000); }
      const again = CTX.mode === 'call' ? i === 1 : i === 0;
      CTX.place = null; go(again ? 'pick' : 'start');
    };
  },


  // ---------- Organizers: add places to the queue ----------
  // Every place, filtered, on a map and a list. Picked places become open next steps for volunteers.
  async queue() {
    app.innerHTML = topbar('Add places to the queue', { back: 'start' }) + '<div class="loading">Loading every place…</div>';
    let all, LK;
    try { [all, LK] = await Promise.all([API.organizerPlaces(), lookups()]); }
    catch (e) { app.innerHTML = topbar('Add places to the queue', { back: 'start' }) + `<div class="body"><div class="err">${esc(plain(e))}</div></div>`; return; }
    const groups = [...new Set(all.map((p) => p.place_group_name))].sort();
    const areas = [...new Set(all.map((p) => p.neighborhood_or_town_name).filter(Boolean))].sort();
    const outcomes = [...new Set(all.flatMap((p) => (p.last_outcome || '').split('; ')).filter(Boolean))].sort();
    const f = { area: '', kinds: new Set(groups), warm: new Set(['Hot', 'Warm', 'Cold', 'Never']), since: 'any', outcome: '', phone: false, email: false, chain: 'any', homes: false, sort: 'name' };
    const chosen = new Set();
    let show = 50, map = null, layer = null;
    const COLORS = { Hot: '#C0392B', Warm: '#D68910', Cold: '#7F8C8D', Never: '#4A3AA8' };
    const warmOf = (p) => (p.last_contact_on ? (p.warmth || 'Cold') : 'Never');
    const daysSince = (d) => (d ? Math.floor((Date.now() - new Date(d + 'T12:00:00')) / 864e5) : null);
    app.innerHTML = topbar('Add places to the queue', { back: 'start' }) + `<div class="body" style="gap: 14px">
      <div class="small">Filter the places, pick them on the map or the list, then add them to the queue at the bottom. Volunteers see them as next steps.</div>
      <div class="qfilters">
        <div><div class="label">Neighborhood or town</div><input id="qarea" class="field" list="qareas" placeholder="All areas — start typing" autocomplete="off"><datalist id="qareas">${areas.map((a) => `<option value="${esc(a)}">`).join('')}</datalist></div>
        <div><div class="label">Kind of place</div><div class="chips" id="qkinds">${groups.map((g) => chip(g, true, `data-k="${esc(g)}"`)).join('')}</div></div>
        <div><div class="label">Warmth</div><div class="chips" id="qwarm">${['Hot', 'Warm', 'Cold'].map((w) => chip(w, true, `data-w="${w}"`)).join('')}${chip('Never contacted', true, 'data-w="Never"')}</div></div>
        <div class="qrow">
          <div><div class="label">Last contact</div><select id="qsince" class="field"><option value="any">Any time</option><option value="never">Never</option><option value="30">More than 1 month ago</option><option value="91">More than 3 months ago</option><option value="182">More than 6 months ago</option></select></div>
          <div><div class="label">Last visit went</div><select id="qout" class="field"><option value="">Any way</option>${outcomes.map((o) => `<option>${esc(o)}</option>`).join('')}<option value="-Not interested">Hide Not interested</option></select></div>
        </div>
        <div class="qrow">
          <div><div class="label">Chains</div><select id="qchain" class="field"><option value="any">Include chains</option><option value="hide">Hide chains</option><option value="only">Chains only</option></select></div>
          <div><div class="label">Sort the list by</div><select id="qsort" class="field"><option value="name">Name</option><option value="homes">Most homes inside</option><option value="oldest">Longest since contact</option></select></div>
        </div>
        <div class="chips" id="qmore">${chip('Has a phone', false, 'data-m="phone"')}${chip('Has an email or contact form', false, 'data-m="email"')}${chip('Has homes inside', false, 'data-m="homes"')}</div>
      </div>
      <div id="qmap" class="stepmap" style="height: 340px"></div>
      <div class="small">Red is Hot, amber is Warm, gray is Cold, and purple is never contacted. Tap a pin to see the place and pick it.</div>
      <div id="qcount" class="small"></div>
      <div id="qlist"></div>
      <div class="qbar card">
        <div class="label" id="qpicked">0 places picked</div>
        <details id="qdetails"><summary class="small">How, when, and a note for volunteers</summary>
          <div style="display: flex; flex-direction: column; gap: 8px; margin-top: 8px">
          <div class="chips" id="qhow">${['Call', 'Visit', 'Message'].map((t, i) => chip(t, i === 0, `data-v="${t}"`)).join('')}${chip('Any way', false, 'data-v="Any"')}</div>
          <div style="display: flex; align-items: center; gap: 8px"><span class="small" style="white-space: nowrap">Due date</span><input id="qdue" class="field" type="date" style="flex: 1; min-width: 0"></div>
          <div class="small">Optional. Blank means due today.</div>
          <input id="qnote" class="field" placeholder="Note for volunteers (optional), such as Ask about the poster" autocomplete="off"></div></details>
        <button class="btn" id="qadd" disabled>Add to the queue</button>
        <div id="qmsg"></div></div></div>`;
    singleChoice($('#qhow'));
    const picked_how = () => picked($('#qhow')) || 'Call';
    const shown = () => {
      const out = all.filter((p) => {
        const w = warmOf(p), d = daysSince(p.last_contact_on);
        if (f.area && p.neighborhood_or_town_name !== f.area) return false;
        if (!f.kinds.has(p.place_group_name) || !f.warm.has(w)) return false;
        if (f.since === 'never' && p.last_contact_on) return false;
        if (/^\d+$/.test(f.since) && d !== null && d <= +f.since) return false;
        if (f.outcome === '-Not interested' && (p.last_outcome || '').includes('Not interested')) return false;
        if (f.outcome && f.outcome[0] !== '-' && !(p.last_outcome || '').split('; ').includes(f.outcome)) return false;
        if (f.phone && !p.place_phone) return false;
        if (f.email && !p.has_email) return false;
        if (f.homes && !p.homes_inside) return false;
        const chain = (p.chain_or_privately_owned || '') === 'Chain';
        if ((f.chain === 'hide' && chain) || (f.chain === 'only' && !chain)) return false;
        return true;
      });
      if (f.sort === 'homes') out.sort((a, b) => (b.homes_inside || 0) - (a.homes_inside || 0));
      if (f.sort === 'oldest') out.sort((a, b) => (a.last_contact_on || '') < (b.last_contact_on || '') ? -1 : 1);
      return out;
    };
    const cardHTML = (p) => `<b>${esc(p.place_name)}</b><br>${esc(p.place_type_name)}${p.neighborhood_or_town_name ? ' · ' + esc(p.neighborhood_or_town_name) : ''}
      ${p.place_phone ? `<br><a href="tel:${esc(p.place_phone.replace(/[^0-9+]/g, ''))}">${esc(p.place_phone)}</a>` : '<br>No phone on file'}
      <br>${p.last_contact_on ? `Last contact ${fmtDay(p.last_contact_on)}, ${p.last_contact_on.slice(0, 4)}${p.last_outcome ? ' · ' + esc(p.last_outcome) : ''}` : 'Never contacted'}
      ${p.homes_inside ? `<br>${p.homes_inside} homes inside` : ''}${p.queued_open ? `<br>Already queued: ${esc(p.queued_open)}` : ''}${p.claimed_by ? `<br>Claimed today by ${esc(p.claimed_by)}` : ''}
      <br><button type="button" class="btn-sm" data-pin="${p.place_id}">${chosen.has(p.place_id) ? 'Unpick' : 'Pick this place'}</button>`;
    const togglePick = (id) => { if (chosen.has(id)) chosen.delete(id); else chosen.add(id); draw(false); };
    function draw(moveMap = true) {
      const list = shown();
      $('#qcount').textContent = `${list.length} places match. ${list.filter((p) => p.latitude === null).length} of them have no map location, so they are only in the list.`;
      $('#qlist').innerHTML = `<div style="display: flex; gap: 8px; margin-bottom: 6px"><button type="button" class="btn-sm" id="qall">Pick all ${list.length} shown</button><button type="button" class="btn-sm quiet" id="qnone">Clear picks</button></div>`
        + list.slice(0, show).map((p) => `<label class="stepcheck"><input type="checkbox" value="${p.place_id}"${chosen.has(p.place_id) ? ' checked' : ''}>
          <span><span class="pill" style="background: ${COLORS[warmOf(p)]}; color: #fff">${warmOf(p) === 'Never' ? 'Never contacted' : warmOf(p)}</span><b>${esc(p.place_name)}</b>
          <span class="sd">${esc(p.place_type_name)}${p.neighborhood_or_town_name ? ' · ' + esc(p.neighborhood_or_town_name) : ''}${p.place_phone ? ' · ' + esc(p.place_phone) : ''}${p.homes_inside ? ` · ${p.homes_inside} homes` : ''}${p.last_contact_on ? ` · last contact ${fmtDay(p.last_contact_on)}, ${p.last_contact_on.slice(0, 4)}` : ''}${p.queued_open ? ' · already queued' : ''}</span></span></label>`).join('')
        + (list.length > show ? `<button type="button" class="linkbtn" id="qshow">Show 50 more</button>` : '');
      $('#qall').onclick = () => { list.forEach((p) => chosen.add(p.place_id)); draw(false); };
      $('#qnone').onclick = () => { chosen.clear(); draw(false); };
      if ($('#qshow')) $('#qshow').onclick = () => { show += 50; draw(false); };
      $('#qpicked').textContent = `${chosen.size} ${chosen.size === 1 ? 'place' : 'places'} picked`;
      $('#qadd').disabled = !chosen.size;
      // The panel only stays pinned to the bottom of the screen once something is picked.
      $('.qbar').classList.toggle('pinned', chosen.size > 0);
      if (window.L) {
        if (!map) { map = window.L.map('qmap'); window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map); }
        if (layer) layer.remove();
        layer = window.L.layerGroup().addTo(map);
        const pts = [];
        list.forEach((p) => {
          if (p.latitude === null) return;
          pts.push([p.latitude, p.longitude]);
          window.L.circleMarker([p.latitude, p.longitude], { radius: chosen.has(p.place_id) ? 9 : 6, color: chosen.has(p.place_id) ? '#111' : '#fff', weight: chosen.has(p.place_id) ? 3 : 1,
            fillColor: COLORS[warmOf(p)], fillOpacity: 0.9 }).bindPopup(() => cardHTML(p)).addTo(layer);
        });
        if (moveMap) { if (pts.length) map.fitBounds(pts, { padding: [20, 20], maxZoom: 15 }); else map.setView([33.75, -84.39], 11); }
      }
    }
    $('#qmap').addEventListener('click', (e) => { const b = e.target.closest('[data-pin]'); if (b) { togglePick(+b.dataset.pin); if (map) map.closePopup(); } });
    $('#qlist').addEventListener('change', (e) => { if (e.target.type === 'checkbox') togglePick(+e.target.value); });
    $('#qarea').oninput = () => { const v = $('#qarea').value.trim(); if (!v || areas.includes(v)) { f.area = v; show = 50; draw(); } };
    $('#qkinds').onclick = (e) => { const c = e.target.closest('.chip'); if (!c) return; const k = c.dataset.k; if (f.kinds.has(k)) f.kinds.delete(k); else f.kinds.add(k); c.setAttribute('aria-pressed', f.kinds.has(k)); draw(); };
    $('#qwarm').onclick = (e) => { const c = e.target.closest('.chip'); if (!c) return; const w = c.dataset.w; if (f.warm.has(w)) f.warm.delete(w); else f.warm.add(w); c.setAttribute('aria-pressed', f.warm.has(w)); draw(); };
    $('#qmore').onclick = (e) => { const c = e.target.closest('.chip'); if (!c) return; const m = c.dataset.m; f[m] = !f[m]; c.setAttribute('aria-pressed', f[m]); draw(); };
    $('#qsince').onchange = (e) => { f.since = e.target.value; draw(); };
    $('#qout').onchange = (e) => { f.outcome = e.target.value; draw(); };
    $('#qchain').onchange = (e) => { f.chain = e.target.value; draw(); };
    $('#qsort').onchange = (e) => { f.sort = e.target.value; draw(false); };
    $('#qadd').onclick = async () => {
      $('#qadd').disabled = true; $('#qmsg').innerHTML = '';
      try {
        const n = await API.queuePlaces({ p_place_ids: [...chosen], p_step_type: picked_how(),
          p_description: $('#qnote').value.trim() || null, p_due_on: $('#qdue').value || null });
        const skipped = chosen.size - n;
        toast(`Added ${n} ${n === 1 ? 'place' : 'places'} to the queue.${skipped ? ` ${skipped} ${skipped === 1 ? 'was' : 'were'} already queued that way.` : ''}`, 5000);
        chosen.clear(); all = await API.organizerPlaces(); draw(false);
      } catch (err) { $('#qmsg').innerHTML = `<div class="err">${esc(plain(err))}</div>`; $('#qadd').disabled = false; }
    };
    draw();
  },

};

async function routeDone(n) {
  const i = await mascot('cheer', 'Route finished!', `You visited ${n} ${n === 1 ? 'place' : 'places'} today. Thank you!`, ['Start another route', 'Home']);
  go(i === 0 ? 'nearme' : 'start');
}

// On open: go straight to the right screen for this phone.
(async () => {
  app.innerHTML = '<div class="loading">Loading…</div>';
  // If the check itself fails (a weak signal, say), say so and offer a retry.
  // Showing the name box instead would look like being signed out, and joining again would make a duplicate record.
  try { ME = await API.me(); }
  catch (e) {
    app.innerHTML = `<div class="body" style="gap: 14px; padding-top: 40px"><div style="font-size: 18px; font-weight: 600">Could not check who is signed in</div>
      <div class="hint">This is usually a weak signal. You are still signed in. Do not type your name again.</div>
      <div class="small">Details: ${esc(plain(e))}</div><button class="btn" id="retry">Try again</button></div>`;
    $('#retry').onclick = () => location.reload();
    return;
  }
  go(ME || store.get('code') ? 'start' : 'code');
})();
