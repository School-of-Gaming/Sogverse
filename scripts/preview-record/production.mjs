/**
 * Serve a production build of a commit, to record from, without touching any
 * dev server.
 *
 *   node scripts/preview-record/production.mjs --ref <branch|sha> --port 3051 [--env <.env.local>]
 *   node scripts/preview-record/production.mjs --clean
 *
 * **Why production.** A dev server renders slowly enough to show on camera: a
 * filter tap took about 280 ms to repaint in dev and 56 ms in a production
 * build, and the first visit to each route compiles it mid-take.
 *
 * **Why a copy.** `next build` writes the same `.next` the checkout's dev
 * server is serving from, and corrupts it. So the commit's tree is written into
 * a directory of its own under this checkout's
 * `.claude/worktrees/` — gitignored, outside lint and type-check, and nested in
 * the main checkout, so it resolves `node_modules` upward and needs no
 * install. It is the commit, not the working tree: commit what you want seen.
 * Like any nested checkout it sees the main checkout's `packages/sog-ui`, not
 * the commit's.
 *
 * A copy whose build finished is reused for the same commit. Remove copies
 * with `--clean`, which deletes through `cmd /c rmdir`, because a build leaves
 * junctions into `node_modules` under `.next` and a delete that follows one
 * empties the real package.
 */
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { REPO_ROOT } from "../preview-export/browser.mjs";

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const COPIES = path.join(REPO_ROOT, ".claude", "worktrees");
const PREFIX = "record-production-";
const git = (...args) => execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();

if (process.argv.includes("--clean")) {
  const copies = existsSync(COPIES) ? readdirSync(COPIES).filter((d) => d.startsWith(PREFIX)) : [];
  for (const dir of copies) {
    execFileSync("cmd", ["/c", "rmdir", "/s", "/q", path.join(COPIES, dir)]);
    console.log(`removed ${dir}`);
  }
  if (copies.length === 0) console.log("no production copies to remove");
  process.exit(0);
}

const ref = arg("ref");
const port = Number(arg("port"));
if (!ref || !Number.isInteger(port)) fail("Pass --ref <branch|sha> and --port <n>, or --clean.");
let sha;
try {
  sha = git("rev-parse", "--verify", `${ref}^{commit}`);
} catch {
  fail(`${ref} is not a commit in this repository.`);
}
const envFile = path.resolve(arg("env") ?? path.join(REPO_ROOT, ".env.local"));
if (!existsSync(envFile)) fail(`No env file at ${envFile}; pass --env <the serving checkout's .env.local>.`);

const inUse = await new Promise((resolve) => {
  const socket = net.connect({ port, host: "127.0.0.1" }, () => {
    socket.destroy();
    resolve(true);
  });
  socket.on("error", () => resolve(false));
});
if (inUse) fail(`Port ${port} is taken; pick a free one.`);

const dir = path.join(COPIES, `${PREFIX}${sha.slice(0, 10)}`);
// Resolved from inside the copy, so it finds the `next` the copy will run with.
const nextBin = createRequire(path.join(dir, "package.json")).resolve("next/dist/bin/next");
const next = (args, options) =>
  spawn(process.execPath, [nextBin, ...args], { cwd: dir, stdio: "inherit", ...options });
const finished = (child) => new Promise((resolve) => child.on("exit", resolve));

console.error(`[production] ${ref} (${sha.slice(0, 10)}) in ${dir}, env from ${envFile}`);
if (!existsSync(path.join(dir, ".next", "BUILD_ID"))) {
  if (existsSync(dir)) execFileSync("cmd", ["/c", "rmdir", "/s", "/q", dir]);
  mkdirSync(dir, { recursive: true });
  // The commit's tree through an index of its own: the checkout's index, and
  // its working tree, are left exactly as they are.
  const index = path.join(dir, ".record-index");
  const env = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync("git", ["read-tree", sha], { cwd: REPO_ROOT, env });
  execFileSync("git", ["checkout-index", "-a", "-f", `--prefix=${dir.replace(/\\/g, "/")}/`], { cwd: REPO_ROOT, env });
  rmSync(index);
  copyFileSync(envFile, path.join(dir, ".env.local"));
  const code = await finished(next(["build"]));
  if (code !== 0) fail(`next build failed (exit ${code}); the copy is left at ${dir}.`);
} else {
  copyFileSync(envFile, path.join(dir, ".env.local"));
  console.error("[production] reusing the build already made for this commit");
}
console.error(`[production] serving http://localhost:${port} — stop it with a tree kill of the process on that port`);
process.exit(await finished(next(["start", "-p", String(port)])));
