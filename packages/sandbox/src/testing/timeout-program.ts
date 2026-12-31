import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

/**
 * Commands in a sandbox run under `timeout`, which every image has and a Mac does not. This is
 * the part of it tests need: it leads a process group of its own, runs the command as a child,
 * and exits as the command does.
 */
const TIMEOUT = `#!/usr/bin/env perl
use strict;
splice(@ARGV, 0, 3);
setpgrp(0, 0);
my $child = fork();
if ($child == 0) { exec { $ARGV[0] } @ARGV; exit 127; }
$SIG{TERM} = sub { kill('TERM', $child); };
1 while waitpid($child, 0) == -1 && $!{EINTR};
exit($? & 127 ? 128 + ($? & 127) : $? >> 8);
`

/** Puts a `timeout` on this process's PATH when the machine has none. Returns how to undo it. */
export function ensureTimeoutProgram(): () => void {
  if (Bun.which('timeout') !== null) {
    return () => {}
  }

  const dir = mkdtempSync(join(tmpdir(), 'shuttle-timeout-'))
  const before = process.env.PATH ?? ''

  writeFileSync(join(dir, 'timeout'), TIMEOUT, { mode: 0o755 })
  process.env.PATH = `${dir}${delimiter}${before}`

  return () => {
    process.env.PATH = before
  }
}
