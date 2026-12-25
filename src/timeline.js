// Song timeline: a bar over the code to see where playback is and jump around with the mouse.
//
// Strudel patterns have no end, so a sketch says how long the song is and names its parts in comments:
//   // @section intro 0
//   // @section drop 24
//   // @end 64
// Numbers are cycles. Without @end the bar is DEFAULT_LEN cycles and grows as playback passes it.
//
// Jumping moves the scheduler's cycle counter. Looping swaps the scheduler's pattern for a looped slice of it, so the
// loop point is sample-accurate; the counter keeps running and position() maps it back into the loop.
const DEFAULT_LEN = 64;
const LOOP_LEN = 8; // cycles looped when the sketch has no sections
const COLORS = ['--j-pink', '--j-sky', '--j-mint', '--j-lilac', '--j-butter', '--j-oat'];

export function parseTimeline(code) {
  const sections = [];
  for (const m of code.matchAll(/^[ \t]*\/\/[ \t]*@section[ \t]+(.+?)[ \t]+(\d+(?:\.\d+)?)[ \t]*\r?$/gm)) {
    sections.push({ name: m[1], at: Number(m[2]) });
  }
  sections.sort((a, b) => a.at - b.at);
  const end = code.match(/^[ \t]*\/\/[ \t]*@end[ \t]+(\d+(?:\.\d+)?)[ \t]*\r?$/m);
  return { sections, end: end && Number(end[1]) > 0 ? Number(end[1]) : null };
}

export const loopPattern = (pat, loop) => (loop && pat ? pat.ribbon(loop.from, loop.len).late(loop.from) : pat);

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function createTimeline({ el, scheduler, code, isPlaying, onSeek }) {
  const track = el.querySelector('.tl-track');
  const blocks = el.querySelector('.tl-blocks');
  const head = el.querySelector('.tl-head');
  const ghost = el.querySelector('.tl-ghost');
  const time = el.querySelector('.tl-time');
  const loopBtn = el.querySelector('.tl-loop');

  let data = parseTimeline('');
  let loop = null; // { from, len } in cycles
  let end = DEFAULT_LEN;
  let built = '';
  let shown = '';
  let dragging = false;

  // every pattern the app hands to the scheduler goes through the loop
  const s = scheduler();
  const setPattern = s.setPattern.bind(s);
  let base = s.pattern;
  s.setPattern = (pat, autostart) => {
    base = pat;
    return setPattern(loopPattern(pat, loop), autostart);
  };

  // the song position, in cycles (stopped: where Play will start)
  function position() {
    // now() overshoots until the first tick after Play, hence the min
    const t = Math.max(0, isPlaying() ? Math.min(s.now(), s.lastEnd) : s.lastEnd);
    if (!loop) return t;
    return loop.from + ((((t - loop.from) % loop.len) + loop.len) % loop.len);
  }

  function setCounter(cycle) {
    s.lastEnd = cycle;
    s.lastBegin = cycle;
    s.num_ticks_since_cps_change = 0; // the next tick continues from lastEnd
  }

  function setLoop(next) {
    loop = next;
    if (base) s.pattern = loopPattern(base, loop);
    loopBtn.setAttribute('aria-pressed', String(!!loop));
  }

  function seek(cycle) {
    const to = Math.max(0, cycle);
    if (loop && (to < loop.from || to >= loop.from + loop.len)) setLoop(null);
    setCounter(to);
    render();
    onSeek?.();
  }

  // the part around a position: its section, or a block of LOOP_LEN cycles
  function partAt(cycle) {
    const i = data.sections.findLastIndex((x) => x.at <= cycle);
    if (i < 0) {
      const from = Math.floor(cycle / LOOP_LEN) * LOOP_LEN;
      const first = data.sections[0]?.at ?? Infinity;
      return { from, len: Math.min(from + LOOP_LEN, first) - from };
    }
    const from = data.sections[i].at;
    const to = data.sections[i + 1]?.at ?? data.end ?? from + LOOP_LEN;
    return { from, len: to > from ? to - from : LOOP_LEN };
  }

  function build() {
    const sig = JSON.stringify([data, end, loop]);
    if (sig === built) return;
    built = sig;
    const pct = (c) => `${(Math.min(c, end) / end) * 100}%`;
    const add = (cls, from, to) => {
      const d = document.createElement('div');
      d.className = cls;
      d.style.left = pct(from);
      if (to != null) d.style.width = `calc(${pct(to)} - ${pct(from)})`;
      blocks.append(d);
      return d;
    };
    blocks.replaceChildren();
    data.sections.forEach((sec, i) => {
      if (sec.at >= end) return;
      const d = add('tl-section', sec.at, data.sections[i + 1]?.at ?? end);
      d.style.background = `var(${COLORS[i % COLORS.length]})`;
      const name = document.createElement('span');
      name.className = 'tl-name';
      name.textContent = sec.name;
      name.dataset.at = sec.at;
      name.title = `Jump to the start of ${sec.name} (cycle ${sec.at})`;
      d.append(name);
    });
    // cycle numbers, at most about 16 of them
    const step = 2 ** Math.max(0, Math.ceil(Math.log2(end / 16)));
    for (let c = 0; c < end; c += step) add('tl-tick', c).textContent = c;
    if (loop) add('tl-looped', loop.from, loop.from + loop.len);
  }

  function render() {
    const pos = position();
    const last = data.sections.at(-1)?.at ?? 0;
    end = data.end ?? Math.max(DEFAULT_LEN, last + LOOP_LEN, Math.ceil((pos + 1) / 16) * 16);
    build();
    head.style.left = `${(Math.min(pos, end) / end) * 100}%`;
    const cps = s.cps || 0.5;
    const text = `${clock(pos / cps)} / ${data.end ? clock(end / cps) : '--:--'}`;
    if (text === shown) return;
    shown = text;
    time.textContent = text;
    track.setAttribute('aria-valuenow', String(Math.floor(pos)));
    track.setAttribute('aria-valuemax', String(end));
  }

  // ---------- mouse and keys ----------
  const cycleAt = (e) => {
    const box = track.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    return Math.min(Math.ceil(end) - 1, Math.floor(x * end)); // whole cycles, so a jump lands on the beat
  };
  function preview(e) {
    const c = cycleAt(e);
    ghost.hidden = false;
    ghost.style.left = `${(c / end) * 100}%`;
    track.title = `Cycle ${c} · ${clock(c / (s.cps || 0.5))}`;
  }
  let pressedName = null; // a section name under the press: a plain click on it jumps to the section start
  track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    pressedName = e.target.closest('.tl-name');
    track.setPointerCapture(e.pointerId);
    preview(e);
  });
  track.addEventListener('pointermove', (e) => {
    preview(e);
    if (dragging && Math.abs(e.movementX) > 2) pressedName = null;
  });
  track.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    seek(pressedName ? Number(pressedName.dataset.at) : cycleAt(e));
  });
  track.addEventListener('pointercancel', () => {
    dragging = false;
    ghost.hidden = true;
  });
  track.addEventListener('pointerleave', () => {
    if (!dragging) ghost.hidden = true;
  });
  track.addEventListener('keydown', (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageDown: -8, PageUp: 8 }[e.key];
    if (!step && e.key !== 'Home') return;
    e.preventDefault();
    seek(e.key === 'Home' ? 0 : Math.floor(position()) + step);
  });
  loopBtn.addEventListener('click', () => {
    const pos = position();
    if (loop) {
      setLoop(null);
      setCounter(pos); // carry on from where the loop was
    } else {
      setLoop(partAt(pos));
      setCounter(pos);
    }
    render();
    onSeek?.();
  });

  data = parseTimeline(code());
  render();
  return {
    render,
    // the code changed: sections may have too
    update() {
      data = parseTimeline(code());
      render();
    },
    // Stop rewinds the scheduler to 0; with a loop on, Play should start at the loop instead
    stopped() {
      if (loop) setCounter(loop.from);
      render();
    },
    // another sketch was opened
    reset() {
      setLoop(null);
      setCounter(0);
      data = parseTimeline(code());
      render();
    },
  };
}
