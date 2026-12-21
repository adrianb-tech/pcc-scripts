// ==UserScript==
// @name         Every facility — Copy to note
// @version      1.29
// @updateURL    https://raw.githubusercontent.com/adrianb-tech/pcc-scripts/main/PCC-All-Copy-to-note.user.js
// @downloadURL  https://raw.githubusercontent.com/adrianb-tech/pcc-scripts/main/PCC-All-Copy-to-note.user.js
// @match        https://*.pointclickcare.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // Copy-to-note engine (built 2026-10-13 to Adrian's confirmed spec).
  // The six Copy buttons (Diagnoses, BIMS, Age/Sex, Allergies, Psych meds,
  // Relationships) queue values in localStorage. When a consult form with his
  // note is open, this engine lands the queued values in the note — NEW form
  // placeholders or FOLLOW UP updates — then consumes them (single use).
  //
  // Rules (all his): nothing applies if he has clicked/typed in the form;
  // a queued fill may land ONLY if it still matches the live chart
  // (tmTileChart, fresh <5 min) — the chart is the authority, so a value
  // the chart still shows is current at any age, and a value the chart
  // no longer
  // shows is stale and must never land (his law, 2026-11-09: the note
  // changed from "daughter-in-law" to "daughter" with nothing pressed).
  // Only when there is NO live chart value for a topic does the 30-second
  // window apply. Formatting of his note is preserved exactly (empty
  // lines, single spaces); diagnoses replace only between the Medical Hx
  // and Family/Social Hx lines; BIMS appends below the latest score line
  // (same score + same date is not duplicated); age updates the number
  // only; allergies compare first and change only if different; meds
  // reconcile (dose/frequency from the chart, his indication wording
  // stays, new meds bring the chart's indication, annotation lines
  // untouched); relationships apply only when queued.

  // APPLY RULE (2026-11-09, v1.22): the LIVE CHART is the authority, not
  // the clock. v1.21's flat 30-second window stopped the stale auto-write
  // but also killed his real flow — click tiles on the Dashboard, then
  // v1.24 (2026-11-11): the v1.22/v1.23 rule — queue matches the LIVE
  // chart (fresh <5 min) or the queue must be <30s old — broke the
  // delayed-open flow. His real flow is click tiles on the Dashboard,
  // THEN open the form; PCC is slow, so by the time the form loads the
  // chart record is >5 min old AND the queue is >30s old, and both gates
  // failed together: nothing transferred. The fix is a PATIENT check,
  // not a longer clock. Copy can ask Core, in THIS document, who the
  // form's patient is (window.__tmGather.key()) and compare it with the
  // resident stamp queueCopy wrote on the queue. Rules now:
  //   - wrong patient (both known, stamps differ) -> never lands, any age.
  //   - queue matches a LIVE chart value -> CURRENT, may land at any age.
  //   - queue matches a STALE chart value + same patient proven + queue
  //     <30 min -> lands (delayed-open flow; the Dashboard was idle).
  //   - no chart value to compare + same patient proven + queue <30 min
  //     -> lands. No patient proof -> the old 30-second window.
  //   - queue disagrees with any chart value -> STALE, never lands.
  // Residual risk, stated plainly: with no live chart, a same-patient
  // queue can land even if the chart moved on since the click (the
  // window is 30 min, not 15). The value comparison is the backstop
  // whenever a chart value exists at all.
  // v1.25 (2026-11-11, wrong-age case): "HPI 100M" landed in an 86M
  // patient's note. The queue (100M, previous patient) and the chart
  // record (still the previous patient's "100M") agreed with each other,
  // so the value comparison could not catch it — and here was null, so
  // the patient check was skipped. Fixes: hereKey() falls back to the
  // form URL's ESOLclientid; readQueue cross-checks tmTileChart.key
  // against here and against the queue's resident stamp; and with no
  // patient proof at all (here null) no queue lands — it only delays
  // the transfer until a later checkAndApply run resolves here.
  var FRESH_MS = 30 * 1000;
  var SAME_PATIENT_MS = 30 * 60 * 1000;

  // Queue key -> tmTileChart field (Core's buildCards writes both from the
  // same d.* fields, so a current queue and the live chart always agree).
  var CHART_FIELDS = {
    pccFillAgeSex: 'ageSex',
    pccFillAllergies: 'allergies',
    pccFillPsychMeds: 'meds',
    pccFillRelationships: 'rel',
    pccFillBims: 'bims',
    pccFillDiagnoses: 'dx'
  };
  function normVal(s) { return String(s).replace(/\s+/g, ' ').trim(); }
  // This document's patient, via Core's gatherer when available.
  // null when Core hasn't resolved one — callers must NOT treat null
  // as a patient. (residentKey() is memoized in Core, so this is cheap.)
  //
  // EID DEFERRAL (2026-11-16, second Ear FAIL on 1.28): a rotating
  // eid: result must NEVER shadow the stable cid:. Core runs on the
  // form page too, so the local key() is the form URL's EID token
  // ("eid:EID_..."), NOT null — verified against the real Core 2.11.19
  // dist eval'd in the real TREE-0616 follow-up form capture at its
  // real URL: residentKey() has no resident header on the form page
  // and falls through to location.href's ESOLclientid. Only a
  // chart:-prefixed key is accepted from the local gatherer or the
  // opener; an eid: result defers to the opener, then to
  // formClientId(). eid: survives only as the last-resort fallback
  // (the old H4 behavior) — the form URL's EID first, then a
  // remembered eid: (a link-derived local one, or the opener's).
  function hereKey() {
    var eidFallback = null;
    function chartKeyOnly(k) {
      if (!k) return null;
      if (String(k).indexOf('chart:') === 0) return k;
      if (String(k).indexOf('eid:') === 0 && !eidFallback) eidFallback = k;
      return null;
    }
    try {
      if (window.__tmGather && window.__tmGather.key) { var k = chartKeyOnly(window.__tmGather.key()); if (k) return k; }
    } catch (e) {}
    // Opener (2026-11-16, h271): a NEW consult opens as a popup from the
    // chart page (PCC's launchNewAssessment uses pccPopup). The popup has
    // no resident header, so the local key() cannot resolve — but the
    // opener (the chart page) can. Same-origin; guarded. Follow-up forms
    // open by same-tab navigation (window.location), so they have no
    // opener — the numeric ID below covers them. Same treatment as the
    // local key: only a chart: opener key is accepted here; an eid:
    // opener key defers to formClientId() (its token is the chart
    // page's URL EID, a different page's token).
    try {
      var op = window.opener;
      if (op && op.__tmGather && op.__tmGather.key) { var ok = chartKeyOnly(op.__tmGather.key()); if (ok) return ok; }
    } catch (e1) {}
    // Numeric client ID (2026-11-16, h271): the form page carries PCC's
    // stable client PK — hidden #assessClientId / ESOLclientid inputs and
    // the GLOBAL_CLIENT_ID global (TREE-0616). Unlike the rotating EID
    // tokens, the number is stable per patient, so it identifies the
    // form's patient. Returned as 'cid:<digits>'; readQueue proves
    // same-patient against the chart record's clientId (Core 2.11.19).
    try {
      var cid = formClientId();
      if (cid) return 'cid:' + cid;
    } catch (e2) {}
    // Fallback (2026-11-11, wrong-age case): the form/chart URL carries
    // the patient EID (ESOLclientid). An EID token rotates per page/link
    // and identifies nothing stable — it only keeps here non-null so the
    // patient gates run; a queue whose stamp is a chart number can never
    // match it (readQueue refuses cross-format without cid proof).
    try {
      var m = location.href.match(/ESOLclientid=(EID_[A-Za-z0-9]+)/);
      if (m) return 'eid:' + m[1];
    } catch (e3) {}
    if (eidFallback) return eidFallback;
    return null;
  }
  // The form's own numeric client ID (PCC's ESOLclientid PK): hidden
  // #assessClientId first, then any numeric ESOLclientid input, then the
  // GLOBAL_CLIENT_ID page global. Digits only; anything else is not a
  // client ID. null when the page carries none.
  function formClientId() {
    try {
      var el = document.querySelector('#assessClientId');
      if (el && /^\d+$/.test(String(el.value || ''))) return String(el.value);
    } catch (e0) {}
    try {
      var els = document.querySelectorAll('input[name="ESOLclientid"]');
      for (var i = 0; i < els.length; i++) { var v = els[i] && els[i].value; if (v && /^\d+$/.test(String(v))) return String(v); }
    } catch (e1) {}
    try { var g = window.GLOBAL_CLIENT_ID; if (g && /^\d+$/.test(String(g))) return String(g); } catch (e2) {}
    return null;
  }
  // "chart:BC123456" -> "bc123456"; "eid:EID_ABC123" -> "eid_abc123".
  // Chart stamps and EID stamps never equal each other — a format
  // mismatch falls back to the clock rules, never to a false match.
  function normKey(k) { return String(k || '').toLowerCase().replace(/^(chart|eid):/, ''); }
  // The chart record even when stale (freshness is a separate question).
  function chartRecord() {
    try {
      var chart = JSON.parse(localStorage.getItem('tmTileChart') || 'null');
      if (!chart || !chart.ts) return null;
      return chart;
    } catch (e) { return null; }
  }
  function chartField(chart, topic) {
    var f = CHART_FIELDS[topic.key];
    if (!f) return null;
    var v = chart[f];
    if (v === null || v === undefined || String(v).trim() === '') return null;
    return v;
  }

  // ==PURE-BEGIN== (text transforms — no DOM in this section)

  function applyDiagnoses(txt, dx) {
    var lines = txt.split('\n');
    var mi = -1, fi = -1, i;
    for (i = 0; i < lines.length; i++) {
      if (mi === -1 && /^\s*Medical Hx\b/.test(lines[i])) mi = i;
      else if (mi !== -1 && /^\s*Family\/Social Hx\b/.test(lines[i])) { fi = i; break; }
    }
    if (mi === -1 || fi === -1) return txt;   // hard edges: both lines must exist
    var hm = lines[mi].match(/^\s*Medical Hx\b/);
    var header = hm ? hm[0] : 'Medical Hx';   // keep only the header words — the rest of
                                              // the line is old diagnoses, which are replaced
    var headerAlone = lines[mi].slice(header.length).trim() === '';
    var out = lines.slice(0, mi);
    if (headerAlone) {
      // His templates put "Medical Hx" alone on its line with the
      // diagnoses on the line UNDER it (his fill map, 2026-10-13) — keep
      // that shape. The old code merged the list onto the header line and
      // ate the line beneath it (his Saints report, 2026-10-14).
      out.push(lines[mi]);
      out.push(dx);
      out.push('');   // his ask (2026-10-14, Saints form): an Enter at the
                      // end of the diagnoses — a blank line before
                      // Family/Social Hx. (Follow-up format has none.)
    } else {
      // Follow-up notes carry the diagnoses on the header line itself —
      // replace them there, same shape as before.
      out.push(header + ' ' + dx);
    }
    out = out.concat(lines.slice(fi));
    return out.join('\n');
  }

  function applyBims(txt, val) {
    if (!/^\d{1,2} on \d{1,2}\/\d{1,2}\/\d{2,4}$/.test(val)) return txt;
    var lines = txt.split('\n');
    var bi = -1, i;
    for (i = 0; i < lines.length; i++) { if (/\bBIMS\b/.test(lines[i])) { bi = i; break; } }
    if (bi === -1) return txt;
    var scoreRe = /^\s*\d{1,2}\s+on\s+\d{1,2}\/\d{1,2}\/\d{2,4}\s*$/;
    var xxRe = /^\s*(?:\d{1,2}|xx)\s+on\s+xx\s*$/i;   // "15 on xx" or "xx on xx"
    var lastScore = -1, xxLine = -1;
    for (i = bi + 1; i < lines.length; i++) {
      if (xxRe.test(lines[i])) { xxLine = i; continue; }
      if (scoreRe.test(lines[i])) {
        if (lines[i].trim() === val) return txt;   // same score + date already listed
        lastScore = i;
        continue;
      }
      break;
    }
    if (xxLine !== -1) { lines[xxLine] = val; return lines.join('\n'); }   // NEW form: fill the placeholder line
    if (lastScore !== -1) { lines.splice(lastScore + 1, 0, val); return lines.join('\n'); }  // FOLLOW UP: newest below latest
    lines.splice(bi + 1, 0, val);
    return lines.join('\n');
  }

  function applyAgeSex(txt, val) {
    // Whole-word rule (his, 2026-11-16): replace the word after HPI
    // with the tile value — whatever word is there (wrong age, wrong
    // letter, "xx", anything). The old code replaced the digits only
    // and kept the note's sex letter, so "HPI 86F" stayed "86F"
    // against tile "86M"; a non-number word replaced nothing at all.
    if (!val) return txt;
    if (/^([ \t]*HPI[ \t]+)\S+/m.test(txt)) {
      return txt.replace(/^([ \t]*HPI[ \t]+)\S+/m, '$1' + val);
    }
    // No word after HPI yet ("HPI" alone on its line): put the value in.
    if (/^([ \t]*HPI)[ \t]*$/m.test(txt)) {
      return txt.replace(/^([ \t]*HPI)[ \t]*$/m, function (m, p1) { return p1 + ' ' + val; });
    }
    return txt;
  }

  function allergySet(s) {
    return s.split(',').map(function (x) {
      var t = x.trim().toLowerCase();
      // PCN is penicillin (his correction, 2026-10-22):
      // his note writes 'PCN', the chart writes
      // 'Penicillins' - the same allergy. Canonicalize
      // both spellings to one token so the fill leaves
      // his line alone and the tile stays clear (the
      // Core verdicts module carries the same rule).
      if (/penicillin/.test(t) || /\bpcn\b/.test(t)) return 'pcn';
      return t;
    }).filter(Boolean).sort().join('|');
  }

  function applyAllergies(txt, val) {
    var m = txt.match(/^([ \t]*Allergies[ \t]*:?[ \t]*)(.+)$/m);
    if (!m) return txt;
    var cur = m[2].trim();
    var placeholder = /^(NKA|NKDA|No[ \t]+known)/i.test(cur);
    if (!placeholder && allergySet(cur) === allergySet(val)) return txt;  // same -> do nothing
    return txt.replace(/^([ \t]*Allergies[ \t]*:?[ \t]*).+$/m, '$1' + val);
  }

  function applyRelationships(txt, val) {
    return txt.replace(/^([ \t]*Primary contact[ \t]+).+$/m, '$1' + val);
  }

  // Brand/generic pairs -> canonical key (the generic). Rivastigmine is the
  // mandated display name for its pair (his rule: never "Exelon").
  var MED_PAIRS = [
    ['Risperdal', 'risperidone'], ['Seroquel', 'quetiapine'], ['Zyprexa', 'olanzapine'],
    ['Abilify', 'aripiprazole'], ['Invega', 'paliperidone'], ['Latuda', 'lurasidone'],
    ['Geodon', 'ziprasidone'], ['Haldol', 'haloperidol'], ['Prolixin', 'fluphenazine'],
    ['Thorazine', 'chlorpromazine'], ['Clozaril', 'clozapine'], ['Zoloft', 'sertraline'],
    ['Prozac', 'fluoxetine'], ['Paxil', 'paroxetine'], ['Celexa', 'citalopram'],
    ['Lexapro', 'escitalopram'], ['Effexor', 'venlafaxine'], ['Cymbalta', 'duloxetine'],
    ['Wellbutrin', 'bupropion'], ['Remeron', 'mirtazapine'], ['Trintellix', 'vortioxetine'],
    ['Viibryd', 'vilazodone'], ['Lamictal', 'lamotrigine'], ['Depakote', 'divalproex'],
    ['Depakote', 'valproic acid'], ['Depakote', 'valproate'], ['Tegretol', 'carbamazepine'],
    ['Trileptal', 'oxcarbazepine'], ['Topamax', 'topiramate'], ['Neurontin', 'gabapentin'],
    ['Lyrica', 'pregabalin'], ['Ativan', 'lorazepam'], ['Klonopin', 'clonazepam'],
    ['Xanax', 'alprazolam'], ['Valium', 'diazepam'], ['Restoril', 'temazepam'],
    ['Ambien', 'zolpidem'], ['Lunesta', 'eszopiclone'], ['Buspar', 'buspirone'],
    ['Vistaril', 'hydroxyzine'], ['Intuniv', 'guanfacine'], ['Strattera', 'atomoxetine'],
    ['Concerta', 'methylphenidate'], ['Vyvanse', 'lisdexamfetamine'], ['Adderall', 'amphetamine'],
    ['Cogentin', 'benztropine'], ['Aricept', 'donepezil'], ['Namenda', 'memantine'],
    ['Exelon', 'rivastigmine'], ['Razadyne', 'galantamine']
  ];
  var MED_CANON = {};
  MED_PAIRS.forEach(function (p) {
    MED_CANON[p[0].toLowerCase()] = p[1];
    MED_CANON[p[1]] = p[1];
  });
  var NAME_DISPLAY = { 'rivastigmine': 'Rivastigmine' };   // mandated display names

  function canonMed(name) {
    var n = (name || '').toLowerCase()
      .replace(/\b(hcl|hydrochloride|sodium|sulfate|fumarate|mesylate|succinate|phosphate)\b/g, '')
      .replace(/\b(er|xr|sr|cr|odt|ir|la)\b/g, '')
      .replace(/\s+/g, ' ').trim();
    return MED_CANON[n] || n;
  }

  // "- Risperdal 0.5mg BID for SAD" -> {name, spec, ind} | null (not a med line)
  function parseMedLine(line) {
    var m = line.match(/^-\s+(.+?)\s+(\d[\s\S]*)$/);
    if (!m) return null;
    var name = m[1].trim(), rest = m[2].trim();
    if (name.indexOf(',') !== -1) return null;                    // "GDR failed, 2026" is not a med
    var spec = rest, ind = '';
    var fi = rest.lastIndexOf(' for ');
    if (fi !== -1) { spec = rest.slice(0, fi).trim(); ind = rest.slice(fi + 5).trim(); }
    if (!/\d\s*(mg|mcg|g|ml)\b/i.test(spec) &&
        !/\b(QD|BID|TID|QID|QHS|QAM|QPM|PRN|daily|nightly|every)\b/i.test(spec)) return null;
    return { name: name, spec: spec, ind: ind, canon: canonMed(name) };
  }

  function applyMeds(txt, medsValue) {
    var chartLines = medsValue.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
    var chartMeds = [];
    chartLines.forEach(function (l) { var p = parseMedLine(l); if (p) { p.line = l; chartMeds.push(p); } });
    // Specless chart-owned lines (his rule, 2026-10-14): the methadone
    // line carries no dose/frequency, so it never parses as a med —
    // but it is a real payload line and must land (at the end of the
    // list), not disqualify the whole fill.
    var chartExtras = chartLines.filter(function (l) {
      return !parseMedLine(l) && /^-\s*Methadone managed by medical\s*$/i.test(l);
    });

    var lines = txt.split('\n');
    var hi = -1, ei = -1, i;
    for (i = 0; i < lines.length; i++) { if (/^\s*Psych meds\s*$/.test(lines[i])) { hi = i; break; } }
    if (hi === -1) return txt;
    for (i = hi + 1; i < lines.length; i++) { if (/^\s*PLAN\b/.test(lines[i])) { ei = i; break; } }
    if (ei === -1) ei = lines.length;

    var block = lines.slice(hi + 1, ei);
    var trailingBlanks = [];
    while (block.length && block[block.length - 1].trim() === '') trailingBlanks.unshift(block.pop());

    var isNone = block.length === 1 && /^-\s*none\s*$/i.test(block[0].trim());
    var newBlock;
    if (isNone || block.length === 0) {
      if (!chartLines.length) newBlock = ['- none'];
      else if (chartMeds.length) newBlock = chartLines.slice();
      else newBlock = ['- none'].concat(chartLines.filter(function (l) { return !/^-\s*none\s*$/i.test(l); }));
    } else if (!chartMeds.length && !chartExtras.length) {
      return txt;   // queued value didn't parse as meds — don't touch his list
    } else {
      var chartByCanon = {};
      chartMeds.forEach(function (c) { if (!chartByCanon[c.canon]) chartByCanon[c.canon] = c; });
      var used = {};
      var rebuilt = [], lastMedPos = -1;
      block.forEach(function (line) {
        if (/^-\s*none\s*$/i.test(line.trim())) return;              // placeholder — re-derived below
        if (chartExtras.indexOf(line.trim()) !== -1) return;         // chart-owned — re-appended in place
        var p = parseMedLine(line);
        if (!p) { rebuilt.push(line); return; }                    // annotation — untouched
        var c = chartByCanon[p.canon];
        if (!c || used[p.canon]) return;                            // gone (or duplicate) — drop
        used[p.canon] = 1;
        var disp = NAME_DISPLAY[p.canon] || p.name;
        var ind = p.ind || c.ind;
        rebuilt.push('- ' + disp + ' ' + c.spec + (ind ? ' for ' + ind : ''));
        lastMedPos = rebuilt.length - 1;
      });
      var fresh = chartMeds.filter(function (c) { return !used[c.canon]; })
        .map(function (c) { return c.line; });
      if (fresh.length) {
        if (lastMedPos === -1) rebuilt = fresh.concat(rebuilt);
        else rebuilt = rebuilt.slice(0, lastMedPos + 1).concat(fresh, rebuilt.slice(lastMedPos + 1));
      }
      var anyMed = rebuilt.some(function (l) { return !!parseMedLine(l); });
      if (!anyMed) rebuilt.unshift('- none');
      newBlock = rebuilt.concat(chartExtras);
    }

    var out = lines.slice(0, hi + 1).concat(newBlock, trailingBlanks, lines.slice(ei));
    return out.join('\n');
  }

  // ---- Mismatch check (his request, 2026-10-13) ----
  // Compares the note AS OPENED against the grabbed chart values and returns
  // the topics that differ, for the "note vs chart" panel ("age - update",
  // "allergies - update", ...). Placeholder values in a NEW form are not
  // mismatches and are skipped; a topic with no grabbed value is not checked.

  function normSpec(s) { return (s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

  function medSectionLines(txt) {
    var lines = txt.split('\n'), hi = -1, ei = -1, i;
    for (i = 0; i < lines.length; i++) { if (/^\s*Psych meds\s*$/.test(lines[i])) { hi = i; break; } }
    if (hi === -1) return null;
    for (i = hi + 1; i < lines.length; i++) { if (/^\s*PLAN\b/.test(lines[i])) { ei = i; break; } }
    if (ei === -1) ei = lines.length;
    return lines.slice(hi + 1, ei);
  }

  function diffLabels(txt, q) {
    var out = [];
    if (q.ageSex) {
      var hm = txt.match(/^[ \t]*HPI[ \t]+(\d{1,3})[MF]\b/m);
      var qa = String(q.ageSex).match(/\d{1,3}/);
      if (hm && qa && hm[1] !== qa[0]) out.push('age');
    }
    if (q.allergies) {
      var am = txt.match(/^[ \t]*Allergies[ \t]*:?[ \t]*(.+)$/m);
      if (am) {
        var cur = am[1].trim();
        if (!/^(NKA|NKDA|No[ \t]+known)/i.test(cur) && allergySet(cur) !== allergySet(String(q.allergies))) out.push('allergies');
      }
    }
    if (q.meds) {
      var sec = medSectionLines(txt);
      if (sec) {
        var content = sec.filter(function (l) { return l.trim() !== ''; });
        var isNone = content.length === 1 && /^-\s*none\s*$/i.test(content[0].trim());
        if (!isNone && content.length) {
          var noteMap = {}, chartMap = {}, diff = false, k;
          content.forEach(function (l) { var p = parseMedLine(l); if (p) noteMap[p.canon] = normSpec(p.spec); });
          String(q.meds).split('\n').forEach(function (l) { var p = parseMedLine(l); if (p) chartMap[p.canon] = normSpec(p.spec); });
          for (k in chartMap) { if (noteMap[k] !== chartMap[k]) { diff = true; break; } }
          if (!diff) { for (k in noteMap) { if (!(k in chartMap)) { diff = true; break; } } }
          if (diff) out.push('medications');
        }
      }
    }
    if (q.diagnoses) {
      var lines = txt.split('\n'), mi = -1, fi = -1, i2;
      for (i2 = 0; i2 < lines.length; i2++) {
        if (mi === -1 && /^\s*Medical Hx\b/.test(lines[i2])) mi = i2;
        else if (mi !== -1 && /^\s*Family\/Social Hx\b/.test(lines[i2])) { fi = i2; break; }
      }
      if (mi !== -1 && fi !== -1) {
        var block = lines.slice(mi, fi).join('\n').replace(/^\s*Medical Hx\b/, '').trim();
        if (block) {
          var setOf = function (s) {
            return s.split(',').map(function (x) { return x.toLowerCase().replace(/\s+/g, ' ').replace(/\.+$/, '').trim(); })
              .filter(Boolean).sort().join('|');
          };
          if (setOf(block) !== setOf(String(q.diagnoses))) out.push('diagnoses');
        }
      }
    }
    if (q.bims) {
      var bv = String(q.bims).replace(/^BIMS\s+/i, '');
      if (/^\d{1,2} on \d/.test(bv) && !/^\s*(?:\d{1,2}|xx)\s+on\s+xx\s*$/im.test(txt)) {
        var scoreLines = txt.match(/^\s*\d{1,2}\s+on\s+\d{1,2}\/\d{1,2}\/\d{2,4}\s*$/gm) || [];
        var has = scoreLines.some(function (l) { return l.trim() === bv; });
        if (!has && scoreLines.length) out.push('bims');
      }
    }
    if (q.relationships) {
      var cm = txt.match(/^[ \t]*Primary contact[ \t]+(.+)$/mi);
      if (cm && !/^xx\b/i.test(cm[1].trim()) &&
          cm[1].trim().toLowerCase() !== String(q.relationships).trim().toLowerCase()) out.push('contact');
    }
    return out;
  }

  // ==PURE-END==

  var TOPICS = [
    { key: 'pccFillDiagnoses',     seen: 'pccFillDiagnosesSeen',     apply: applyDiagnoses },
    { key: 'pccFillBims',          seen: 'pccFillBimsSeen',          apply: function (t, v) { return applyBims(t, v.replace(/^BIMS\s+/i, '')); } },
    { key: 'pccFillAgeSex',        seen: 'pccFillAgeSexSeen',        apply: applyAgeSex },
    { key: 'pccFillAllergies',     seen: 'pccFillAllergiesSeen',     apply: applyAllergies },
    { key: 'pccFillPsychMeds',     seen: 'pccFillPsychMedsSeen',     apply: applyMeds },
    { key: 'pccFillRelationships', seen: 'pccFillRelationshipsSeen', apply: applyRelationships }
  ];

  // Takeover tracking (v1.4): a timestamp, not a lifetime ban. The old
  // boolean meant ANY earlier click/keypress on a form control — e.g.
  // clicking into the note to read it — silently blocked every later fill
  // for that page load (his Saints report 2026-10-14: age never updated,
  // while the regex and queue were both fine). Now: a grab queued BEFORE
  // his last touch stays blocked (stale grabs can't land in a form he has
  // taken over), but a grab he makes AFTER touching applies — pressing G
  // is the explicit instruction.
  var touchedAt = 0;
  // Track TYPING only, not focusing. Clicking into the note field after
  // clicking a tile was updating touchedAt and blocking the transfer.
  // (Fix 2026-11-04: was ['mousedown', 'keydown'])
  ['keydown'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      if (!e.isTrusted) return;
      var tg = e.target;
      if (tg && tg.closest && tg.closest('textarea, input, select, [contenteditable]')) {
        touchedAt = Date.now();
      }
    }, true);
  });


  // ---- Tile warnings (his request, 2026-10-15) ----
  // While a consult form is open, compare the note against the
  // tile row's chart values (published by More/Less as
  // tmTileChart) and publish verdicts as tmTileWarn; the tiles
  // paint warning-red for any topic blank in the note or
  // different from the chart, white when it matches. Tile
  // rules differ from the mismatch panel on purpose: blank /
  // placeholder counts as a warning here - that is the point
  // ('so I remember to fill in the correct information').
  // Weight is NOT a topic: he never writes it into the note.
  function tileVerdicts(txt, medsTxt, chart) {
    var v = { age: false, allergies: false, meds: false, rel: false };
    if (chart.ageSex) {
      var hm = txt.match(/^[ \t]*HPI[ \t]+(\d{1,3})[MF]\b/m);
      var qa = String(chart.ageSex).match(/\d{1,3}/);
      v.age = !hm || !qa || hm[1] !== qa[0];
    }
    if (chart.allergies) {
      var am = txt.match(/^[ \t]*Allergies[ \t]*:?[ \t]*(.*)$/m);
      if (!am || !am[1].trim()) v.allergies = true;
      else {
        var nka = /^(NKA|NKDA|No[ \t]+known)/i;
        var noteSet = nka.test(am[1].trim()) ? '' : allergySet(am[1].trim());
        var chartSet = nka.test(String(chart.allergies).trim()) ? '' : allergySet(String(chart.allergies));
        v.allergies = noteSet !== chartSet;
      }
    }
    if (chart.meds) {
      var secLines = null;
      // Split-field meds text is sliced through the
      // SAME section discipline as a single field:
      // whole-field text admits the PLAN line as a
      // phantom medication no fill can clear (2026-10-21; h168).
      if (medsTxt !== null && medsTxt !== undefined) secLines = medSectionLines(String(medsTxt));
      else secLines = medSectionLines(txt);
      var chartNone = /^\s*-\s*none\s*$/i.test(String(chart.meds).trim());
      if (!secLines) v.meds = true;
      else {
        var content = secLines.filter(function (l) { return l.trim() !== ''; });
        var noteNone = content.length === 1 && /^\s*-\s*none\s*$/i.test(content[0].trim());
        if (!content.length) v.meds = true;
        else if (noteNone || chartNone) v.meds = noteNone !== chartNone;
        else {
          var noteMap = {}, chartMap = {}, diff = false, k;
          var noteSeq = [], chartSeq = [];
          content.forEach(function (l) { var p = parseMedLine(l); if (p) { noteMap[p.canon] = normSpec(p.spec); noteSeq.push(p.canon); } });
          String(chart.meds).split('\n').forEach(function (l) { var p = parseMedLine(l); if (p) { chartMap[p.canon] = normSpec(p.spec); chartSeq.push(p.canon); } });
          for (k in chartMap) { if (noteMap[k] !== chartMap[k]) { diff = true; break; } }
          if (!diff) { for (k in noteMap) { if (!(k in chartMap)) { diff = true; break; } } }
          // ORDER COUNTS (his rule, 2026-10-19): the same
          // meds in a different order than the chart list
          // still shine red - his note's list must follow
          // the tile's order (grouped by indication,
          // seizure/Parkinson's last), not just contain it.
          if (!diff && noteSeq.join('|') !== chartSeq.join('|')) diff = true;
          v.meds = diff;
        }
      }
    }
    if (chart.rel) {
      var cm = txt.match(/^[ \t]*Primary contact[ \t]+(.+)$/mi);
      if (!cm || !cm[1].trim() || /^xx\b/i.test(cm[1].trim())) v.rel = true;
      else {
        // ORDER DOES NOT COUNT here (his rule, 2026-10-19 -
        // the opposite of meds): the right relationships in
        // a different order must NOT shine red. Compare the
        // two sides as sets of names/relations.
        var relSet = function (s) {
          var out = {};
          String(s).split(/[,;]|\s+and\s+/i).forEach(function (p) {
            var q = p.replace(/^[\s\-]+|[\s\-]+$/g, '').toLowerCase().replace(/\s+/g, ' ');
            if (q) out[q] = 1;
          });
          return out;
        };
        var nSet = relSet(cm[1]), cSet = relSet(chart.rel), rDiff = false, rk;
        for (rk in cSet) { if (!nSet[rk]) { rDiff = true; break; } }
        if (!rDiff) { for (rk in nSet) { if (!cSet[rk]) { rDiff = true; break; } } }
        v.rel = rDiff;
      }
    }
    return v;
  }

  var tileWarnPublished = false, tileWarnLast = '', tileWarnTs = 0, weHoldOpen = false, openChain = false, noteOpenStampAt = 0;
  function clearTileWarn() {
    // Only the document that proved the note open may
    // un-prove it (his rule, 2026-10-19): instances in
    // other windows never erase the form window's proof.
    if (weHoldOpen) { try { localStorage.removeItem('tmNoteOpen'); } catch (e) {} weHoldOpen = false; noteOpenStampAt = 0; }
    // tmTileWarn is CORE's record now (v1.17, 2026-10-23):
    // this script no longer writes or clears it - see
    // publishTileWarn below for why.
  }
  function publishTileWarn() {
    var chart = null;
    try { chart = JSON.parse(localStorage.getItem('tmTileChart') || 'null'); } catch (e) {}
    // Basis rule (v1.12, his words): a tile may only go
    // red when there is information present to contradict
    // it - this resident's chart values, published by a
    // living tile row (it heartbeats every ~20s). A stale
    // record - a previous resident's leftovers, or a
    // chart long closed - is no basis at all: no verdicts.
    if (chart && chart.ts && Date.now() - chart.ts > 45000) chart = null;
    var field = findNoteField();
    if (!chart || !field) { clearTileWarn(); return; }
    var txt = field.value || '';
    if (!looksLikeHisNote(txt)) { clearTileWarn(); return; }
    // ONE VERDICT PUBLISHER (v1.17, 2026-10-23): this
    // script used to write tmTileWarn with its own verdict
    // copy - an older engine that knows nothing of the
    // facility allergies rules (Crown Heights / Bedford),
    // the self rule, the BIMS stop rules, or the bims/dx
    // flags at all. Core's engine writes the same record
    // from the same form. The two overwrote each other on
    // their own cadences, so tiles flickered red-off-red
    // (his live Bedford report: allergies red, then off,
    // then red). Core is the single publisher now; this
    // function keeps only its other job - the tmNoteOpen
    // open-proof heartbeat below.
    tileWarnPublished = true;
    // Open-proof (v1.11): while his note is provably open
    // in THIS document, stamp tmNoteOpen and keep a
    // bounded 15s heartbeat chain alive. The chain lives
    // only while the note field exists - when the form
    // closes, the next pass fails the field check, clears
    // the open-proof, and the chain stops. The dashboard
    // row paints red only while a fresh open-proof
    // exists: no open note, no red tiles - ever.
    // Perf 2026-12-21: stamp at most every 5s. Core accepts
    // the proof for 75s and the heartbeat chain below re-runs
    // every 15s, so typing/click checks no longer write (and
    // fan a storage event out to every frame) on every pass.
    if (Date.now() - noteOpenStampAt > 5000) {
      noteOpenStampAt = Date.now();
      try { localStorage.setItem('tmNoteOpen', JSON.stringify({ ts: noteOpenStampAt })); } catch (e) {}
    }
    weHoldOpen = true;
    if (!openChain) {
      openChain = true;
      setTimeout(function () { openChain = false; try { checkAndApply(); } catch (e) {} }, 15000);
    }
  }
  var tileInputLast = 0;
  document.addEventListener('input', function (e) {
    if (!e.isTrusted) return;
    var now = Date.now();
    if (now - tileInputLast < 700) return;
    tileInputLast = now;
    setTimeout(publishTileWarn, 50);
  }, true);

  var noteFieldCache = null, noteFieldUrl = '', noteFieldMissAt = 0, noteFieldMissUrl = '';
  function findNoteField() {
    try {
      if (noteFieldCache && noteFieldUrl === location.href && document.contains(noteFieldCache)) return noteFieldCache;
      if (noteFieldCache && !document.contains(noteFieldCache)) noteFieldCache = null;
      // Miss cache (1.26, mirrors Core 2.11.17 C5): on pages with no note
      // field — e.g. the resident search results list — every input/click/
      // storage event re-ran the full label scan. Cache the miss for 2s,
      // per URL, so a miss on one page never blocks a find on another.
      if (!noteFieldCache && noteFieldMissAt && noteFieldMissUrl === location.href && Date.now() - noteFieldMissAt < 2000) return null;
    } catch (e0) {}
    var labels = document.querySelectorAll('td, th, div, span, label, b');
    for (var i = 0; i < labels.length; i++) {
      var t = (labels[i].textContent || '').replace(/\s+/g, ' ').trim();
      if (/^1\.\s*Psychiatry\s+Consult:?$/i.test(t) || /^Psychiatry\s+Consult:?$/i.test(t) || /^\d\.\s*HPI\s*\//i.test(t) || /^HPI\s*\//i.test(t)) {
        var all = document.querySelectorAll('textarea');
        for (var j = 0; j < all.length; j++) {
          if (labels[i].compareDocumentPosition(all[j]) & Node.DOCUMENT_POSITION_FOLLOWING) { noteFieldCache = all[j]; try { noteFieldUrl = location.href; } catch (e0b) {} return all[j]; }
        }
      }
    }
    var tas = document.querySelectorAll('textarea'), best = null, bestArea = 0;
    for (var k = 0; k < tas.length; k++) {
      var r = tas[k].getBoundingClientRect();
      var area = r.width * r.height;
      if (area > bestArea && r.width > 100 && r.height > 50) { bestArea = area; best = tas[k]; }
    }
    if (best) { noteFieldCache = best; try { noteFieldUrl = location.href; } catch (e0c) {} }
    else { try { noteFieldMissAt = Date.now(); noteFieldMissUrl = location.href; } catch (e0d) {} }
    return best;
  }

  function looksLikeHisNote(txt) {
    var anchors = 0;
    if (/\bHPI\b/.test(txt)) anchors++;
    if (/Medical Hx/.test(txt)) anchors++;
    if (/Psych meds/.test(txt)) anchors++;
    if (/Allergies/.test(txt)) anchors++;
    if (/Primary contact/.test(txt)) anchors++;
    if (/\bBIMS\b/.test(txt)) anchors++;
    return anchors >= 2;
  }

  function readQueue(topic, here) {
    try {
      var raw = localStorage.getItem(topic.key);
      if (!raw) return null;
      var req = JSON.parse(raw);
      if (!req || !req.value || !req.ts) return null;
      var seen = parseInt(localStorage.getItem(topic.seen) || '0', 10);
      if (req.ts <= seen) return null;                    // already used
      // Wrong patient: the queue's resident stamp must match this
      // document's patient when both are known AND in the same format.
      // A chart: stamp and an eid: stamp never equal each other — they
      // are two IDs for the same patient (a Dashboard click stamps
      // chart:, the form resolves eid: from its URL), so a format
      // mismatch is NOT proof of a different patient. Only a same-format
      // mismatch refuses here; the cross-format case is settled by the
      // corroboration gate below (1.28). This is the same rule Core's
      // clearStaleFillKeys got in 2.11.15, and what the normKey comment
      // always promised ("a format mismatch falls back to the clock
      // rules, never to a false match").
      var reqFmt = req.resident ? String(req.resident).split(':')[0] : null;
      var hereFmt = here ? String(here).split(':')[0] : null;
      if (here && req.resident && reqFmt === hereFmt && normKey(req.resident) !== normKey(here)) return null;
      var samePatient = !!(here && req.resident && reqFmt === hereFmt && normKey(req.resident) === normKey(here));
      var age = Date.now() - req.ts;
      var chart = chartRecord();
      // Chart-record patient check (2026-11-11, wrong-age case):
      // tmTileChart carries key (chart number), but the value comparison
      // below never looked at it. A stale chart record (previous patient)
      // agrees with a stale queue from the same previous patient, so the
      // value check cannot catch it — both say "100M". If the chart's key
      // and this document's patient are both known chart numbers and
      // differ, the chart is stale: ignore it. If the chart's key and the
      // queue's resident are both known chart numbers and differ, the
      // queue is stale: refuse it.
      // Digit-tail identity (2026-11-16, Ear FAIL on 1.28): Core writes
      // tmTileChart.key as DIGITS ONLY — chartNumMatch() returns
      // __tmCore.chartDigits() or a (\d{3,}) capture ("1802714" for
      // chart BC1802714) — while queues stamp "chart:BC1802714" and
      // here resolves "chart:BC1802714". The letters are a facility
      // prefix, not identity, so chartKey comparisons use the trailing
      // digits on both sides. Empty tails never match: an identifier
      // with no trailing digits (an EID token, a placeholder key) must
      // never equal another by empty string. The helpers live inside
      // readQueue so the function stays self-contained for the
      // harnesses, which extract readQueue alone (h263/h271).
      function digitsOf(k) { var m = String(k || '').match(/(\d+)\s*$/); return m ? m[1] : ''; }
      function sameChartKey(a, b) { var da = digitsOf(a), db = digitsOf(b); return !!(da && db && da === db); }
      var chartKey = chart && chart.key ? normKey(chart.key) : null;
      var hereIsChart = !!(here && here.indexOf('chart:') === 0);
      var reqIsChart = !!(req.resident && req.resident.indexOf('chart:') === 0);
      if (chartKey && hereIsChart && !sameChartKey(chartKey, here)) chart = null;
      if (chart && chartKey && reqIsChart && !sameChartKey(chartKey, req.resident)) return null;
      // Numeric-ID proof (2026-11-16, h271): here is 'cid:<digits>' — the
      // form's own assessClientId / GLOBAL_CLIENT_ID, PCC's stable client
      // PK — and the chart record carries the same digits (Core 2.11.19
      // records it on the chart page). That proves the chart record's
      // patient IS the form's patient. Combined with the queue matching
      // the chart record (check 2 above refuses a chart:-stamped queue
      // that differs from the record — digit tails, since the record's
      // key is digits-only and the stamp carries the facility prefix),
      // the queue is this form's patient's. Only a chart:-stamped queue
      // gets this proof; an EID-stamped or unstamped queue's patient is
      // unknowable and keeps the clock rules.
      var cidProof = !!(here && here.indexOf('cid:') === 0 && chart && chart.clientId && String(chart.clientId) === here.slice(4) && reqIsChart && chartKey && sameChartKey(chartKey, req.resident));
      if (cidProof) samePatient = true;
      // Same-document proof (2026-11-16, third Ear FAIL on 1.28): G (or a
      // tile click) pressed inside a form doc stamps the queue with the
      // form doc's own __tmGather.key() — the URL's EID token. After the
      // eid deferral, hereKey() resolves cid: (follow-up, from
      // #assessClientId) or the opener's chart: (NEW-form popup), so the
      // queue is cross-format with no cidProof and readQueue refuses it
      // — G-in-form is dead (Ear G1/G3). But an eid:-stamped queue whose
      // token equals THIS form's own URL EID, read by a document whose
      // own key() is itself eid: (a headerless form doc), could only
      // have been written by a headerless document carrying this URL
      // token — this form doc itself, or another headerless doc opened
      // from the same link. EID tokens rotate per page/link and are
      // never reused across patients, so that writer is this form's
      // patient. The local-key check matters: a document WITH a resident
      // header (local key chart:) stamps chart:, never eid: — an eid:
      // queue read there is a genuine reverse mismatch (h271 M6) and
      // still refuses. The proof only sets samePatient; the value checks
      // below still apply (h262 G11: a matching-token queue whose value
      // disagrees with the live chart refuses).
      var sameDocProof = false;
      try {
        var lk = (window.__tmGather && window.__tmGather.key) ? window.__tmGather.key() : null;
        if (lk && String(lk).indexOf('eid:') === 0 && req.resident && String(req.resident).indexOf('eid:') === 0) {
          var mu = location.href.match(/ESOLclientid=(EID_[A-Za-z0-9]+)/);
          if (mu && ('eid:' + mu[1]) === String(req.resident)) sameDocProof = true;
        }
      } catch (e4) {}
      if (sameDocProof) samePatient = true;
      // Cross-format default (2026-11-16, h271): a chart: stamp and a
      // cid:/eid: here can never be compared directly. Without positive
      // proof (cidProof or the same-document proof above) the queue is
      // unproven for this form — refuse, same as here-null (1.25 B3).
      // The clock rules alone never land a cross-format queue: a stale
      // queue and a stale chart record from the same previous patient
      // agree with each other (h263), so value agreement is not
      // identity proof.
      if (here && req.resident && reqFmt !== hereFmt && !cidProof && !sameDocProof) return null;
      // No patient proof at all (2026-11-11, wrong-age case): when this
      // document's patient cannot be resolved (here is null even after
      // the URL fallback), no queue may land on clock rules alone. A
      // stale queue and a stale chart record from the same previous
      // patient agree with each other, so the value comparison cannot
      // catch them. Refusing here only delays the transfer:
      // checkAndApply re-runs on load timers, storage events and clicks,
      // and a later run with here resolved lands it.
      if (!here) return null;
      if (chart) {
        var cv = chartField(chart, topic);
        if (cv !== null) {
          if (normVal(req.value) !== normVal(cv)) return null;   // stale — chart moved on
          if (Date.now() - chart.ts <= 300000) return req;       // live chart agrees: current
          if (samePatient && age <= SAME_PATIENT_MS) return req;  // stale chart, same patient
          if (age <= FRESH_MS) return req;                       // fresh queue regardless
          return null;
        }
      }
      // No chart value to compare against. Same patient (proven by the
      // stamp) gets a 30-minute window — the delayed-open flow needs it;
      // the patient match is what makes it safe. No patient proof: the
      // old 30-second window.
      if (samePatient && age <= SAME_PATIENT_MS) return req;
      if (age > FRESH_MS) return null;
      return req;
    } catch (e) { return null; }
  }

  function markUsed(topic, ts) {
    try { localStorage.setItem(topic.seen, String(ts)); } catch (e) {}
  }

  var dismissedSig = '';

  function renderDiff(labels, sig) {
    var old = document.getElementById('pccDiffPanel');
    if (!labels.length) { if (old && old.parentNode) old.parentNode.removeChild(old); return; }
    if (sig === dismissedSig) return;
    if (old && old.getAttribute('data-sig') === sig) return;
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var p = document.createElement('div');
    p.id = 'pccDiffPanel';
    p.setAttribute('data-sig', sig);
    p.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483647;background:#fff;' +
      'border:1px solid #cbd5e1;border-left:5px solid #b45309;border-radius:10px;' +
      'box-shadow:0 6px 24px rgba(0,0,0,.25);padding:10px 14px 10px 12px;' +
      'font:14px -apple-system,Helvetica,Arial,sans-serif;color:#111;min-width:170px;';
    var head = document.createElement('div');
    head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;';
    var cap = document.createElement('span');
    cap.textContent = 'note vs chart';
    cap.style.cssText = 'font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#64748b;';
    var x = document.createElement('button');
    x.type = 'button';
    x.textContent = '✕';
    x.style.cssText = 'border:none;background:none;cursor:pointer;color:#64748b;font-size:13px;padding:0 0 0 10px;line-height:1;';
    x.addEventListener('click', function () {
      dismissedSig = sig;
      if (p.parentNode) p.parentNode.removeChild(p);
    });
    head.appendChild(cap);
    head.appendChild(x);
    p.appendChild(head);
    labels.forEach(function (l) {
      var d = document.createElement('div');
      d.textContent = l + ' - update';
      d.style.cssText = 'padding:1.5px 0;font-weight:600;';
      p.appendChild(d);
    });
    document.body.appendChild(p);
  }

  // CNR/Saints splits the note across two fields: the HPI field (found
  // above) holds HPI / Medical Hx / Allergies / contact, while the
  // Impression field holds DX / Psych meds / PLAN. Meds must land in THAT
  // field — running them against the HPI field found no "Psych meds"
  // section and silently did nothing (his Saints report, 2026-10-14).
  // Boro Park's single field holds everything, so no second field exists.
  function findMedsField(mainField) {
    var tas = document.querySelectorAll('textarea');
    for (var i = 0; i < tas.length; i++) {
      if (tas[i] === mainField) continue;
      var v = tas[i].value || '';
      if (/^\s*Psych meds\s*$/m.test(v) && (/^\s*PLAN\b/m.test(v) || /^\s*DX\b/m.test(v))) return tas[i];
    }
    return null;
  }

  function checkAndApply() {
    var field = findNoteField();
    if (!field) { clearTileWarn(); return; }
    var txt = field.value || '';
    if (!looksLikeHisNote(txt)) { clearTileWarn(); return; }
    var medsField = findMedsField(field);
    var medsTxt = medsField ? (medsField.value || '') : null;

    var reqs = {};
    var here = hereKey();   // this document's patient, resolved once per run
    TOPICS.forEach(function (topic) {
      var r = readQueue(topic, here);
      if (r && r.ts > touchedAt) reqs[topic.key] = r;   // pre-touch grabs stay blocked
    });

    // Mismatch check against the note as opened, before any fill lands.
    var q = {
      ageSex: reqs.pccFillAgeSex ? String(reqs.pccFillAgeSex.value) : null,
      allergies: reqs.pccFillAllergies ? String(reqs.pccFillAllergies.value) : null,
      meds: reqs.pccFillPsychMeds ? String(reqs.pccFillPsychMeds.value) : null,
      diagnoses: reqs.pccFillDiagnoses ? String(reqs.pccFillDiagnoses.value) : null,
      bims: reqs.pccFillBims ? String(reqs.pccFillBims.value) : null,
      relationships: reqs.pccFillRelationships ? String(reqs.pccFillRelationships.value) : null
    };
    var labels = diffLabels(txt, q);
    if (medsField && q.meds) {
      // The meds comparison belongs to the field that holds the meds.
      labels = labels.filter(function (l) { return l !== 'medications'; });
      if (diffLabels(medsTxt, { meds: q.meds }).indexOf('medications') !== -1) labels.push('medications');
    }
    var sig = labels.join(',') + '#' + TOPICS.map(function (t) {
      return reqs[t.key] ? reqs[t.key].ts : 0;
    }).join('.');

    var changed = false;
    TOPICS.forEach(function (topic) {
      var req = reqs[topic.key];
      if (!req) return;
      if (topic.key === 'pccFillPsychMeds' && medsField) return;   // handled below, in its own field
      var next = topic.apply(txt, String(req.value));
      if (next !== txt) {
        txt = next;
        changed = true;
        markUsed(topic, req.ts);
      }
    });
    if (changed) {
      field.value = txt;
      try {
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (e) {}
    }
    // Meds land in their own field at CNR/Saints (see findMedsField).
    if (medsField && reqs.pccFillPsychMeds) {
      var mNext = applyMeds(medsTxt, String(reqs.pccFillPsychMeds.value));
      if (mNext !== medsTxt) {
        medsField.value = mNext;
        try {
          medsField.dispatchEvent(new Event('input', { bubbles: true }));
          medsField.dispatchEvent(new Event('change', { bubbles: true }));
        } catch (e) {}
        TOPICS.forEach(function (topic) {
          if (topic.key === 'pccFillPsychMeds') markUsed(topic, reqs.pccFillPsychMeds.ts);
        });
      }
    }
    publishTileWarn();
    renderDiff(labels, sig);
  }

  // Coalesce (perf 2026-11-09): storage events arrive in bursts (Core
  // writes once per land); queue at most one pending checkAndApply.
  var checkPending = false;
  function scheduleCheck(ms) {
    if (checkPending) return;
    checkPending = true;
    setTimeout(function () { checkPending = false; try { checkAndApply(); } catch (e) {} }, ms);
  }
  // Perf 2026-12-21: this used to run checkAndApply on EVERY
  // localStorage write from any frame (tmRowPing per click,
  // tmGatherV2 per land, tmNoteOpen heartbeat, ...) — and
  // checkAndApply writes tmNoteOpen, which triggered the same
  // check in every other frame. Only the keys this script
  // actually consumes can change its outcome: the six fill
  // queues and Core's tmTileChart basis record.
  window.addEventListener('storage', function (e) {
    var k = e && e.key;
    if (!k) { scheduleCheck(60); return; }   // clear() — recheck
    if (k === 'tmTileChart' || /^pccFill(AgeSex|Allergies|PsychMeds|Relationships|Bims|Diagnoses)$/.test(k)) scheduleCheck(60);
  });
  // 2026-11-11 (v1.24): Core's queueCopy dispatches this in the SAME
  // document right after writing a queue (tile click / G). Storage
  // events do not fire in the originating document, so without this a
  // G press in the form doc queued values nothing ever applied.
  document.addEventListener('tm-queue-written', function () { scheduleCheck(0); });
  // Perf 2026-11-09: route load-time checks through the coalescer too —
  // the direct calls could stack with storage-event checks.
  [800, 2000, 4000, 8000, 15000].forEach(function (ms) { setTimeout(function () { scheduleCheck(0); }, ms); });
  var lastClickCheck = 0;
  document.addEventListener('click', function (e) {
    if (!e.isTrusted) return;
    var now = Date.now();
    if (now - lastClickCheck < 1000) return;
    lastClickCheck = now;
    scheduleCheck(400);
  }, true);
})();
