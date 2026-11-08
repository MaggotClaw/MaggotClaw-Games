// npm run desktop:build -> tauri build, with the build machine's own folders taken out of the program.
//
// Rust writes the full path of every library file into the .exe (for crash messages), so a plain build
// carries C:\Users\<name>\.cargo\... and the release tool's private-data scan fails it. rustc's
// --remap-path-prefix rewrites those paths to /cargo and /rustup. The folders are worked out here, when the
// build runs, so no one's user folder is written into the source. (Cargo's trim-paths would do this too,
// but it still needs nightly Rust.)
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const cargoHome = process.env.CARGO_HOME || path.join(os.homedir(), '.cargo');
const rustupHome = process.env.RUSTUP_HOME || path.join(os.homedir(), '.rustup');

// CARGO_ENCODED_RUSTFLAGS (separated by \x1f) keeps folders with spaces in one piece, and wins over RUSTFLAGS.
const flags = [];
if (process.env.CARGO_ENCODED_RUSTFLAGS) flags.push(...process.env.CARGO_ENCODED_RUSTFLAGS.split('\x1f'));
else if (process.env.RUSTFLAGS) flags.push(...process.env.RUSTFLAGS.trim().split(/\s+/));
flags.push(`--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${rustupHome}=/rustup`);

const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.filter(Boolean).join('\x1f') };
delete env.RUSTFLAGS;

const r = spawnSync('npx', ['tauri', 'build', ...process.argv.slice(2)], { stdio: 'inherit', shell: true, env });
process.exit(r.status ?? 1);
