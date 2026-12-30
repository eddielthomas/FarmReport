// A lock that several processes can share: one of `count` numbered places under the
// system's temp folder. → the place taken (0-based). release() gives it back.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(tmpdir(), 'report-farm-dev');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export async function take(name, count, waitMs = 45 * 60_000) {
  mkdirSync(ROOT, { recursive: true });
  const until = Date.now() + waitMs;
  for (let told = false; ; ) {
    for (let i = 0; i < count; i++) {
      const dir = join(ROOT, `${name}-${i}`);
      try { mkdirSync(dir); } catch {
        // Left behind by a run that was killed?
        let pid = 0; try { pid = Number(readFileSync(join(dir, 'pid'), 'utf8')); } catch { /* being created right now */ }
        if (pid && !alive(pid)) rmSync(dir, { recursive: true, force: true });
        continue;
      }
      writeFileSync(join(dir, 'pid'), String(process.pid));
      const release = () => rmSync(dir, { recursive: true, force: true });
      process.on('exit', release);
      for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));
      return { place: i, release };
    }
    if (Date.now() > until) throw new Error(`no free ${name} place after ${waitMs / 60_000} minutes`);
    if (!told) { console.error(`[dev] waiting for a free ${name} place…`); told = true; }
    await new Promise((r) => { setTimeout(r, 1500 + Math.random() * 1500); });
  }
}
