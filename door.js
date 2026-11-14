// "I'm going here": claiming a door and the full-screen door panel.
// A claim lasts until the visit is logged or for 3 hours, whichever comes first. The database enforces the same rule.
const CLAIM_HOURS = 3;
let claims = {};   // door id -> { by, name, at }

// Full-screen panel, added to the page once.
const panel = document.createElement('div');
panel.id = 'doorPanel';
document.body.appendChild(panel);

const allDoors = () => [...homes, ...places];
const findDoor = ref => allDoors().find(d => d.ref === ref);
const timeOf = t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const minsAgo = t => Math.max(0, Math.round((Date.now() - new Date(t)) / 60000));
const doorTitle = d => d.name ? esc(d.name) : esc(d.building_address + (d.unit ? ', Unit ' + d.unit : ''));
const doorSub = d => d.name ? `${esc(d.type)} · ${esc(d.address)}` : `${esc(d.building_type)} · ${d.home_doors} home door${d.home_doors === '1' ? '' : 's'}`;

// Reads every claim from the last 3 hours. Runs after sign-in and then every minute, so other canvassers' claims show up.
async function loadClaims() {
  await dataReady;
  const since = new Date(Date.now() - CLAIM_HOURS * 3600000).toISOString();
  const { data, error } = await sb.from('claims').select('door_ref, claimed_by, claimed_at, members(display_name)').gt('claimed_at', since);
  if (error || !data) { console.warn('Could not load claims:', error?.message); return; }
  claims = {};
  data.forEach(c => claims[c.door_ref] = { by: c.claimed_by, name: c.members?.display_name || 'Someone', at: c.claimed_at });
  allDoors().forEach(d => d.claimed = !!claims[d.ref]);
  styleAll();
}
let claimTimer = null;
function startClaims() { loadClaims(); clearInterval(claimTimer); claimTimer = setInterval(loadClaims, 60000); }

// The claim lines inside a door's pop-up. A shared address lists every place there, each with its own button.
function claimButtons(d) {
  const here = d.shared_address_with ? places.filter(p => p.address === d.address) : [d];
  return here.map(x => {
    const c = claims[x.ref], label = here.length > 1 ? `<b>${esc(x.name)}:</b> ` : '';
    if (!c) return `<div class="claimline">${label}<button class="go" onclick="claimDoor('${x.ref}')">I'm going here</button></div>`;
    if (c.by === me?.id) return `<div class="claimline">${label}You're going here. <button onclick="openPanel('${x.ref}')">Open</button></div>`;
    return `<div class="claimline">${label}<span class="taken">${esc(c.name)} is going here (${minsAgo(c.at)} min ago)</span>`
         + (me?.is_organizer ? ` <button onclick="releaseClaim('${x.ref}')">Release claim</button>` : '') + '</div>';
  }).join('');
}

// Asks the database for the door. If someone else got there first, says who and refreshes the map.
async function claimDoor(ref) {
  const { data, error } = await sb.rpc('claim_door', { p_ref: ref });
  if (error || !data) { alert('Could not claim this door. Check your signal and try again.' + (error ? '\n\n' + error.message : '')); return; }
  claims[ref] = { by: data.claimed_by, name: data.display_name, at: data.claimed_at };
  findDoor(ref).claimed = true;
  styleAll();
  map.closePopup();
  if (data.claimed_by === me.id) openPanel(ref);
  else alert(`${data.display_name} claimed this door first.`);
}

// Lets go of a claim. Canvassers can release their own; organizers can release anyone's.
async function releaseClaim(ref) {
  const { error } = await sb.from('claims').delete().eq('door_ref', ref);
  if (error) { alert('Could not release the claim: ' + error.message); return; }
  delete claims[ref];
  findDoor(ref).claimed = false;
  styleAll();
  map.closePopup();
  closePanel();
}

function openPanel(ref) {
  const d = findDoor(ref), c = claims[ref];
  const until = c ? new Date(new Date(c.at).getTime() + CLAIM_HOURS * 3600000) : null;
  panel.innerHTML = `
    <div class="dp-top"><button onclick="closePanel()">← Back to map</button></div>
    <div class="dp-body">
      <h2>${doorTitle(d)}</h2>
      <div class="muted" style="font-size:14px">${doorSub(d)}</div>
      ${c && c.by === me.id ? `<div class="dp-claim">You're going here. Claimed at ${timeOf(c.at)}. If no visit is logged, the claim ends at ${timeOf(until)}.</div>` : ''}
      ${d.lastVisit ? visitHtml(d.lastVisit) : '<div class="visit muted" style="font-size:14px">No visits logged yet.</div>'}
      <div class="dp-actions">
        <button class="go" disabled>Log this visit (coming next)</button>
        ${c && c.by === me.id ? `<button onclick="releaseClaim('${ref}')">Release my claim</button>` : ''}
      </div>
    </div>`;
  panel.classList.add('open');
}
function closePanel() { panel.classList.remove('open'); }