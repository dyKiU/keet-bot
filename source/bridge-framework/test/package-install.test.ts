import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
test('public tarball installs and runs its socket demo without a private connector', () => {
 const root = path.resolve(import.meta.dirname, '..'); const dir = mkdtempSync(path.join(os.tmpdir(), 'bridge-public-install-'));
 try {
  const packed = execFileSync('npm', ['pack', '--silent', '--pack-destination', dir], {cwd:root,encoding:'utf8'}).trim().split(/\r?\n/).at(-1)!;
  execFileSync('npm', ['init','-y'], {cwd:dir,stdio:'pipe'});
  execFileSync('npm', ['install','--prefer-offline','--ignore-scripts',path.join(dir,packed)], {cwd:dir,stdio:'pipe'});
  const output = execFileSync(path.join(dir,'node_modules/.bin/keet-bridge'), ['demo'], {cwd:dir,encoding:'utf8'});
  assert.match(output,/Demo passed/);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
