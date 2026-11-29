// A pty a small job can watch, for an agent whose own TUI is the only place
// a login's limits show (devin-usage.ts). `script` can't do it: the TUI asks
// the terminal questions first (cursor position, device attributes), and
// unanswered it never draws the line. Python's pty answers those itself, as
// year-token-maker.ts does for claude setup-token. The watched program is
// killed as soon as enough was seen or the deadline passed — long before it
// could start a session of its own — and its folder is removed by the
// caller.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

// The helper: runs the program in a pty 1000 columns wide (so a status line
// never wraps), relays its raw output to stdout, and answers the terminal's
// questions the TUI waits on before drawing. A line on stdin closed, the
// deadline, or the program's own end stops it; it always kills the child it
// forked. If the helper itself is killed, the closed master hangs the
// child's terminal up, which ends it too.
export const PTY_WATCHER = String.raw`
import fcntl, json, os, pty, re, select, signal, struct, sys, termios, time
binary, steps_json = sys.argv[1], sys.argv[2]
args, seconds = sys.argv[3:-1], float(sys.argv[-1])
steps = json.loads(steps_json)
ESC = re.compile(rb"\x1b\[[0-9;:?! ]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\x1b[@-_]")
size = struct.pack("HHHH", 50, 1000, 0, 0)
pid, fd = pty.fork()
if pid == 0:
    try:
        fcntl.ioctl(0, termios.TIOCSWINSZ, size)
    except Exception:
        pass
    # A dumb or missing TERM and the TUI never draws: claim xterm, which is
    # what the answers below claim too.
    if os.environ.get("TERM") in (None, "", "dumb"):
        os.environ["TERM"] = "xterm-256color"
    try:
        os.execvpe(binary, [binary] + args, os.environ)
    finally:
        os._exit(127)
try:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, size)
except Exception:
    pass
end = time.time() + seconds
start = time.time()
captured = bytearray()
step = 0
open_fds = [fd, 0]
while open_fds and time.time() < end:
    try:
        ready, _, _ = select.select(open_fds, [], [], 0.5)
    except InterruptedError:
        continue
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        # The TUI waits on these answers before it draws: cursor position
        # (ESC[6n/ESC[5n), device attributes (ESC[>c/ESC[c), kitty keys
        # (ESC[?u).
        if b"\x1b[6n" in data or b"\x1b[5n" in data:
            os.write(fd, b"\x1b[25;1R")
        if b"\x1b[>c" in data:
            os.write(fd, b"\x1b[>0;0;0c")
        if b"\x1b[c" in data:
            os.write(fd, b"\x1b[?1;0c")
        if b"\x1b[?u" in data:
            os.write(fd, b"\x1b[?0u")
        captured.extend(data)
        if len(captured) > 1 << 18:
            del captured[: len(captured) - (1 << 18)]
        try:
            os.write(1, data)
        except OSError:
            break
    # A step types its text only once the screen shows its marker, so a key
    # is never typed into a TUI that isn't there yet (for Cursor's /usage,
    # Enter only once its own menu line is listed). Matched on the text as
    # drawn: the TUI wraps single cells in SGR, so the raw bytes can split a
    # marker mid-word. 'at' waits out a TUI whose menus aren't loaded at
    # first draw: a key sent then is echoed but nothing answers it. Checked
    # on every tick too, as 'at' can pass with nothing more drawn.
    if step < len(steps):
        clean = ESC.sub(b"", bytes(captured))
        while step < len(steps) and steps[step]["when"].encode() in clean and (time.time() - start) * 1000 >= steps[step].get("at", 0):
            os.write(fd, steps[step]["text"].encode())
            step += 1
    if 0 in ready:
        if not os.read(0, 4096):
            break  # stdin closed: the caller has enough
try:
    os.kill(pid, signal.SIGKILL)
except Exception:
    pass
try:
    os.waitpid(pid, 0)
except Exception:
    pass
`;

// What may be relayed is kept to the last part: a status line is in the
// first few KB of what a TUI draws, and a runaway one adds past that is
// dropped.
const TEXT_MAX = 1 << 17;

// A step in a watch: type `text` once the screen shows `when` (a marker that
// proves what the key would land on), and not before `at` ms even then (a
// TUI whose menus aren't loaded yet echoes the key but nothing answers it).
// A marker that never shows means the key is never typed, so a read can
// only ever be no reading, never a stray prompt to the model.
export type PtyType = { when: string; text: string; at?: number };

// Runs the program in a pty in `cwd` and gives back all the screen text it
// drew, stopping early once `enough` says what was needed was seen. The
// program is always killed, never left a session or a daemon behind.
// Rejects only when the helper itself can't start (no python3): the caller
// takes that as no reading, not an error.
export function capturePtyScreen(o: { binary: string; args: string[]; type?: PtyType[]; cwd: string; env: Record<string, string | undefined>; deadlineMs: number; enough?: (text: string) => boolean }): Promise<string> {
  const python = fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', '-c', PTY_WATCHER, o.binary, JSON.stringify(o.type ?? []), ...o.args, String(o.deadlineMs / 1000)], { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'ignore'] });
    let text = '';
    let fed = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), o.deadlineMs + 5_000);
    timer.unref();
    child.on('error', reject);
    child.on('close', () => resolve(text));
    child.stdin?.on('error', () => {});
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      text = (text + chunk).slice(-TEXT_MAX);
      // Enough is kept drawing a moment longer: a panel streams its rows,
      // and stopping on its first whole line would leave the rest out.
      // stdin closed is the helper's signal to kill what it runs and stop.
      if (!fed && o.enough?.(text)) {
        fed = true;
        setTimeout(() => child.stdin?.end(), 1_500).unref();
      }
    });
  });
}
