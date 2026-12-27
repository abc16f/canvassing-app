// Every database call the app makes goes through this file.
// The publishable key is meant to be public. The database's access rules decide what each person can see,
// and a person sees nothing until they join with a group's sign-in code.
const SUPABASE_URL = window.APP_SUPABASE_URL || 'https://fsmrqphsvapnlghkpcmv.supabase.co';
const SUPABASE_KEY = window.APP_SUPABASE_KEY || 'sb_publishable_HwtYNPyU_ElOwGp7OvGUFQ_wdlgatgb';

window.API = (() => {
  const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

  // Turns a database error into a thrown error with a readable message.
  async function run(promise) {
    const { data, error } = await promise;
    if (error) throw new Error(error.message);
    return data;
  }
  const rpc = (fn, args) => run(sb.rpc(fn, args));

  return {
    async session() {
      const { data } = await sb.auth.getSession();
      return data.session;
    },
    // Volunteers sign in without an email. The phone keeps the sign-in until they tap Start over.
    async signInAnonymously() {
      const { error } = await sb.auth.signInAnonymously();
      if (error) throw new Error(error.message);
    },
    async signOut() { await sb.auth.signOut(); },

    // The signed-in person's own record, or null if they have not joined a group yet.
    async me() {
      const s = await this.session();
      if (!s) return null;
      // Works on any of the person's phones, not just the first one.
      const rows = await rpc('my_person', {});
      return (rows && rows[0]) || null;
    },
    join: (code, name, personId = null) => rpc('join_as_volunteer', { p_code: code, p_name: name, p_person_id: personId }),
    // Volunteers in the group whose names start like the one typed, for "Is this you?" on a new phone.
    nameMatches: (code, name) => rpc('volunteer_name_matches', { p_code: code, p_name: name }),

    // The short lists that fill the buttons on each screen.
    async lookups() {
      const [groups, outcomes, commitments, answers, roles, msgTypes, types] = await Promise.all([
        run(sb.from('place_group').select('place_group_id, place_group_name, good_for_walk_ins, sort_order').order('sort_order')),
        run(sb.from('visit_outcome').select('visit_outcome_id, visit_outcome_name, sort_order').order('sort_order')),
        run(sb.from('commitment').select('commitment_id, commitment_name, sort_order, check_in_text, check_in_days').order('sort_order')),
        run(sb.from('commitment_answer').select('commitment_answer_id, commitment_answer_name, sort_order').order('sort_order')),
        run(sb.from('person_role').select('person_role_id, person_role_name, sort_order').order('sort_order')),
        run(sb.from('message_type').select('message_type_id, message_type_name, sort_order').order('sort_order')),
        run(sb.from('place_type').select('place_type_id, place_type_name, place_group_id').order('place_type_name')),
      ]);
      return { groups, outcomes, commitments, answers, roles, msgTypes, types };
    },

    placesNear: (a) => rpc('places_near', a),
    groupCounts: (a) => rpc('group_counts', a),

    // Street address lookup from OpenStreetMap. Only runs when someone taps Find, so it stays well under their one-per-second limit.
    async geocode(text) {
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=us&addressdetails=1'
        + '&viewbox=-85.7,35.1,-80.8,30.3&q=' + encodeURIComponent(text);
      const r = await fetch(url, { headers: { 'Accept-Language': 'en' } });
      if (!r.ok) throw new Error('Address lookup failed (' + r.status + ')');
      return (await r.json()).map((x) => {
        const a = x.address || {};
        return { label: x.display_name, lat: +x.lat, lng: +x.lon,
          street: [a.house_number, a.road].filter(Boolean).join(' '), city: a.city || a.town || a.village || a.suburb || '', zip: a.postcode || '' };
      });
    },

    // Looks up a business or building by name on OpenStreetMap, within about 3 miles of a point.
    // Called once when the volunteer finishes typing a name, never on each letter (OpenStreetMap's rules).
    async findOnMap(name, lat, lng) {
      const d = 0.045;
      const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=4&countrycodes=us&addressdetails=1&extratags=1&bounded=1'
        + `&viewbox=${lng - d},${lat + d},${lng + d},${lat - d}&q=` + encodeURIComponent(name);
      const r = await fetch(url, { headers: { 'Accept-Language': 'en' } });
      if (!r.ok) throw new Error('Map lookup failed (' + r.status + ')');
      return (await r.json()).map((x) => {
        const a = x.address || {};
        const street = [a.house_number, a.road].filter(Boolean).join(' ');
        const t = x.extratags || {};   // phone and website, when someone has added them to OpenStreetMap
        return { name: x.name || x.display_name.split(',')[0], label: x.display_name, lat: +x.lat, lng: +x.lon,
          street, city: a.city || a.town || a.village || a.suburb || '', zip: a.postcode || '',
          phone: t.phone || t['contact:phone'] || '', website: t.website || t['contact:website'] || t.url || '' };
      });
    },

    setPlacePhone: (a) => rpc('set_place_phone', a),
    nextStepsOpen: (a) => rpc('place_next_steps_open', a),
    addNextStep: (a) => rpc('add_place_next_step', a),
    closeNextSteps: (a) => rpc('close_place_next_steps', a),
    setWarmth: (a) => rpc('set_event_warmth', a),
    changeNextStep: (a) => rpc('change_place_next_step', a),
    markNextStepNotNeeded: (id) => rpc('mark_place_next_step_not_needed', { p_place_next_step_id: id }),
    starNextStep: (a) => rpc('star_place_next_step', a),
    setPlaceContact: (a) => rpc('set_place_contact', a),
    // Current contact details for one place.
    placeContact: (id) => run(sb.from('place').select('place_phone, place_email, place_website, place_contact_form_url').eq('place_id', id).single()),

    // Sends the spoken note to the fill-answers server function, which asks Claude Haiku to read it.
    async fillAnswers(body) {
      const { data, error } = await sb.functions.invoke('fill-answers', { body });
      if (error) throw error;
      return (data && data.answers) || {};
    },

    // Finds places in the database by name, for adding a must visit.
    searchPlaces(text) {
      const safe = text.replace(/[%_\\]/g, (c) => '\\' + c);
      return run(sb.from('place').select('place_id, place_name, street_address, city')
        .ilike('place_name', `%${safe}%`).not('place_geom', 'is', null).order('place_name').limit(8));
    },

    startRoute: (a) => rpc('start_solo_route', a),
    routeStops: (routeId) => run(sb.from('planned_route_stop')
      .select('planned_route_stop_id, stop_number, must_visit, stop_removed, place_id, place(place_name, street_address, city, place_type(place_type_name, place_group(good_for_walk_ins)))')
      .eq('planned_route_id', routeId).eq('stop_removed', false).order('stop_number')),
    // Which stops on the route already have a saved visit.
    async visitedStopIds(stopIds) {
      if (!stopIds.length) return [];
      const rows = await run(sb.from('visit').select('planned_route_stop_id').in('planned_route_stop_id', stopIds));
      return rows.map((r) => r.planned_route_stop_id);
    },
    addContact: (a) => rpc('add_contact', a),
    placesNearby: (a) => rpc('places_nearby', a),
    // The numbered call list, claims, and the organizer queue.
    callPriority: () => rpc('call_priority', {}),
    claimPlace: (id) => rpc('claim_place', { p_place_id: id }),
    unclaimPlace: (id) => rpc('unclaim_place', { p_place_id: id }),
    organizerPlaces: () => rpc('organizer_places', {}),
    queuePlaces: (a) => rpc('queue_places', a),
    // Every place's name and street, closed ones included, for spotting OpenStreetMap places we already have.
    async placeNames() {
      const out = [];
      for (let at = 0; ; at += 1000) {
        const r = await run(sb.from('place').select('place_name, street_address').order('place_id').range(at, at + 999));
        out.push(...r); if (r.length < 1000) return out;
      }
    },
    // Every place on the list, in the same shape as placesNearby, for when the phone's location is not available.
    async allPlaces() {
      const page = async (q) => { const out = []; for (let at = 0; ; at += 1000) { const r = await run(q().range(at, at + 999)); out.push(...r); if (r.length < 1000) return out; } };
      const [places, events] = await Promise.all([
        page(() => sb.from('place').select('place_id, place_name, street_address, city, place_phone, needs_check, still_open, place_type(place_type_name, place_group(place_group_name, good_for_walk_ins))').order('place_name')),
        page(() => sb.from('event').select('place_id, event_type, datetime_start').in('event_type', ['visit', 'phone call', 'message']).not('place_id', 'is', null).order('event_id'))]);
      const day = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
      const last = {};
      events.forEach((e) => {
        if (!e.datetime_start) return;
        const k = { visit: 'v', 'phone call': 'c', message: 'm' }[e.event_type], d = day(e.datetime_start), l = last[e.place_id] || (last[e.place_id] = {});
        if (!l[k] || d > l[k]) l[k] = d;
      });
      return places.filter((p) => p.place_type && p.place_type.place_group && p.place_type.place_group.place_group_name !== 'Houses' && p.still_open !== 'No')
        .map((p) => ({ place_id: p.place_id, place_name: p.place_name, place_type_name: p.place_type.place_type_name,
          place_group_name: p.place_type.place_group.place_group_name, good_for_walk_ins: p.place_type.place_group.good_for_walk_ins,
          street_address: p.street_address, city: p.city, place_phone: p.place_phone, miles: null, needs_check: p.needs_check,
          last_visit_on: (last[p.place_id] || {}).v || null, last_call_on: (last[p.place_id] || {}).c || null, last_message_on: (last[p.place_id] || {}).m || null }))
        .sort((a, b) => a.place_group_name.localeCompare(b.place_group_name) || a.place_name.localeCompare(b.place_name));
    },
    similarPlaces: (a) => rpc('similar_places', a),
    addPlace: (a) => rpc('add_place', a),
    noteNewPlace: (a) => rpc('note_new_place', a),
    logPhoneCall: (a) => rpc('log_phone_call', a),
    logMessage: (a) => rpc('log_message', a),
    // Saves a visit with all its answers to what happened. Until the database update for several
    // answers is run, the old version takes one answer, so fall back to the first one.
    async logVisit(a) {
      try { return await rpc('log_visit', a); }
      catch (e) {
        if (!/p_visit_outcome_ids|Could not find the function|PGRST202/i.test(e.message + ' ' + (e.code || ''))) throw e;
        const { p_visit_outcome_ids, ...rest } = a;
        return rpc('log_visit', { ...rest, p_visit_outcome_id: p_visit_outcome_ids[0] });
      }
    },
    endRoute: (a) => rpc('end_route', a),
  };
})();
