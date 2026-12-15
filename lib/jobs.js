'use strict';
/**
 * jobs.js: runs the panel's actions as child processes, one at a time.
 * Only the actions listed here can be started, with arguments built here:
 * nothing typed in the page ever reaches a command line.
 */
const path = require('path');
const { spawn } = require('child_process');
const runlock = require('./runlock');

const ROOT = process.env.JOB_SEEKER_ROOT || path.resolve(__dirname, '..');
const S = (name) => path.join(ROOT, 'scripts', name);
const MAX_LINES = 3000;

function plan(action, params = {}) {
  const n = Number.parseInt(params.max, 10);
  const max = String(Number.isInteger(n) ? Math.min(Math.max(n, 1), 25) : 10);
  switch (action) {
    case 'login': return { title: 'Iniciar sesión en LinkedIn', steps: [[S('linkedin-session.js'), 'login']] };
    case 'simulate': return { title: `Simulación: hasta ${max} avisos, sin enviar nada`, steps: [[S('linkedin-session.js'), 'check'], [S('linkedin-easy-apply.js'), '--dry-run', '--quiet', '--max', max]] };
    case 'apply': {
      // LinkedIn, then (if asked) the other sites' jobs for "Avisos para revisar", each with its own
      // number. The searches run even if LinkedIn stops (session closed, pause): they do not use it.
      const count = (v, cap) => { const k = Number.parseInt(v, 10); return Number.isInteger(k) && k > 0 ? Math.min(k, cap) : 0; };
      const nPortales = count(params.portales, 40);
      const nAts = count(params.ats, 60);
      const steps = [[S('linkedin-session.js'), 'check'], [S('linkedin-easy-apply.js'), '--quiet', '--max', max]];
      const extra = [];
      if (nPortales) { steps.push({ args: [S('portales.js'), '--max-new', String(nPortales)], always: true }); extra.push(`hasta ${nPortales} de Computrabajo, Bumeran y ZonaJobs`); }
      if (nAts) { steps.push({ args: [S('ats-avisos.js'), '--max-new', String(nAts)], always: true }); extra.push(`hasta ${nAts} de páginas de empresas`); }
      return { title: `Postulación real: hasta ${max} en LinkedIn${extra.length ? `; para revisar, ${extra.join(' y ')}` : ''}`, steps };
    }
    case 'site': {
      const url = String(params.url || '');
      if (!/^https:\/\/[^\s]+$/i.test(url)) return null;
      return { title: 'Iniciar sesión en el sitio de la empresa', steps: [[S('linkedin-session.js'), 'site', url]] };
    }
    case 'agent': return { title: 'Agente: postulación a avisos externos', steps: [[S('agent-run.js')]] };
    case 'close': return { title: 'Cerrar la ventana del programa', steps: [[S('linkedin-session.js'), 'close']] };
    case 'gmail': return { title: 'Novedades de Gmail (solo lectura)', steps: [[S('gmail-novedades.js')]] };
    case 'ats': return { title: 'Avisos de páginas de empresas (Greenhouse, Lever, Ashby)', steps: [[S('ats-avisos.js')]] };
    case 'portales': return { title: 'Avisos de Computrabajo, Bumeran y ZonaJobs', steps: [[S('portales.js')]] };
    default: return null;
  }
}

let current = null;
let counter = 0;
// Set when the user sends a job to the agent while another task runs: it starts after that one.
let agentWanted = false;

function push(job, chunk) {
  job.buffer += chunk;
  const parts = job.buffer.split(/\r?\n/);
  job.buffer = parts.pop();
  for (const line of parts) job.lines.push(line);
  if (job.lines.length > MAX_LINES) { const extra = job.lines.length - MAX_LINES; job.lines.splice(0, extra); job.dropped += extra; }
}

// A step is the argument list, or { args, always: true } for one that runs even after a failed step.
const argsOf = (step) => (Array.isArray(step) ? step : step.args);

function runStep(job, index) {
  if (job.stopped) return finish(job, null);
  if (index >= job.steps.length) return finish(job, job.failed == null ? 0 : job.failed);
  const child = spawn(process.execPath, argsOf(job.steps[index]), {
    cwd: ROOT, windowsHide: true,
    env: { ...process.env, BROWSER_NO_GUIDE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  job.child = child;
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => push(job, d));
  child.stderr.on('data', (d) => push(job, d));
  child.on('error', (e) => { push(job, `\nNo se pudo iniciar: ${e.message}\n`); finish(job, 1); });
  child.on('close', (code) => {
    if (job.done) return;
    if (code === 0 && !job.stopped) return runStep(job, index + 1);
    if (job.stopped) return finish(job, code);
    if (job.failed == null) job.failed = code;
    let next = index + 1;
    while (next < job.steps.length && !job.steps[next].always) next++;
    if (next < job.steps.length) return runStep(job, next);
    finish(job, code);
  });
}

// Every run is also kept in datos/ultimas-corridas.log (the latest ~300 to 600 KB), to review later what each one did.
function keepLog(job) {
  try {
    const fs = require('fs');
    const { DATA_DIR } = require('./db');
    const file = path.join(DATA_DIR, 'ultimas-corridas.log');
    const head = `\n===== ${job.startedAt} a ${job.endedAt} | ${job.title} | salida ${job.exitCode}${job.dropped ? ` | ${job.dropped} líneas del principio no se guardaron` : ''}\n`;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(file, head + job.lines.join('\n') + '\n');
    if (fs.statSync(file).size > 600 * 1024) {
      const keep = fs.readFileSync(file, 'utf8').slice(-300 * 1024);
      fs.writeFileSync(file, keep.slice(keep.indexOf('\n') + 1));
    }
  } catch { /* a convenience: it never stops the panel */ }
}

// The first steps a new user completes (datos/pasos.json), for the progress shown in the panel.
// A simulation or a real run starts with the LinkedIn session check, so either one also counts as signed in.
const STEP_OF = { login: ['login'], simulate: ['login', 'simulate'], apply: ['login', 'simulate', 'apply'] };
function stepsFile() { return path.join(require('./db').DATA_DIR, 'pasos.json'); }
function progress() {
  try { return JSON.parse(require('fs').readFileSync(stepsFile(), 'utf8')) || {}; } catch { return {}; }
}
function markSteps(action) {
  const keys = STEP_OF[action];
  if (!keys) return;
  try {
    const fs = require('fs');
    const p = progress();
    const now = new Date().toISOString();
    keys.forEach((k) => { if (!p[k]) p[k] = now; });
    p[action] = now;
    fs.mkdirSync(path.dirname(stepsFile()), { recursive: true });
    fs.writeFileSync(stepsFile(), JSON.stringify(p, null, 2));
  } catch { /* a convenience: it never stops the panel */ }
}

function finish(job, code) {
  if (job.done) return;
  if (job.buffer) { job.lines.push(job.buffer); job.buffer = ''; }
  job.done = true; job.child = null; job.exitCode = code; job.endedAt = new Date().toISOString();
  if (code === 0 && !job.stopped) markSteps(job.action);
  keepLog(job);
  runlock.release();
  if (agentWanted) setTimeout(() => { if (agentWanted) start('agent'); }, 1500);
}

function start(action, params) {
  if (current && !current.done) return { error: 'Ya hay una tarea en curso. Esperá a que termine o detenela.' };
  if (action === 'agent') agentWanted = false;
  const p = plan(action, params);
  if (!p) return { error: 'Acción desconocida' };
  if (action === 'site') params = { ...params, url: undefined };
  if (action !== 'close') {
    const got = runlock.acquire('panel');
    if (!got.ok) return { error: got.holder.owner === 'automática' ? 'Hay una postulación automática en curso. Esperá a que termine.' : 'Ya hay una tarea en curso.' };
  }
  current = { id: ++counter, action, title: p.title, steps: p.steps, lines: [], dropped: 0, buffer: '', done: false, stopped: false, exitCode: null, startedAt: new Date().toISOString(), endedAt: null, child: null };
  runStep(current, 0);
  return { ok: true, id: current.id };
}

// On Windows, kill() ends only the direct child; the agent (Claude Code) or a browser helper
// started by it would keep running. taskkill /T ends the whole tree.
function killTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try { require('child_process').spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 15000 }); return; } catch { /* fall back */ }
  }
  try { child.kill(); } catch { /* already gone */ }
}

function stop() {
  if (!current || current.done) return { ok: true, running: false };
  current.stopped = true;
  current.lines.push('', 'Detenido por vos. Lo que ya se había enviado queda registrado.');
  killTree(current.child);
  return { ok: true, running: false };
}

function status(since = 0) {
  if (!current) return { running: false, id: 0, lines: [], total: 0 };
  const total = current.dropped + current.lines.length;
  const from = Math.max(0, Math.min((Number(since) || 0) - current.dropped, current.lines.length));
  return {
    id: current.id, action: current.action, title: current.title,
    running: !current.done, stopped: current.stopped, exitCode: current.exitCode,
    startedAt: current.startedAt, endedAt: current.endedAt,
    total, lines: current.lines.slice(from),
    partial: current.done ? '' : current.buffer.slice(-300),
  };
}

/** Starts the agent now, or right after the task in progress. */
function startAgent() {
  if (current && !current.done) {
    if (current.action === 'agent') { agentWanted = true; return { ok: true, running: true }; }
    agentWanted = true;
    return { ok: true, later: true };
  }
  const r = start('agent');
  if (r.error) { agentWanted = true; return { ok: true, later: true }; }
  return { ok: true, started: true, id: r.id };
}

module.exports = { plan, start, stop, status, startAgent, progress };
