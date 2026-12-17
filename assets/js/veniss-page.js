/* VeNiss page script, loaded on every page by config/page-layout/html-head.hbs.
   ES5, no build step. One observer refreshes everything below on DOM changes:
   - Map page: "[Island]" layer-card chips (decorate)
   - Sectioned forms (.vf-preview): section counts, location labels, building phases
     (dates, order, overlaps, viewers), uses checks, and the 2D/3D pickers. */
(function () {
  /* Turns a leading "[Island]" prefix in map layer-card titles into a styled
     chip (.veniss-island-tag). The layers panel component only renders the
     author field as the card title, so the island name travels in that string
     (set by the tiles-layers-query in the Map template) and is restyled here. */
  var TAG_RE = /^\[([^\]]{1,60})\]\s*/;
  function decorate() {
    var labels = document.querySelectorAll('.SemanticMapControls--layerTitle');
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i];
      var textNode = null;
      for (var j = 0; j < label.childNodes.length; j++) {
        var n = label.childNodes[j];
        if (n.nodeType === 3 && TAG_RE.test(n.nodeValue)) { textNode = n; break; }
      }
      if (!textNode) continue;
      var m = textNode.nodeValue.match(TAG_RE);
      textNode.nodeValue = textNode.nodeValue.replace(TAG_RE, '');
      var tag = label.querySelector('.veniss-island-tag');
      if (!tag) {
        tag = document.createElement('span');
        tag.className = 'veniss-island-tag';
        label.insertBefore(tag, label.firstChild);
      }
      tag.textContent = m[1];
    }
  }
  /* Form section index (.vf-index__link > .vf-count, "2 of 6"): filled out of
     visible fields per section. A field is a labelled input not inside another
     one (dates and composites count once); hidden tabs and switch cases are
     skipped. Reads live values: React never writes typed text back to the
     value attribute, so the old CSS counters went stale. */
  var FIELD = '.semantic-form-input-decorator--with-header';
  function isFilled(f) {
    if (f.querySelector('input[type=checkbox]:checked, .RemovableBadge, .resource-card')) return true;
    // The language picker next to a text always shows a value ("No language").
    var values = f.querySelectorAll('.Select-value');
    for (var v = 0; v < values.length; v++) if (!values[v].closest('.plain-text-field__language')) return true;
    var inputs = f.querySelectorAll('input.form-control, textarea');
    for (var k = 0; k < inputs.length; k++) if (inputs[k].value.trim()) return true;
    return false;
  }
  function countSections() {
    var links = document.querySelectorAll('.vf-preview .vf-index__link[href^="#"]');
    for (var i = 0; i < links.length; i++) {
      var count = links[i].querySelector('.vf-count');
      var section = count && links[i].closest('.vf-preview').querySelector(links[i].getAttribute('href'));
      if (!section) continue;
      var fields = section.querySelectorAll(FIELD), total = 0, filled = 0;
      for (var j = 0; j < fields.length; j++) {
        var outer = fields[j].parentElement.closest(FIELD);
        if ((outer && section.contains(outer)) || !fields[j].getClientRects().length) continue;
        if (getComputedStyle(fields[j]).visibility === 'hidden') continue; // e.g. rsp:FormEntityRecord
        total++;
        if (isFilled(fields[j])) filled++;
      }
      var text = total ? filled + ' of ' + total : '';
      if (count.textContent !== text) count.textContent = text; // guard: our own write re-triggers the observer
    }
  }
  /* Location (.vf-location-label under the switch): the location as it will
     read once saved, built from the parts of the visible case:
     "<archive path or place or publication>, <carrier type> <carrier name>".
     The carrier type is written as its abbreviation ("Folio" -> "c.") when the
     archival_unit_types vocabulary has one; loaded once, keyed by every label. */
  var ABBR_QUERY = 'PREFIX crm: <http://www.cidoc-crm.org/cidoc-crm/> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> ' +
    'SELECT DISTINCT ?label ?abbr WHERE { ?t crm:P71i_is_listed_in <https://veniss.net/resource/vocab/archival_unit_types> ; rdfs:label ?label ; ' +
    'crm:P1_is_identified_by ?a . ?a crm:P2_has_type <https://veniss.net/resource/type/abbreviation> ; rdfs:label ?abbr . }';
  var abbreviations = null; // null: not requested yet; {}: loading or failed (full names are used)
  function loadAbbreviations() {
    abbreviations = {};
    fetch('/sparql', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/sparql-results+json' },
      body: 'query=' + encodeURIComponent(ABBR_QUERY)
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (json) {
      if (!json) return;
      json.results.bindings.forEach(function (b) { abbreviations[b.label.value.trim().toLowerCase()] = b.abbr.value.trim(); });
      schedule();
    }).catch(function () {});
  }
  function locationLabels() {
    var labels = document.querySelectorAll('.vf-preview .vf-location-label');
    if (labels.length && !abbreviations) loadAbbreviations();
    for (var i = 0; i < labels.length; i++) {
      var sec = labels[i].closest('.vf-section');
      var text = function (sel) { var el = sec.querySelector(sel); return el ? el.textContent.trim() : ''; };
      var place = text('#source_location_archival .RemovableBadge__content, #source_location_current .RemovableBadge__content, #source_forms_part_of_secondary_source .Select-value-label');
      var nameInput = sec.querySelector('#source_location_carrier_name input.form-control');
      var type = text('#source_location_carrier_type .Select-value-label');
      var carrier = [abbreviations[type.toLowerCase()] || type, nameInput ? nameInput.value.trim() : '']
        .filter(Boolean).join(' ');
      var full = [place, carrier].filter(Boolean).join(', ');
      labels[i].hidden = !full;
      if (labels[i].textContent !== full) labels[i].textContent = full; // guard: our own write re-triggers the observer
    }
  }
  /* Building phases (.vf-phase): when a phase's 2D footprint changes (typed or
     picked on the map), Begin and End are filled from the GIS. First from the island's
     QGIS buildings table (buildings_dates: first start and last end of the footprint's
     sources; no End if still standing), else from buildings_all_temporal (PRODUCTION.veniss_data:
     a phase ends the year before the next one starts). Values already there when
     the form loads are left alone. Typed into the date inputs as the editor would,
     so DatePickerInput completes "1633" to 1633-01-01 / 1633-12-31. */
  var GIS_PREFIXES = 'PREFIX veniss_sql: <http://www.researchspace.org/resource/system/service/veniss_sql#> ' +
    'PREFIX rs_sql_sail: <http://www.researchspace.org/resource/system/sql#> ';
  var GIS_SERVICE = 'SERVICE <http://www.researchspace.org/resource/system/repository/federation#geosql> { ?r rs_sql_sail:hasQueryId ';
  var GIS_QUERIES = [
    GIS_PREFIXES + 'SELECT ?bob ?eoe ?wkt WHERE { ' + GIS_SERVICE + '"buildings_dates" ; veniss_sql:bw_id ?bw_id ; veniss_sql:bob ?bob ; veniss_sql:wkt ?wkt . ' +
      'OPTIONAL { ?r veniss_sql:eoe ?eoe } } FILTER(STR(?bw_id) = "__ID__") } LIMIT 1',
    GIS_PREFIXES + 'SELECT ?bob ?eoe ?wkt WHERE { ' + GIS_SERVICE + '"buildings_all_temporal" ; ' +
      'veniss_sql:bw_id ?bw_id ; veniss_sql:bob ?bob ; veniss_sql:eoe ?eoe ; veniss_sql:wkt ?wkt . } FILTER(STR(?bw_id) = "__ID__") } LIMIT 1'
  ];
  function gisRow(query, id) {
    return fetch('/sparql?repository=ephedra', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/sparql-results+json' },
      body: 'query=' + encodeURIComponent(query.replace('__ID__', id))
    }).then(function (r) {
      if (r.ok) return r.json();
      // The server's error text is the only clue to why the GIS query failed.
      return r.text().then(function (t) { console.warn('[VeNiss] GIS lookup for ' + id + ' failed (' + r.status + '):', t); return null; });
    }).then(function (json) {
      var b = json && json.results.bindings[0];
      return b && b.bob ? b : null; // no row, or a row without a start date
    });
  }
  /* One GIS row per footprint id ({bob, eoe, wkt} bindings, or null), shared by the
     date filling and the phase viewers. */
  var gisCache = {};
  function gisLookup(id) {
    if (!/^[A-Za-z0-9_.\-]+$/.test(id)) return Promise.resolve(null); // empty, or not an id: never put it in a query
    if (!gisCache[id]) {
      gisCache[id] = gisRow(GIS_QUERIES[0], id)
        .then(function (b) { return b || gisRow(GIS_QUERIES[1], id); })
        .then(function (b) {
          if (!b) console.warn('[VeNiss] No GIS dates for ' + id + ' in buildings_dates or buildings_all_temporal');
          return b;
        })
        .catch(function () { delete gisCache[id]; return null; }); // network error: try again next time
    }
    return gisCache[id];
  }
  var seenFootprint = new WeakMap();
  var setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  function typeInto(input, text) {
    if (!input || input.value === text) return;
    setInputValue.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  function phaseFootprint(phase) {
    var el = phase.querySelector('.vf-phase__2d .Select-value-label');
    return el ? el.textContent.trim() : '';
  }
  function phaseDates() {
    var phases = document.querySelectorAll('.vf-preview .vf-phase');
    for (var i = 0; i < phases.length; i++) {
      var phase = phases[i], id = phaseFootprint(phase);
      if (!seenFootprint.has(phase)) { seenFootprint.set(phase, id); continue; }
      if (seenFootprint.get(phase) === id) continue;
      seenFootprint.set(phase, id);
      // Phases may share a footprint, but its GIS dates span the whole building: fill only the first use.
      if (id && !samePhase(Array.prototype.slice.call(phases), i)) fillPhaseDates(phase, id);
    }
  }
  function fillPhaseDates(phase, id) {
    gisLookup(id).then(function (b) {
      if (!b || phaseFootprint(phase) !== id) return; // no GIS dates, or the footprint changed meanwhile
      var inputs = phase.querySelectorAll('.vf-phase__dates .date-picker-field input');
      typeInto(inputs[0], b.bob ? b.bob.value : '');
      typeInto(inputs[1], b.eoe ? b.eoe.value : '');
    });
  }
  /* Phase viewer (.vf-phase__viz, right of each phase): 2D draws the phase's footprint
     (and the previous phase's, dashed) over basemap tiles, from the GIS row above, so it
     works before saving. 3D moves the form's one tileset-3d-viewer (.vf-live3d) over the
     viewer and shows only this phase's 3D model, at its survey for the phase: one 3D view at a time. */
  var TILE_URL = '/proxy/mapbox/styles/v1/mapbox/light-v10/tiles/256/';
  var MERC = 20037508.342789244; // EPSG:3857 half-width; the GIS wkt is in 3857
  var vizMode = new WeakMap(); // phase -> '3d' while its 3D view is open
  function phaseBegin(phase) {
    var input = phase.querySelector('.vf-phase__dates .date-picker-field input');
    return dayOf(input && input.value, false);
  }
  function previousPhase(phase, phases) {
    var mine = phaseBegin(phase), best = null, bestDay = '';
    for (var i = 0; mine && i < phases.length; i++) {
      var day = phaseBegin(phases[i]);
      if (phases[i] !== phase && day && day < mine && day > bestDay) { best = phases[i]; bestDay = day; }
    }
    return best;
  }
  function wktRings(wkt) { // innermost "(x y, x y, ...)" groups of a (MULTI)POLYGON
    return (wkt.match(/\([^()]+\)/g) || []).map(function (ring) {
      return ring.slice(1, -1).split(',').map(function (p) { var xy = p.trim().split(/\s+/); return [+xy[0], +xy[1]]; });
    });
  }
  function drawFootprint(stage, cur, prev) {
    var W = stage.clientWidth || 300, H = stage.clientHeight || 200;
    var x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    cur.concat(prev).forEach(function (ring) { ring.forEach(function (p) {
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
    }); });
    var z = 19, res = 2 * MERC / 256 / Math.pow(2, z);
    while (z > 12 && ((x1 - x0) / res > W * 0.6 || (y1 - y0) / res > H * 0.6)) { z--; res *= 2; } // fit in 60% of the box
    var left = ((x0 + x1) / 2 + MERC) / res - W / 2, top = (MERC - (y0 + y1) / 2) / res - H / 2, html = '';
    for (var tx = Math.floor(left / 256); tx * 256 < left + W; tx++) {
      for (var ty = Math.floor(top / 256); ty * 256 < top + H; ty++) {
        html += '<img alt="" src="' + TILE_URL + z + '/' + tx + '/' + ty + '" style="left:' + (tx * 256 - left) + 'px;top:' + (ty * 256 - top) + 'px">';
      }
    }
    function polygons(list, cls) {
      return list.map(function (ring) {
        return '<polygon class="' + cls + '" points="' + ring.map(function (p) {
          return ((p[0] + MERC) / res - left).toFixed(1) + ',' + ((MERC - p[1]) / res - top).toFixed(1);
        }).join(' ') + '"/>';
      }).join('');
    }
    stage.innerHTML = html + '<svg width="' + W + '" height="' + H + '" aria-hidden="true">' + polygons(prev, 'vf-viz__prev') + polygons(cur, 'vf-viz__cur') + '</svg>';
  }
  function renderViz(phase, phases, live) {
    var viz = phase.querySelector('.vf-phase__viz');
    if (!viz) return;
    var id = phaseFootprint(phase), prev = previousPhase(phase, phases), prevId = prev ? phaseFootprint(prev) : '';
    var model = phaseModel(phase), can3d = !!(live && model);
    if (!can3d) vizMode.delete(phase);
    var mode = vizMode.get(phase) || '2d', key = [mode, id, prevId, model, can3d].join('|');
    if (viz.getAttribute('data-vf-key') === key) return; // unchanged; also stops our own writes re-triggering
    viz.setAttribute('data-vf-key', key);
    viz.innerHTML = '<div class="vf-viz__bar"><span>This phase</span><span class="vf-viz__seg">' +
      '<button type="button" data-vf-mode="2d" aria-pressed="' + (mode === '2d') + '">2D</button>' +
      '<button type="button" data-vf-mode="3d" aria-pressed="' + (mode === '3d') + '"' +
      (can3d ? '' : ' disabled title="No 3D model id in this phase"') + '>3D</button></span></div>' +
      '<div class="vf-viz__stage"></div><div class="vf-viz__foot"></div>';
    var stage = viz.querySelector('.vf-viz__stage'), foot = viz.querySelector('.vf-viz__foot');
    if (mode === '3d') { foot.textContent = '3D model ' + model; return; } // placeLive adds the survey year
    if (!id) { stage.innerHTML = '<p class="vf-viz__empty">No 2D footprint yet: type its id, or choose it on the map.</p>'; return; }
    stage.innerHTML = '<p class="vf-viz__empty">Loading ' + esc(id) + '…</p>';
    Promise.all([gisLookup(id), prevId ? gisLookup(prevId) : null]).then(function (rows) {
      if (viz.getAttribute('data-vf-key') !== key) return; // changed meanwhile
      if (!rows[0] || !rows[0].wkt) { stage.innerHTML = '<p class="vf-viz__empty">' + esc(id) + ' is not in the GIS database.</p>'; return; }
      var prevRings = rows[1] && rows[1].wkt ? wktRings(rows[1].wkt.value) : [];
      drawFootprint(stage, wktRings(rows[0].wkt.value), prevRings);
      foot.textContent = id + (prevRings.length ? ' · dashed: previous phase ' + prevId : '');
    });
  }
  function placeLive(live, phase) {
    var stage = phase && phase.querySelector('.vf-viz__stage'), style = '';
    if (stage) {
      var m = live.offsetParent.getBoundingClientRect(), s = stage.getBoundingClientRect();
      style = 'left:' + (s.left - m.left) + 'px;top:' + (s.top - m.top) + 'px;width:' + s.width + 'px;height:' + s.height + 'px';
    }
    if ((live.getAttribute('style') || '') !== style) {
      live.setAttribute('style', style); // empty: back off-screen (CSS)
      window.dispatchEvent(new Event('resize')); // the viewer re-reads its size
    }
    if (!stage) return;
    var viewer = live.querySelector('.tileset-3d-viewer'), model = phaseModel(phase), code = islandCode(phase);
    if (!viewer || !code) return;
    manifest(code).then(function (buildings) {
      // The model's survey closest before the phase's End (today if open), else its first one.
      var entry = buildings && buildings[model], years = entry ? Object.keys(entry.years || {}).sort() : [];
      var end = phase.querySelectorAll('.vf-phase__dates .date-picker-field input')[1];
      var until = +(dayOf(end && end.value, true) || String(new Date().getFullYear())).slice(0, 4);
      var year = years.filter(function (y) { return +y <= until; }).pop() || years[0];
      var url = year ? TILES_URL + entry.path + '/' + year + '/tileset.json' : '';
      // No height offset: the tiles sit at their real height, and this viewer has no terrain (the manifest's height_offset is for a terrain scene).
      viewer.dispatchEvent(new CustomEvent('tileset3dviewer:show', { detail: { url: url } }));
      var foot = phase.querySelector('.vf-viz__foot');
      var text = year ? '3D model ' + model + ' · survey ' + year : '3D model ' + model + ': not in the ' + code + ' manifest';
      if (foot && foot.textContent.indexOf('3D model') === 0 && foot.textContent !== text) foot.textContent = text; // equal: no write, no observer loop
    });
  }
  function esc(text) {
    return String(text).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; });
  }
  function phaseModel(phase) {
    var input = phase.querySelector('.vf-phase__3d input.form-control');
    return input ? input.value.trim() : '';
  }
  /* Phase card title line: "Phase 2 · 1976–today", 2D / 3D chips, Remove phase (which
     presses the card's own RS remove button, hidden by CSS). */
  function renderHead(phase, n) {
    var head = phase.querySelector('.vf-phase__head');
    if (!head) return;
    if (!head.draggable) { head.draggable = true; head.title = 'Drag to reorder'; }
    var inputs = phase.querySelectorAll('.vf-phase__dates .date-picker-field input');
    var from = inputs[0] ? inputs[0].value.slice(0, 4) : '', to = inputs[1] ? inputs[1].value.slice(0, 4) : '';
    // RS draws no remove button at the field's minimum (minOccurs 1: the last phase stays).
    var instance = phase.closest('.cardinality-support__group-instance');
    var canRemove = !!(instance && instance.querySelector(':scope > .cardinality-support__remove-value'));
    var id = phaseFootprint(phase), model = phaseModel(phase), key = [n, from, to, id, model, canRemove].join('|');
    if (head.getAttribute('data-vf-key') === key) return;
    head.setAttribute('data-vf-key', key);
    function chip(kind, value) {
      return value ? '<span class="vf-chip vf-chip--' + kind.toLowerCase() + '">' + kind + ' ' + esc(value) + '</span>'
        : '<span class="vf-chip vf-chip--missing">no ' + kind + '</span>';
    }
    head.innerHTML = '<b>Phase ' + n + (from ? ' · ' + esc(from) + '–' + (to ? esc(to) : 'today') : '') + '</b>' +
      chip('2D', id) + chip('3D', model) + '<button type="button" class="btn btn-default btn-xs vf-phase__remove"' +
      (canRemove ? '' : ' disabled title="A building needs at least one phase: change this one instead"') + '>Remove phase</button>';
  }
  /* 3D models: the island's 3D buildings come from the tiles server's manifest
     (metapolis-xdtiler, ifc/<island code>/manifest.json: buildings keyed by id, with the
     survey years that have a model and their variant). The island code is the prefix of
     the footprint ids (LZV_BLDG_1 -> LZV). Under the 3D input: the "Use <2D id>" shortcut
     and what the manifest says about the chosen model. */
  // Tiles server through the RS proxy: its address is config.proxy.xdtiler3d.targetUri (config/proxy.prop).
  var TILES_URL = '/proxy/xdtiler3d/tiles/'; // + manifest entry path (ifc/LZV/buildings/<id>) + /<year>/tileset.json
  var MANIFEST_URL = TILES_URL + 'ifc/CODE/manifest.json';
  var manifestCache = {};
  function manifest(code) {
    if (!manifestCache[code]) {
      manifestCache[code] = fetch(MANIFEST_URL.replace('CODE', code))
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (m) { return (m && m.buildings) || null; })
        .catch(function () { delete manifestCache[code]; return null; });
    }
    return manifestCache[code];
  }
  function islandCode(phase) {
    var ids = [phaseFootprint(phase), phaseModel(phase)];
    document.querySelectorAll('.vf-preview .vf-phase').forEach(function (p) { ids.push(phaseFootprint(p)); });
    for (var i = 0; i < ids.length; i++) {
      var m = /^([A-Z]{2,5})_/.exec(ids[i] || '');
      if (m) return m[1];
    }
    return '';
  }
  function surveys(entry) { // "1892 (B), 2023 (A)"
    return Object.keys(entry.years || {}).sort().map(function (y) { return y + ' (' + entry.years[y] + ')'; }).join(', ');
  }
  function renderSuggest(phase) {
    var box = phase.querySelector('.vf-phase__suggest');
    if (!box) return;
    var id = phaseFootprint(phase), model = phaseModel(phase), code = islandCode(phase), key = [id, model, code].join('|');
    if (box.getAttribute('data-vf-key') === key) return;
    box.setAttribute('data-vf-key', key);
    box.innerHTML = (id && !model ? '<button type="button" class="btn btn-link btn-xs" data-vf-use3d="' + esc(id) + '">Use ' + esc(id) + '</button>' : '') +
      '<p class="vf-phase__3d-info"></p>';
    if (!model || !code) return;
    manifest(code).then(function (buildings) {
      if (box.getAttribute('data-vf-key') !== key) return;
      var entry = buildings && buildings[model], info = box.querySelector('.vf-phase__3d-info');
      info.classList.toggle('vf-phase__3d-info--missing', !entry);
      info.textContent = !buildings ? 'The 3D manifest of ' + code + ' could not be read.'
        : entry ? '3D surveys: ' + surveys(entry) : model + ' is not in the 3D manifest of ' + code + '.';
    });
  }
  /* 3D picker map (start-3d): its "Loading 3D…" cover stays until the RS map is in 3D
     (.researchspace-map-widget--3d), plus a moment for the first models to draw. */
  function pick3dMaps() {
    var maps = document.querySelectorAll('.vf-phase-map--3d:not(.vf-phase-map--ready)');
    for (var i = 0; i < maps.length; i++) {
      if (!maps[i].querySelector('.researchspace-map-widget--3d') || maps[i].hasAttribute('data-vf-3d')) continue;
      maps[i].setAttribute('data-vf-3d', '');
      // shortcut: fixed wait for the first tiles, RS has no "tilesets loaded" signal.
      setTimeout(function (m) { m.classList.add('vf-phase-map--ready'); }.bind(null, maps[i]), 800);
    }
  }
  /* 3D picker survey-year layers (.vf-pick3d-years, data-vf-code): one button per year in the
     island's manifest, latest pressed (the map starts on the latest model of each building). */
  function pick3dYears() {
    var bars = document.querySelectorAll('.vf-pick3d-years[data-vf-code]:not([data-vf-done])');
    for (var i = 0; i < bars.length; i++) (function (bar) {
      bar.setAttribute('data-vf-done', '');
      var code = bar.getAttribute('data-vf-code');
      manifest(code).then(function (buildings) {
        var years = {};
        Object.keys(buildings || {}).forEach(function (k) { Object.keys(buildings[k].years || {}).forEach(function (y) { years[y] = (years[y] || 0) + 1; }); });
        var list = Object.keys(years).sort();
        if (!list.length) return;
        bar.innerHTML = '<span class="vf-pick3d-years__label">Survey</span>' + list.map(function (y, n) {
          return '<button type="button" class="btn btn-default btn-sm" data-vf-year="' + esc(y) + '" aria-pressed="' + (n === list.length - 1) + '">' +
            esc(y) + ' <small>' + years[y] + ' models</small></button>';
        }).join('');
      });
    })(bars[i]);
  }
  /* 2D picker source layers (.vf-pick2d-layers): one button per entry of the map controls'
     colour legend (rows div#color-<source>, hidden ones .…disabledColorGroup; a click on the
     row's label toggles it), plus All / None (the legend's fa-eye / fa-eye-slash buttons). */
  function legendRows(scope) {
    var legend = scope.querySelector('[class*="colorsLegend"]');
    return legend ? Array.prototype.slice.call(legend.querySelectorAll('div[id^="color-"]')) : [];
  }
  function pick2dLayers() {
    var bars = document.querySelectorAll('.vf-pick2d-layers');
    for (var i = 0; i < bars.length; i++) {
      var bar = bars[i], rows = legendRows(bar.parentElement);
      var items = rows.map(function (row) {
        var swatch = row.querySelector('div div');
        return { value: row.id.slice(6), on: !/disabledColorGroup/.test(row.className), color: swatch ? swatch.style.backgroundColor : '' };
      });
      var key = JSON.stringify(items);
      if (bar.getAttribute('data-vf-key') === key) continue;
      bar.setAttribute('data-vf-key', key);
      bar.innerHTML = !items.length ? '' : '<span class="vf-pick-layers__label">Sources</span>' + items.map(function (it) {
        return '<button type="button" class="btn btn-default btn-sm" data-vf-layer="' + esc(it.value) + '" aria-pressed="' + it.on + '">' +
          '<span class="vf-pick-layers__swatch" style="background:' + esc(it.color) + '"></span>' + esc(it.value) + '</button>';
      }).join('') + '<button type="button" class="btn btn-link btn-xs" data-vf-layers="all">All</button>' +
        '<button type="button" class="btn btn-link btn-xs" data-vf-layers="none">None</button>';
    }
  }
  /* 3D picker map popups (.vf-pick3d, template): survey years from the manifest, or
     "Use as 3D model" disabled when the footprint has no 3D model. */
  function pick3dPopups() {
    var popups = document.querySelectorAll('.vf-pick3d:not([data-vf-done])');
    for (var i = 0; i < popups.length; i++) (function (popup) {
      popup.setAttribute('data-vf-done', '');
      var id = popup.getAttribute('data-vf-model'), m = /^([A-Z]{2,5})_/.exec(id || '');
      var info = popup.querySelector('.vf-pick3d__info'), button = popup.querySelector('button');
      if (!m) { info.textContent = 'No 3D model'; button.disabled = true; return; }
      manifest(m[1]).then(function (buildings) {
        var entry = buildings && buildings[id];
        info.textContent = !buildings ? 'The 3D manifest of ' + m[1] + ' could not be read.'
          : entry ? '3D surveys: ' + (surveys(entry) || 'none listed') : 'No 3D model for this building';
        button.disabled = !!buildings && !entry; // manifest unreadable: let the editor decide
      });
    })(popups[i]);
  }
  /* Phase order (display only: the saved data keeps no order). Each phase's RS instance gets
     a CSS order in its list (.vf-phase-list, flex column); React never sets those styles.
     On open: latest Begin first. New phases go last; dragging a title bar moves a phase.
     "Phase N" and the overlap messages follow this order. */
  var phaseRank = new WeakMap(), sortedOnOpen = false, firstSeen = 0, dragPhase = null;
  function phaseInstance(phase) { return phase.closest('.cardinality-support__group-instance'); }
  function orderedPhases() {
    var phases = Array.prototype.slice.call(document.querySelectorAll('.vf-preview .vf-phase'));
    if (!phases.length) return phases;
    if (!firstSeen) { firstSeen = Date.now(); setTimeout(schedule, 3100); }
    // Dates load one phase at a time: sort once all have a Begin (or after 3 s, e.g. a new empty phase).
    if (!sortedOnOpen && (phases.every(function (p) { return phaseBegin(p); }) || Date.now() - firstSeen > 3000)) {
      sortedOnOpen = true;
      phases.slice().sort(function (a, b) { // latest Begin first, phases without one last
        var x = phaseBegin(a), y = phaseBegin(b);
        return x === y ? 0 : !x ? 1 : !y ? -1 : x < y ? 1 : -1;
      }).forEach(function (p, i) { phaseRank.set(phaseInstance(p), i); });
    }
    var next = 0;
    phases.forEach(function (p) { var r = phaseRank.get(phaseInstance(p)); if (r >= next) next = r + 1; });
    phases.forEach(function (p) { if (!phaseRank.has(phaseInstance(p))) phaseRank.set(phaseInstance(p), next++); });
    phases.sort(function (a, b) { return phaseRank.get(phaseInstance(a)) - phaseRank.get(phaseInstance(b)); });
    phases.forEach(function (p, i) {
      var inst = phaseInstance(p);
      phaseRank.set(inst, i);
      if (inst.style.order !== String(i)) inst.style.order = String(i);
      if (!inst.parentElement.classList.contains('vf-phase-list')) inst.parentElement.classList.add('vf-phase-list');
    });
    return phases;
  }
  function movePhase(phase, target, after) {
    var list = orderedPhases().filter(function (p) { return p !== phase; });
    list.splice(list.indexOf(target) + (after ? 1 : 0), 0, phase);
    list.forEach(function (p, i) { phaseRank.set(phaseInstance(p), i); });
    schedule();
  }
  function clearDrop() {
    document.querySelectorAll('.vf-phase--drop-before, .vf-phase--drop-after, .vf-phase--dragging').forEach(function (p) {
      p.classList.remove('vf-phase--drop-before', 'vf-phase--drop-after', 'vf-phase--dragging');
    });
  }
  function dropSide(e, target) { // true: drop after the target (pointer in its lower half)
    var r = target.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  }
  function phaseViewers() {
    var phases = orderedPhases(), live = document.querySelector('.vf-preview .vf-live3d'), open3d = null;
    for (var i = 0; i < phases.length; i++) {
      renderHead(phases[i], i + 1);
      renderSuggest(phases[i]);
      renderViz(phases[i], phases, live);
      if (vizMode.get(phases[i]) === '3d') open3d = phases[i];
    }
    if (live) placeLive(live, open3d);
  }
  /* Overlapping phases: Begin..End ranges that share any day (an empty End runs
     to today) get .vf-phase--overlap and a message naming the other phases. */
  function dayOf(text, end) {
    text = (text || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    if (/^\d{4}$/.test(text)) return text + (end ? '-12-31' : '-01-01');
    return '';
  }
  /* "phase N" of another phase with the same 2D footprint as phases[a], or ''. */
  function samePhase(phases, a) {
    var id = phaseFootprint(phases[a]);
    for (var c = 0; id && c < phases.length; c++) {
      if (c !== a && phaseFootprint(phases[c]) === id) return 'phase ' + (c + 1);
    }
    return '';
  }
  function phaseOverlaps() {
    var phases = orderedPhases(), ranges = [];
    var today = new Date().toISOString().slice(0, 10);
    for (var i = 0; i < phases.length; i++) {
      var inputs = phases[i].querySelectorAll('.vf-phase__dates .date-picker-field input');
      var from = dayOf(inputs[0] && inputs[0].value, false);
      ranges.push(from ? { from: from, to: dayOf(inputs[1] && inputs[1].value, true) || today } : null);
    }
    for (var a = 0; a < phases.length; a++) {
      var others = [];
      for (var c = 0; ranges[a] && c < phases.length; c++) {
        if (c === a || !ranges[c]) continue;
        if (ranges[a].from <= ranges[c].to && ranges[c].from <= ranges[a].to) {
          others.push('phase ' + (c + 1) + (phaseFootprint(phases[c]) ? ' (' + phaseFootprint(phases[c]) + ')' : ''));
        }
      }
      var message = others.length ? 'Dates overlap with ' + others.join(', ') : '';
      if (ranges[a] && ranges[a].from > ranges[a].to) message = 'End is before Begin';
      phases[a].classList.toggle('vf-phase--overlap', !!message);
      if ((phases[a].getAttribute('data-vf-overlap') || '') !== message) phases[a].setAttribute('data-vf-overlap', message);
    }
  }
  /* Uses (.vf-use entries) that begin before the earliest phase's Begin: either a phase
     is missing or the date is wrong. Marked with .vf-use--warn and a message. */
  function useChecks() {
    var phases = document.querySelectorAll('.vf-preview .vf-phase'), first = '';
    for (var i = 0; i < phases.length; i++) {
      var day = phaseBegin(phases[i]);
      if (day && (!first || day < first)) first = day;
    }
    var rows = document.querySelectorAll('.vf-preview .vf-use .cardinality-support__group-instance:not(.cardinality-support_no-header)');
    for (var r = 0; r < rows.length; r++) {
      var input = rows[r].querySelector('.date-picker-field input'), begin = dayOf(input && input.value, false);
      var message = first && begin && begin < first
        ? 'Starts before the earliest phase (' + first.slice(0, 4) + '). Add the earlier phase, or check the date.' : '';
      rows[r].classList.toggle('vf-use--warn', !!message);
      if ((rows[r].getAttribute('data-vf-warn') || '') !== message) rows[r].setAttribute('data-vf-warn', message);
    }
  }
  var scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () { scheduled = false; decorate(); countSections(); locationLabels(); phaseDates(); phaseOverlaps(); phaseViewers(); useChecks(); pick3dMaps(); pick3dYears(); pick2dLayers(); pick3dPopups(); });
  }
  function start() {
    schedule();
    new MutationObserver(schedule).observe(document.body, {
      childList: true, subtree: true, characterData: true
    });
    document.addEventListener('input', schedule, true);
    document.addEventListener('change', schedule, true);
    window.addEventListener('resize', schedule);
    // Phase drag and drop, by the title bar (.vf-phase__head, draggable).
    document.addEventListener('dragstart', function (e) {
      var head = e.target.closest && e.target.closest('.vf-preview .vf-phase__head');
      if (!head) return;
      dragPhase = head.closest('.vf-phase');
      dragPhase.classList.add('vf-phase--dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', ''); // Firefox starts a drag only with data
    });
    document.addEventListener('dragover', function (e) {
      var target = dragPhase && e.target.closest && e.target.closest('.vf-preview .vf-phase');
      if (!target || target === dragPhase) return;
      e.preventDefault();
      var after = dropSide(e, target);
      target.classList.toggle('vf-phase--drop-after', after);
      target.classList.toggle('vf-phase--drop-before', !after);
    });
    document.addEventListener('dragleave', function (e) {
      var target = e.target.closest && e.target.closest('.vf-phase');
      if (target && !target.contains(e.relatedTarget)) target.classList.remove('vf-phase--drop-before', 'vf-phase--drop-after');
    });
    document.addEventListener('drop', function (e) {
      var target = dragPhase && e.target.closest && e.target.closest('.vf-preview .vf-phase');
      if (!target || target === dragPhase) return;
      e.preventDefault();
      movePhase(dragPhase, target, dropSide(e, target));
    });
    document.addEventListener('dragend', function () { dragPhase = null; clearDrop(); });
    // Phase viewer 2D | 3D switch: opening one 3D view closes the others.
    document.addEventListener('click', function (e) {
      if (!e.target.closest) return;
      var remove = e.target.closest('.vf-phase__remove');
      if (remove) { // the card's own RS remove button (hidden by CSS)
        var instance = remove.closest('.cardinality-support__group-instance');
        var rsRemove = instance && instance.querySelector(':scope > .cardinality-support__remove-value');
        if (rsRemove) rsRemove.click();
        return;
      }
      var yearButton = e.target.closest('.vf-pick3d-years [data-vf-year]');
      if (yearButton) { // move the hidden controls' timeline: it sends the year to the picker map
        var bar = yearButton.parentElement, slider = bar.parentElement.querySelector('.vf-phase-map--3d .SemanticMapControls--timelineSlider');
        if (slider) typeInto(slider, yearButton.getAttribute('data-vf-year'));
        bar.querySelectorAll('[data-vf-year]').forEach(function (b) { b.setAttribute('aria-pressed', String(b === yearButton)); });
        return;
      }
      var layerButton = e.target.closest('.vf-pick2d-layers [data-vf-layer], .vf-pick2d-layers [data-vf-layers]');
      if (layerButton) { // press the matching control of the hidden RS legend; the bar follows on the next pass
        var value = layerButton.getAttribute('data-vf-layer'), all = layerButton.getAttribute('data-vf-layers');
        var rows = legendRows(layerButton.closest('.vf-pick2d-layers').parentElement), target = null;
        if (value !== null) {
          rows.forEach(function (row) { if (row.id === 'color-' + value) target = row.querySelector('label'); });
        } else if (rows.length) {
          var eye = rows[0].parentElement.closest('[class*="colorsLegend"]').querySelector(all === 'all' ? '.fa-eye' : '.fa-eye-slash');
          target = eye && eye.closest('button');
        }
        if (target) target.click();
        schedule();
        return;
      }
      var use3d = e.target.closest('[data-vf-use3d]');
      if (use3d) {
        typeInto(use3d.closest('.vf-phase').querySelector('.vf-phase__3d input.form-control'), use3d.getAttribute('data-vf-use3d'));
        return;
      }
      var button = e.target.closest('.vf-phase__viz [data-vf-mode]');
      if (!button || button.disabled) return;
      var phase = button.closest('.vf-phase'), phases = document.querySelectorAll('.vf-preview .vf-phase');
      for (var i = 0; i < phases.length; i++) vizMode.delete(phases[i]);
      if (button.getAttribute('data-vf-mode') === '3d') vizMode.set(phase, '3d');
      schedule();
    }, true);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
})();

/* Form section index (.vf-index__link, href="#id"): with the page's <base>
   tag "#id" resolves to the homepage, and the form scrolls inside
   .form-scroll-area, not the window. Cancel the navigation and scroll the
   section into view in whatever container holds it. */
document.addEventListener('click', function (e) {
  var link = e.target.closest && e.target.closest('a.vf-index__link');
  if (!link) return;
  e.preventDefault();
  e.stopPropagation();
  var target = document.getElementById(link.getAttribute('href').slice(1));
  if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
}, true);
