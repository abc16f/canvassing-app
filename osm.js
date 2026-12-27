// Places that are not on our list yet, looked up on OpenStreetMap near a spot.
// Nothing here is saved anywhere: a new place joins our list only when someone logs a visit, call, or message there.
// Chains (anything OpenStreetMap tags with a brand) are left out, and so are places already on our list.
(function (root) {
  const OVERPASS = 'https://overpass-api.de/api/interpreter';
  const AMENITY = 'restaurant|fast_food|cafe|ice_cream|bar|pub|place_of_worship|library|community_centre|social_centre|fuel|car_repair|social_facility|food_bank|childcare|kindergarten|school|college|university|townhall';

  // OpenStreetMap's tags, turned into the app's kinds of place. Returns a type name, or null to leave it out.
  function typeFor(t) {
    const a = t.amenity, s = t.shop;
    // Medical places are left out: dentists, doctors, clinics, pharmacies, hospitals, and anything OpenStreetMap tags as health care.
    if (t.healthcare || ['pharmacy', 'clinic', 'doctors', 'dentist', 'hospital'].includes(a) || ['chemist', 'optician', 'medical_supply', 'hearing_aids'].includes(s)) return null;
    if (a === 'restaurant' || a === 'fast_food') return 'Restaurant';
    if (a === 'bar' || a === 'pub') return 'Bar';
    if (a === 'cafe' || a === 'ice_cream' || s === 'bakery' || s === 'coffee' || s === 'tea' || s === 'confectionery' || s === 'pastry') return 'Coffee, tea, or dessert';
    if (s === 'supermarket' || s === 'convenience' || s === 'grocery' || s === 'greengrocer' || s === 'butcher' || s === 'deli' || a === 'fuel') return 'Grocery or convenience store';
    if (s === 'hairdresser' || s === 'beauty' || s === 'barber' || s === 'cosmetics' || s === 'nails') return 'Salon, barber, or beauty';
    if (s === 'car_repair' || a === 'car_repair' || s === 'tyres' || s === 'car_parts') return 'Auto shop';
    if (a === 'place_of_worship') return 'Church';
    if (a === 'library') return 'Library';
    if (a === 'community_centre') return 'Recreation or community center';
    if (a === 'food_bank' || t.social_facility === 'food_bank') return 'Food pantry';
    if (a === 'social_facility' && t['social_facility:for'] === 'senior') return 'Senior center';
    if (a === 'social_facility' || a === 'social_centre') return 'Social service';
    if (a === 'school') return 'School';
    if (a === 'college' || a === 'university') return 'College or university';
    if (a === 'townhall') return 'Government office';
    if (a === 'childcare' || a === 'kindergarten') return 'Childcare';
    if (t.tourism === 'hotel' || t.tourism === 'motel' || t.tourism === 'guest_house') return 'Hotel or inn';
    if (t.leisure === 'fitness_centre' || t.leisure === 'sports_centre') return 'Gym or sports club';
    if (s && s !== 'vacant' && s !== 'yes') return 'Other shop';
    return null;
  }
  const isChain = (t) => !!(t.brand || t['brand:wikidata'] || t['brand:wikipedia']);
  // "St. Paul's A.M.E. Church" and "st pauls ame church" match.
  const norm = (x) => String(x || '').toLowerCase().replace(/&/g, ' and ').replace(/['’.]/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|inc|llc)\b/g, ' ').replace(/\s+/g, ' ').trim();
  // "1085 Ponce de Leon Ave NE" and "1085 Ponce De Leon Avenue" match on number plus first word of the street.
  const addrKey = (street) => { const m = norm(street).match(/^(\d+)\s+(\w+)/); return m ? m[1] + ' ' + m[2] : ''; };
  function miles(lat1, lng1, lat2, lng2) {
    const r = Math.PI / 180, dlat = (lat2 - lat1) * r, dlng = (lng2 - lng1) * r;
    const h = Math.sin(dlat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dlng / 2) ** 2;
    return 3958.8 * 2 * Math.asin(Math.sqrt(h));
  }

  // Turns Overpass results into new places, minus chains, places with no kind, and places already on our list.
  // types: the app's place types [{place_type_id, place_type_name, place_group_id}]; groups: [{place_group_id, place_group_name}]
  // known: our places [{place_name, street_address}]; groupIds: the kinds of place wanted (null means any).
  function candidates(elements, { lat, lng, maxMiles, types, groups, known, groupIds, gone }) {
    const typeByName = new Map(types.map((t) => [t.place_type_name, t]));
    const groupById = new Map(groups.map((g) => [g.place_group_id, g]));
    const names = new Set(known.map((k) => norm(k.place_name)).filter(Boolean));
    const addrs = new Set(known.map((k) => addrKey(k.street_address)).filter(Boolean));
    const seen = new Set(), out = [];
    for (const e of elements) {
      const t = e.tags || {}, name = (t.name || '').trim();
      const plat = e.lat ?? (e.center && e.center.lat), plng = e.lon ?? (e.center && e.center.lon);
      if (!name || plat == null || isChain(t)) continue;
      const type = typeByName.get(typeFor(t));
      if (!type || (groupIds && !groupIds.includes(type.place_group_id))) continue;
      const key = `osm:${e.type}/${e.id}`, n = norm(name);
      const street = [t['addr:housenumber'], t['addr:street']].filter(Boolean).join(' ');
      if ((gone && gone.has(key)) || names.has(n) || seen.has(n) || (street && addrs.has(addrKey(street)))) continue;
      const d = miles(lat, lng, plat, plng);
      if (maxMiles && d > maxMiles) continue;
      seen.add(n);
      const g = groupById.get(type.place_group_id) || {};
      out.push({ place_id: null, is_new: true, osm_key: key, place_name: name, place_type_id: type.place_type_id, place_type_name: type.place_type_name,
        place_group_id: type.place_group_id, place_group_name: g.place_group_name, good_for_walk_ins: g.good_for_walk_ins,
        latitude: plat, longitude: plng, miles: Math.round(d * 100) / 100, miles_from_start: Math.round(d * 100) / 100,
        street_address: street || null, city: t['addr:city'] || null, zip: t['addr:postcode'] || null,
        place_phone: t.phone || t['contact:phone'] || null, place_website: t.website || t['contact:website'] || null });
    }
    return out.sort((a, b) => a.miles - b.miles);
  }

  // Asks OpenStreetMap for named places within the distance. Results are kept for the session, per spot and distance.
  const cache = new Map();
  async function fetchNear(lat, lng, maxMiles) {
    const key = `${lat.toFixed(3)},${lng.toFixed(3)},${maxMiles}`;
    if (cache.has(key)) return cache.get(key);
    const r = Math.round(Math.min(maxMiles, 5) * 1609.344), at = `(around:${r},${lat},${lng})`;
    const q = `[out:json][timeout:25];(nwr${at}["shop"]["name"];nwr${at}["amenity"~"^(${AMENITY})$"]["name"];`
      + `nwr${at}["tourism"~"^(hotel|motel|guest_house)$"]["name"];nwr${at}["leisure"~"^(fitness_centre|sports_centre)$"]["name"];);out center tags;`;
    // Gives up after 12 seconds, so a slow answer never holds up the route; the app then uses our list only.
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 12000);
    let res;
    try { res = await fetch(OVERPASS, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: stop.signal }); }
    finally { clearTimeout(timer); }
    if (!res.ok) throw new Error('OpenStreetMap did not answer');
    const els = (await res.json()).elements || [];
    cache.set(key, els);
    return els;
  }

  // Orders stops as a walk: start, then the nearest stop not yet used, and so on.
  function walkOrder(stops, lat, lng) {
    const left = stops.slice(), out = [];
    let here = { lat, lng };
    while (left.length) {
      let bi = 0, bd = Infinity;
      left.forEach((s, i) => { const d = miles(here.lat, here.lng, s.latitude, s.longitude); if (d < bd) { bd = d; bi = i; } });
      const s = left.splice(bi, 1)[0];
      out.push(s); here = { lat: s.latitude, lng: s.longitude };
    }
    return out;
  }

  root.OSM = { typeFor, isChain, norm, addrKey, miles, candidates, fetchNear, walkOrder };
  if (typeof module !== 'undefined') module.exports = root.OSM;
})(typeof window !== 'undefined' ? window : globalThis);
