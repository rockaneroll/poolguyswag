#!/usr/bin/env node
// poolguyswag (pgs) — thin launcher; all logic lives in src/cli.mjs.
import { main } from '../src/cli.mjs';

// `pgs budget | head` closes the pipe early: that is not an error.
process.stdout.on('error', (error) => {
  if (error?.code === 'EPIPE') process.exit(0);
});

// watch calls exit on q / Ctrl-C, so the process ends even with a probe still in flight.
process.exitCode = await main(process.argv.slice(2), { exit: (code) => process.exit(code) });
