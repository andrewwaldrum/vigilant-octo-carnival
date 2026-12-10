// Load-path chart (canvas): one y measure vs indenter displacement, load and
// unload as two series, beam-theory reference lines, crosshair tooltip.

export const CHART_Y = {
  indenterForce: { label: 'Indenter force', unit: 'N', scale: 1, digits: 1 },
  gaugePressure: { label: 'Gauge pressure', unit: 'kPa', scale: 1e-3, digits: 2 },
  volume: { label: 'Volume', unit: 'L', scale: 1e3, digits: 2 },
  maxVonMises: { label: 'Max von Mises stress', unit: 'MPa', scale: 1e-6, digits: 2 },
  wrinkledFraction: { label: 'Wrinkled area', unit: '%', scale: 100, digits: 1 },
  supportReaction: { label: 'Support reaction', unit: 'N', scale: 1, digits: 1 },
};

const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function niceTicks(lo, hi, n = 5) {
  const span = hi - lo || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0);
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9 * span; v += step) ticks.push(+v.toPrecision(12));
  return { ticks, step };
}

export class LoadChart {
  constructor(canvas, tip, legendEl) {
    this.canvas = canvas;
    this.tip = tip;
    this.legendEl = legendEl;
    this.yKey = 'indenterForce';
    this.records = [];
    this.analytic = null;
    this.hover = null;
    canvas.addEventListener('pointermove', (e) => { this.hover = this.toData(e); this.draw(); });
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  setData(records, analytic) {
    this.records = records.filter((r) => r.phase === 'load' || r.phase === 'unload' || r.phase === 'done');
    this.analytic = analytic;
    this.draw();
  }

  series() {
    const s = CHART_Y[this.yKey];
    const load = [{ x: 0, y: 0, r: null }], unload = [];
    // Start load at the origin only for measures that are zero before contact.
    if (!['indenterForce', 'supportReaction', 'wrinkledFraction'].includes(this.yKey)) load.length = 0;
    for (const r of this.records) {
      const p = { x: r.indenterDisplacement * 1000, y: r[this.yKey] * s.scale, r };
      if (r.phase === 'unload') { if (!unload.length && load.length) unload.push(load[load.length - 1]); unload.push(p); }
      else if (r.phase === 'load') load.push(p);
    }
    return { load, unload };
  }

  layout() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    }
    return { dpr, w, h, l: 48, r: 12, t: 8, b: 30 };
  }

  toData(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { px: e.clientX - rect.left, py: e.clientY - rect.top };
  }

  draw() {
    const { dpr, w, h, l, r, t, b } = this.layout();
    const ctx = this.canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const spec = CHART_Y[this.yKey];
    const { load, unload } = this.series();
    const pts = [...load, ...unload];
    const isForce = this.yKey === 'indenterForce';
    const refs = isForce && this.analytic ? [
      { y: this.analytic.wrinklingForce, label: 'Wrinkling (beam theory)' },
      { y: this.analytic.collapseForce, label: 'Collapse (beam theory)' },
    ] : [];

    let xMax = Math.max(1, ...pts.map((p) => p.x));
    let yMin = Math.min(0, ...pts.map((p) => p.y));
    let yMax = Math.max(...pts.map((p) => p.y), ...refs.map((q) => q.y * 1.08), 1e-9);
    if (!isForce && pts.length) { yMin = Math.min(...pts.map((p) => p.y)); yMax = Math.max(...pts.map((p) => p.y)); const pad = (yMax - yMin) * 0.1 || Math.abs(yMax) * 0.01 || 1; yMin -= pad; yMax += pad; }
    const xt = niceTicks(0, xMax), yt = niceTicks(yMin, yMax);
    xMax = xt.ticks.at(-1) < xMax ? xt.ticks.at(-1) + xt.step : xt.ticks.at(-1);
    const yLo = Math.min(yMin, yt.ticks[0]);
    const yHi = yt.ticks.at(-1) < yMax ? yt.ticks.at(-1) + yt.step : yt.ticks.at(-1);
    const X = (v) => l + ((w - l - r) * v) / (xMax || 1);
    const Y = (v) => h - b - ((h - t - b) * (v - yLo)) / (yHi - yLo || 1);
    this.scale = { X, Y };

    const textSecondary = css('--text-secondary'), textPrimary = css('--text-primary');
    ctx.font = '11px system-ui, sans-serif';
    ctx.lineWidth = 1;
    // Grid + axes (recessive).
    ctx.strokeStyle = '#2b2d31'; ctx.fillStyle = textSecondary;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const v of yt.ticks) {
      if (v < yLo || v > yHi) continue;
      ctx.beginPath(); ctx.moveTo(l, Y(v) + 0.5); ctx.lineTo(w - r, Y(v) + 0.5); ctx.stroke();
      ctx.fillText(+v.toFixed(6) + '', l - 6, Y(v));
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const v of xt.ticks) ctx.fillText(+v.toFixed(6) + '', X(v), h - b + 5);
    ctx.fillText('Indenter displacement (mm)', (l + w - r) / 2, h - 13);
    ctx.save(); ctx.translate(11, (t + h - b) / 2); ctx.rotate(-Math.PI / 2); ctx.textBaseline = 'middle';
    ctx.fillText(`${spec.label} (${spec.unit})`, 0, 0); ctx.restore();

    // Reference lines (dashed, direct-labelled).
    ctx.setLineDash([4, 3]); ctx.strokeStyle = css('--reference'); ctx.lineWidth = 1.5;
    ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillStyle = textSecondary;
    for (const q of refs) {
      ctx.beginPath(); ctx.moveTo(l, Y(q.y)); ctx.lineTo(w - r, Y(q.y)); ctx.stroke();
      ctx.fillText(`${q.label} ${q.y.toFixed(0)} N`, w - r - 2, Y(q.y) - 2);
    }
    if (isForce && this.analytic) {
      // Beam-theory initial stiffness line.
      const k = this.analytic.beamStiffness / 1000; // N/mm
      const xe = Math.min(xMax, (yHi * 0.98) / k);
      ctx.beginPath(); ctx.moveTo(X(0), Y(0)); ctx.lineTo(X(xe), Y(k * xe)); ctx.stroke();
    }
    ctx.setLineDash([]);

    // Series.
    const drawLine = (p, color) => {
      if (!p.length) return;
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round';
      ctx.beginPath(); p.forEach((q, i) => (i ? ctx.lineTo(X(q.x), Y(q.y)) : ctx.moveTo(X(q.x), Y(q.y)))); ctx.stroke();
      for (const q of p) {
        if (!q.r) continue;
        ctx.beginPath(); ctx.arc(X(q.x), Y(q.y), q.r.converged ? 3 : 4, 0, 2 * Math.PI);
        ctx.fillStyle = q.r.converged ? color : css('--surface-1');
        ctx.fill();
        ctx.lineWidth = q.r.converged ? 2 : 1.5; ctx.strokeStyle = q.r.converged ? css('--surface-1') : color; ctx.stroke();
        ctx.lineWidth = 2; ctx.strokeStyle = color;
      }
    };
    drawLine(load, css('--series-1'));
    drawLine(unload, css('--series-2'));

    // Legend.
    const items = [['Load', css('--series-1')]];
    if (unload.length) items.push(['Unload', css('--series-2')]);
    let html = items.length > 1 ? items.map(([n, c]) => `<span><i class="sw" style="background:${c}"></i>${n}</span>`).join('') : '';
    if (isForce && this.analytic) html += `<span><i class="sw dash"></i>Beam theory (stiffness ${(this.analytic.beamStiffness / 1000).toFixed(1)} N/mm)</span>`;
    if (pts.some((p) => p.r && !p.r.converged)) html += '<span>○ not converged</span>';
    if (this.legendEl.innerHTML !== html) this.legendEl.innerHTML = html;

    // Hover crosshair + tooltip on the nearest point.
    this.tip.hidden = true;
    if (this.hover && pts.length) {
      let best = null, bd = Infinity;
      for (const p of pts) { if (!p.r) continue; const d = Math.hypot(X(p.x) - this.hover.px, Y(p.y) - this.hover.py); if (d < bd) { bd = d; best = p; } }
      if (best && bd < 60) {
        ctx.strokeStyle = '#55585e'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(X(best.x) + 0.5, t); ctx.lineTo(X(best.x) + 0.5, h - b); ctx.stroke();
        ctx.beginPath(); ctx.arc(X(best.x), Y(best.y), 5, 0, 2 * Math.PI); ctx.strokeStyle = textPrimary; ctx.stroke();
        const rr = best.r;
        this.tip.innerHTML = `<b>${rr.phase} step ${rr.step + 1}</b>${rr.converged ? '' : ' (not converged)'}<br>`
          + `δ ${best.x.toFixed(2)} mm · ${spec.label.toLowerCase()} ${best.y.toFixed(spec.digits)} ${spec.unit}<br>`
          + `F ${rr.indenterForce.toFixed(1)} N · p ${(rr.gaugePressure / 1000).toFixed(2)} kPa<br>`
          + `σ<sub>vm,max</sub> ${(rr.maxVonMises / 1e6).toFixed(2)} MPa · wrinkled ${(rr.wrinkledFraction * 100).toFixed(1)}%`;
        this.tip.hidden = false;
        const box = this.canvas.getBoundingClientRect();
        const panel = this.canvas.parentElement.getBoundingClientRect();
        let left = box.left - panel.left + X(best.x) + 12;
        if (left + this.tip.offsetWidth > panel.width - 4) left -= this.tip.offsetWidth + 24;
        this.tip.style.left = `${left}px`;
        this.tip.style.top = `${box.top - panel.top + Math.max(4, Y(best.y) - 60)}px`;
      }
    }
  }
}
