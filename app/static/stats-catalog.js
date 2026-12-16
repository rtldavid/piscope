/* Print-stat catalog: which stats each printer source offers, their labels and formatters.
 * Keys match /api/cameras/<id>/stats fields; `live` stats only show during an active print. */
window.STAT_DEFS = (function () {
  function dur(s) {
    s = Math.max(0, Math.round(Number(s) || 0));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
    return `${m}m ${String(sec).padStart(2, '0')}s`;
  }
  const round = (v) => Math.round(Number(v));
  const title = (v) => { const s = String(v || ''); return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s; };

  const DEFS = {
    time_left:     { label: 'Time left',     tag: 'left',    live: true,  tick: -1, fmt: dur },
    elapsed:       { label: 'Elapsed',       tag: 'elapsed', live: true,  tick: +1, fmt: dur },
    layer:         { label: 'Layer',         tag: 'layer',   live: true,  fmt: (v) => `${v}` },
    nozzle_temp:   { label: 'Nozzle temp',   tag: 'nozzle',  fmt: (v) => `${round(v)}°C` },
    nozzle_target: { label: 'Nozzle target', tag: 'set',     fmt: (v) => `${round(v)}°C` },
    bed_temp:      { label: 'Bed temp',      tag: 'bed',     fmt: (v) => `${round(v)}°C` },
    bed_target:    { label: 'Bed target',    tag: 'bed set', fmt: (v) => `${round(v)}°C` },
    chamber_temp:  { label: 'Chamber temp',  tag: 'chamber', fmt: (v) => `${round(v)}°C` },
    z_height:      { label: 'Z height',      tag: 'Z',       fmt: (v) => `${Number(v).toFixed(1)}mm` },
    flow:          { label: 'Flow',          tag: 'flow',    fmt: (v) => `${round(v)}%` },
    speed:         { label: 'Speed',         tag: 'speed',   fmt: (v) => `${round(v)}%` },
    fan_hotend:    { label: 'Hotend fan',    tag: 'hotend',  fmt: (v) => `${round(v)} rpm` },
    fan_print:     { label: 'Print fan',     tag: 'fan',     fmt: (v) => `${round(v)} rpm` },
    fan_part:      { label: 'Part fan',      tag: 'fan',     fmt: (v) => `${round(v)}%` },
    fan_aux:       { label: 'Aux fan',       tag: 'aux',     fmt: (v) => `${round(v)}%` },
    fan_chamber:   { label: 'Chamber fan',   tag: 'ch fan',  fmt: (v) => `${round(v)}%` },
    material:      { label: 'Material',      tag: 'material', fmt: (v) => `${v}` },
    state:         { label: 'Printer state', tag: 'state',   fmt: title },
  };

  const BY_SOURCE = {
    prusa: ['time_left', 'elapsed', 'nozzle_temp', 'nozzle_target', 'bed_temp',
            'bed_target', 'z_height', 'flow', 'speed', 'fan_hotend', 'fan_print',
            'material', 'state'],
    bambu: ['time_left', 'layer', 'nozzle_temp', 'nozzle_target', 'bed_temp',
            'bed_target', 'chamber_temp', 'speed', 'fan_part', 'fan_aux',
            'fan_chamber', 'material', 'state'],
    klipper: ['time_left', 'bed_temp', 'chamber_temp', 'state'],
  };

  function optionsFor(source) {
    return (BY_SOURCE[source] || []).map((k) => [k, DEFS[k]]);
  }

  function fields(sc) {
    if (!sc) return [];
    if (Array.isArray(sc.fields)) return sc.fields.filter((k) => DEFS[k]);
    const out = [];
    if (sc.show_eta) out.push('time_left');
    if (sc.show_bed) out.push('bed_temp');
    if (sc.show_chamber) out.push('chamber_temp');
    return out;
  }

  function visible(sc, r, printing, age) {
    const out = [];
    for (const key of fields(sc)) {
      const def = DEFS[key];
      let v = r[key];
      if (!def || v == null) continue;
      if (def.live) {
        if (!printing) continue;
        if (def.tick) v = Math.max(0, Number(v) + def.tick * age);
      }
      out.push({ def, text: def.fmt(v) });
    }
    return out;
  }

  return { DEFS, BY_SOURCE, optionsFor, fields, visible, dur };
})();
