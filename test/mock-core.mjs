// A stand-in for `diptych-core connect`, for tests. Each run is one connection;
// terminals are kept in a JSON file in MOCK_CORE_STATE so connections share them.
// The "program" in each terminal is a tiny line echoer: typing `exit` ends it,
// and `status <state> <message>` reports a status, as programs do with OSC 7501.
// A subscribed connection watches the file and sends events for what changed.
// Tests write terminals with `waiting: true` into the file to stand for ones
// that came back after a restart; `terminal.resume` runs them again.
// Machines are listed in machines.json; `--on <machine>` keeps that machine's
// terminals in a folder of its own, and one marked `unreachable` fails like ssh;
// one marked `noMux` stands for a diptych-core from before `connect --mux`.
// Files are this computer's, whatever the machine; relative paths start at
// MOCK_CORE_FILES_HOME (or the state folder), where `command.run` also starts.
// One marked `noFiles` stands for a diptych-core from before files and commands.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

let args = process.argv.slice(2);
const home = process.env.MOCK_CORE_STATE;
const machinesFile = path.join(home, 'machines.json');
const machines = fs.existsSync(machinesFile) ? JSON.parse(fs.readFileSync(machinesFile, 'utf8')) : [];
if (args[0] === 'machine' && args[1] === 'ls' && args[2] === '--json') {
  process.stdout.write(JSON.stringify(machines, null, 2) + '\n');
  process.exit(0);
}
let dir = home;
let machine;
let noFiles = false;
if (args[0] === '--on') {
  const m = machines.find((x) => x.name === args[1]);
  if (!m) {
    process.stderr.write(`diptych-core: there is no machine named ${args[1]}\n`);
    process.exit(2);
  }
  if (m.unreachable) {
    process.stderr.write(`ssh: connect to host ${m.destination} port 22: Connection timed out\n`);
    process.exit(255);
  }
  if (m.noMux && args.includes('--mux')) {
    process.stderr.write("error: unexpected argument '--mux' found\n");
    process.exit(2);
  }
  machine = m.name;
  noFiles = Boolean(m.noFiles);
  dir = path.join(home, `on-${m.name}`);
  fs.mkdirSync(dir, { recursive: true });
  args = args.slice(2);
}
// `connect --mux` carries several connections: each one is a run of this stand-in.
const mux = args[0] === 'connect' && args.includes('--mux');
if (args[0] !== 'connect') {
  process.stderr.write('diptych-core: mock knows only `connect` and `machine ls --json`\n');
  process.exit(2);
}
const running = path.join(dir, 'running');
const stateFile = path.join(dir, 'terminals.json');
if (!mux && !fs.existsSync(running)) {
  if (args.includes('--no-start')) {
    process.stderr.write('diptych-core: the diptych-core server is not running\n');
    process.exit(3);
  }
  fs.writeFileSync(running, '');
}

const load = () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : []);
const save = (list) => fs.writeFileSync(stateFile, JSON.stringify(list));
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const frame = (kind, payload = Buffer.alloc(0)) => {
  const b = Buffer.alloc(5 + payload.length);
  b[0] = kind;
  b.writeUInt32LE(payload.length, 1);
  payload.copy(b, 5);
  process.stdout.write(b);
};

let buf = Buffer.alloc(0);
let attached = null; // { id, line }

function handle(req) {
  const p = req.params ?? {};
  const list = load();
  const reply = (result) => send({ id: req.id, result });
  const fail = (code, message) => send({ id: req.id, error: { code, message } });
  switch (req.method) {
    case 'hello':
      return reply({ protocol: 1, version: '0.0.0-mock', pid: process.pid, features: ['attach', 'labels', 'status', 'events', 'resume'] });
    case 'events.subscribe': {
      reply({});
      let before = new Map(list.map((t) => [t.id, JSON.stringify(t)]));
      setInterval(() => {
        const now = load();
        const after = new Map(now.map((t) => [t.id, JSON.stringify(t)]));
        for (const t of now) {
          const old = before.get(t.id);
          if (old === undefined) send({ method: 'event', params: { event: 'terminal.started', terminal: t } });
          else if (old !== after.get(t.id)) {
            const exited = JSON.parse(old).status !== 'exited' && t.status === 'exited';
            send({ method: 'event', params: { event: exited ? 'terminal.exited' : 'terminal.changed', terminal: t } });
          }
        }
        for (const id of before.keys()) if (!after.has(id)) send({ method: 'event', params: { event: 'terminal.removed', id } });
        before = after;
      }, 30);
      return;
    }
    case 'file.list':
    case 'file.read':
    case 'file.watch':
      if (noFiles) return fail(-32601, 'unknown method');
      return files(req, reply, fail);
    case 'command.run':
      if (noFiles) return fail(-32601, 'unknown method');
      return runCommand(req.params ?? {}, reply, fail);
    case 'terminal.list':
      return reply({ terminals: list });
    case 'terminal.start': {
      const id = String(list.reduce((m, t) => Math.max(m, Number(t.id)), 0) + 1);
      const t = { id, argv: ['mock-shell'], cwd: p.cwd, labels: p.labels ?? {}, pid: 1000 + Number(id), cols: p.cols ?? 80, rows: p.rows ?? 24, status: 'running', attached: 0, created_at: Date.now() };
      if (p.name) t.name = p.name;
      save([...list, t]);
      return reply(t);
    }
    case 'terminal.kill': {
      if (!list.some((t) => t.id === p.id)) return fail(-32001, `no terminal with id ${p.id}`);
      save(list.filter((t) => t.id !== p.id));
      return reply({});
    }
    case 'terminal.resume': {
      const t = list.find((x) => x.id === p.id);
      if (!t) return fail(-32001, `no terminal with id ${p.id}`);
      if (!t.waiting) return fail(-32004, `terminal ${p.id} is not waiting to run again`);
      const { waiting, exit_code, resume, ...rest } = t;
      const next = { ...rest, status: 'running', pid: 2000 + Number(t.id), argv: p.shell ? ['mock-shell'] : resume.argv };
      // A program keeps what it asked for; a shell or the terminal's own program has nothing to keep.
      if (!p.shell && resume.reported) next.resume = resume;
      save(list.map((x) => (x.id === t.id ? next : x)));
      return reply(next);
    }
    case 'terminal.attach': {
      const t = list.find((x) => x.id === p.id);
      if (!t) return fail(-32001, `no terminal with id ${p.id}`);
      reply(t);
      attached = { id: t.id, line: '' };
      if (t.status === 'exited') {
        frame(1, Buffer.from('\x1b[2J\x1b[Hbye'));
        frame(3, Buffer.from(JSON.stringify({ exit_code: t.exit_code ?? null })));
        process.exit(0);
      }
      // Lines from before, above the screen, when they are asked for.
      const earlier = Number.isInteger(p.history) && p.history > 0 ? `earlier output (history ${p.history})\r\n` : '';
      frame(1, Buffer.from(`\x1b[2J\x1b[H${earlier}\x1b[32mmock$\x1b[0m `));
      return;
    }
    default:
      return fail(-32601, 'unknown method');
  }
}

function resolvePath(p) {
  return path.resolve(process.env.MOCK_CORE_FILES_HOME ?? home, p);
}

function fileError(err, p, fail) {
  if (err.code === 'ENOENT') return fail(-32001, `nothing is at ${p}`);
  return fail(-32007, `cannot read ${p}: ${err.code}`);
}

function files(req, reply, fail) {
  const p = req.params ?? {};
  if (req.method === 'file.list') {
    const at = resolvePath(p.path);
    try {
      // An entry removed between the listing and its lstat (other tests share the
      // temp folder) is left out, as it would be had it gone a moment sooner.
      const entries = fs.readdirSync(at, { withFileTypes: true }).flatMap((d) => {
        const kind = d.isSymbolicLink() ? 'link' : d.isDirectory() ? 'folder' : d.isFile() ? 'file' : 'other';
        const st = fs.lstatSync(path.join(at, d.name), { throwIfNoEntry: false });
        return st ? [{ name: d.name, kind, size: st.size, modified: Math.floor(st.mtimeMs) }] : [];
      });
      return reply({ path: at, entries });
    } catch (err) {
      return fileError(err, at, fail);
    }
  }
  if (req.method === 'file.read') {
    const at = resolvePath(p.path);
    try {
      const bytes = fs.readFileSync(at);
      const part = bytes.subarray(p.offset ?? 0, (p.offset ?? 0) + (p.length ?? 4 << 20));
      let content;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(part);
      } catch {
        return fail(-32005, `${at} is not UTF-8 text; read it as base64`);
      }
      return reply({ content, read: part.length, size: bytes.length, modified: Math.floor(fs.statSync(at).mtimeMs) });
    } catch (err) {
      return fileError(err, at, fail);
    }
  }
  // file.watch: folders, not their insides; changes gathered for a moment.
  const roots = (p.paths ?? []).map(resolvePath);
  const pending = new Set();
  let timer;
  try {
    for (const root of roots) {
      fs.watch(root, (_, name) => {
        pending.add(name ? path.join(root, name.toString()) : root);
        timer ??= setTimeout(() => {
          timer = undefined;
          send({ method: 'event', params: { event: 'file.changed', paths: [...pending] } });
          pending.clear();
        }, 50);
      });
    }
  } catch (err) {
    return fileError(err, roots[0], fail);
  }
  reply({ paths: roots });
}

/** Runs a program as diptych-core does: no shell, output capped, a time limit. */
function runCommand(p, reply, fail) {
  const [file, ...rest] = p.argv ?? [];
  const cwd = resolvePath(p.cwd ?? '.');
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return fail(-32003, `${cwd} is not a folder`);
  const max = p.max_output ?? 1 << 20;
  const child = spawn(file, rest, { cwd, env: { ...process.env, ...(p.env ?? {}) }, windowsHide: true });
  const out = { stdout: [], stderr: [] };
  const size = { stdout: 0, stderr: 0 };
  const cut = { stdout: false, stderr: false };
  for (const name of ['stdout', 'stderr']) {
    child[name].on('data', (b) => {
      const room = max - size[name];
      if (b.length > room) cut[name] = true;
      if (room <= 0) return;
      out[name].push(b.subarray(0, room));
      size[name] += Math.min(room, b.length);
    });
  }
  child.stdin.on('error', () => undefined);
  child.stdin.end(p.input ?? '');
  let timedOut = false;
  let done = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, p.timeout_ms ?? 60000);
  child.on('error', (err) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    fail(-32003, err.code === 'ENOENT' ? `cannot find ${file}` : `cannot start ${file}: ${err.code}`);
  });
  child.on('close', (code) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    reply({
      exit_code: timedOut || code === null ? undefined : code,
      timed_out: timedOut,
      stdout: Buffer.concat(out.stdout).toString(p.encoding === 'base64' ? 'base64' : 'utf8'),
      stderr: Buffer.concat(out.stderr).toString(p.encoding === 'base64' ? 'base64' : 'utf8'),
      stdout_truncated: cut.stdout,
      stderr_truncated: cut.stderr,
    });
  });
}

function onFrame(kind, payload) {
  if (kind === 2) {
    const cols = payload.readUInt16LE(0);
    const rows = payload.readUInt16LE(2);
    frame(1, Buffer.from(`\r\n[size ${cols}x${rows}]\r\nmock$ `));
  } else if (kind === 4) {
    process.exit(0);
  } else if (kind === 1) {
    for (const ch of payload.toString('utf8')) {
      if (ch !== '\r') {
        attached.line += ch;
        frame(1, Buffer.from(ch));
        continue;
      }
      const line = attached.line;
      attached.line = '';
      const status = /^status (\w+) ?(.*)$/.exec(line);
      if (status) {
        const record = { state: status[1], since: Date.now(), ...(status[2] ? { msg: status[2] } : {}) };
        save(load().map((t) => (t.id === attached.id ? { ...t, program_status: [record] } : t)));
        frame(1, Buffer.from('\r\nreported\r\nmock$ '));
        continue;
      }
      if (line === 'exit') {
        save(load().map((t) => (t.id === attached.id ? { ...t, status: 'exited', exit_code: 0 } : t)));
        frame(3, Buffer.from(JSON.stringify({ exit_code: 0 })));
        process.exit(0);
      }
      frame(1, Buffer.from(`\r\nyou typed: ${line}\r\nmock$ `));
    }
  }
}

if (mux) serveMux();
else process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    if (attached) {
      if (buf.length < 5) return;
      const len = buf.readUInt32LE(1);
      if (buf.length < 5 + len) return;
      const kind = buf[0];
      const payload = buf.subarray(5, 5 + len);
      buf = buf.subarray(5 + len);
      onFrame(kind, payload);
      continue;
    }
    const nl = buf.indexOf(10);
    if (nl < 0) return;
    const line = buf.subarray(0, nl).toString('utf8');
    buf = buf.subarray(nl + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
if (!mux) process.stdin.on('end', () => process.exit(0));

// Frames: kind u8, stream u32 LE, length u32 LE, payload. OPEN 1, DATA 2, CLOSE 3.
function serveMux() {
  const children = new Map();
  let input = Buffer.alloc(0);
  const out = (kind, stream, payload = Buffer.alloc(0)) => {
    const b = Buffer.alloc(9 + payload.length);
    b[0] = kind;
    b.writeUInt32LE(stream, 1);
    b.writeUInt32LE(payload.length, 5);
    payload.copy(b, 9);
    process.stdout.write(b);
  };
  const on = machine ? ['--on', machine] : [];
  process.stdin.on('data', (chunk) => {
    input = Buffer.concat([input, chunk]);
    while (input.length >= 9) {
      const len = input.readUInt32LE(5);
      if (input.length < 9 + len) break;
      const kind = input[0];
      const stream = input.readUInt32LE(1);
      const payload = input.subarray(9, 9 + len);
      input = input.subarray(9 + len);
      if (kind === 1) {
        const { start } = JSON.parse(payload.toString('utf8') || '{}');
        const child = spawn(process.execPath, [process.argv[1], ...on, 'connect', ...(start ? [] : ['--no-start'])], { stdio: ['pipe', 'pipe', 'ignore'] });
        children.set(stream, child);
        child.stdout.on('data', (d) => out(2, stream, d));
        child.stdin.on('error', () => undefined);
        child.on('close', (code) => {
          children.delete(stream);
          const why = code === 3 ? { error: 'not-running', message: 'the diptych-core server is not running' } : undefined;
          out(3, stream, why ? Buffer.from(JSON.stringify(why)) : undefined);
        });
      } else if (kind === 2) children.get(stream)?.stdin.write(payload);
      else if (kind === 3) children.get(stream)?.stdin.end();
    }
  });
  process.stdin.on('end', () => {
    for (const child of children.values()) child.kill();
    process.exit(0);
  });
}
