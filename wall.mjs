#!/usr/bin/env node
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { joinRecordings, sliceVideo } from "./video.mjs";

const USAGE = `Usage: node wall.mjs <video> [options]

  --grid <columns>x<rows>  phones across and down (default 4x1)
  --start <seconds>        where in the video to start (default 0)
  --seconds <seconds>      how much of it to play, up to 60 (default 15)
  --output <file>          where to save the result (default wall.mp4)`;

const RUNCLOUD = fileURLToPath(new URL("node_modules/.bin/runcloud", import.meta.url));
const PHONE_PAGE = fileURLToPath(new URL("phone.html", import.meta.url));
const PORT = 3000;
const RUN = `wall-${randomBytes(4).toString("hex")}`;

const phones = [];
let sandbox;
let workDir;
let released = false;

async function runcloud(...args) {
  const { stdout } = await promisify(execFile)(RUNCLOUD, args, { timeout: 120_000 });
  return stdout;
}

async function runcloudJson(...args) {
  return JSON.parse(await runcloud(...args, "--json"));
}

/** For calls that are safe to repeat. */
async function retry(call, attempts = 4) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (attempt === attempts) throw error;
      await sleep(1000 * attempt);
    }
  }
}

function readOptions() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      grid: { type: "string", default: "4x1" },
      start: { type: "string", default: "0" },
      seconds: { type: "string", default: "15" },
      output: { type: "string", default: "wall.mp4" },
    },
  });
  const [, columns, rows] = values.grid.match(/^([1-9]\d?)x([1-9]\d?)$/) ?? [];
  const start = Number(values.start);
  const seconds = Number(values.seconds);
  if (positionals.length !== 1 || !columns || !(start >= 0) || !(seconds > 0 && seconds <= 60)) {
    console.error(USAGE);
    process.exit(2);
  }
  return {
    video: positionals[0],
    columns: Number(columns),
    rows: Number(rows),
    start,
    seconds,
    output: values.output,
  };
}

/** Puts the page and the slices on a sandbox the phones can reach. */
async function serve(slices) {
  sandbox = await runcloudJson(
    "sandbox", "create",
    "--name", RUN,
    "--expose", String(PORT),
    "--timeout", "1800",
  );
  const files = [[PHONE_PAGE, "index.html"]];
  for (const [i, slice] of slices.entries()) {
    const file = join(workDir, `${i}.gz`);
    await writeFile(file, slice);
    files.push([file, `${i}.gz`]);
  }
  await runcloud("sandbox", "exec", sandbox.id, "mkdir -p /tmp/wall");
  await Promise.all(files.map(([from, to]) =>
    retry(() => runcloud("sandbox", "cp", sandbox.id, from, `:/tmp/wall/${to}`)),
  ));
  await runcloud(
    "sandbox", "exec", sandbox.id,
    `nohup python3 -m http.server ${PORT} -d /tmp/wall >/dev/null 2>&1 </dev/null &`,
  );
  return sandbox.box.url;
}

async function startPhones(count) {
  const results = await Promise.allSettled(Array.from({ length: count }, async (_, i) => {
    const { id } = await runcloudJson(
      "ios", "create",
      "--display-name", `${RUN}-${i}`,
      "--inactivity-timeout", "5m",
      "--hard-timeout", "15m",
    );
    phones[i] = id;
  }));
  const failed = results.find(({ status }) => status === "rejected");
  if (failed) throw failed.reason;
}

function findNode(nodes, matches) {
  for (const node of nodes) {
    const found = matches(node) ? node : findNode(node.children ?? [], matches);
    if (found) return found;
  }
}

async function tapNode(id, { bounds }, screen) {
  const x = (bounds.x + bounds.width / 2) / screen.width;
  const y = (bounds.y + bounds.height / 2) / screen.height;
  // While it is still sliding in it can be reported off screen. The next look finds it.
  const onScreen = x >= 0 && x <= 1 && y >= 0 && y <= 1;
  if (!onScreen) return;
  await retry(() => runcloud("ios", "tap", id, x.toFixed(3), y.toFixed(3)));
}

/** Opens the page and waits until it plays with nothing on top of it. */
async function openPage(id, url) {
  await retry(() => runcloud("ios", "open-url", url, "--id", id));
  for (let clear = 0, tries = 0; clear < 2; tries++) {
    if (tries === 40) throw new Error(`Simulator ${id} did not show the page`);
    await sleep(2000);
    const { roots } = await retry(() => runcloudJson("ios", "accessibility-tree", id));
    const playing = findNode(roots, ({ label }) => label === "playing");
    // Safari shows a tip about its menu on first launch.
    const tip = findNode(roots, ({ identifier }) => identifier === "xmark.circle.fill");
    if (tip) await tapNode(id, tip, roots[0].bounds);
    clear = playing && !tip ? clear + 1 : 0;
  }
}

async function record(seconds) {
  const recordings = await Promise.all(phones.map((id, i) =>
    retry(() => runcloudJson("ios", "recording", "start", id, "--idempotency-key", `${RUN}-${i}`)),
  ));
  // A few extra seconds so every phone gets through the whole loop.
  await sleep((seconds + 5) * 1000);
  return Promise.all(phones.map(async (id, i) => {
    const file = join(workDir, `${i}.mp4`);
    const recording = recordings[i].id;
    await retry(() => runcloud("ios", "recording", "stop", id, recording));
    await retry(() => runcloud("ios", "recording", "download", id, recording, "--output", file), 8);
    return file;
  }));
}

async function release() {
  // Listed by name, so a simulator that was still starting is released too.
  const sessions = await retry(() => runcloudJson("ios", "list")).catch(() => []);
  const ids = new Set(phones.filter(Boolean));
  for (const { id, displayName } of sessions) {
    if (displayName?.startsWith(RUN)) ids.add(id);
  }
  const releases = [...ids].map((id) => retry(() => runcloud("ios", "delete", id)));
  if (sandbox) releases.push(retry(() => runcloud("sandbox", "rm", sandbox.id)));
  const results = await Promise.allSettled(releases);
  if (results.some(({ status }) => status === "rejected")) {
    console.error("Could not release everything. Check https://run.cloud for running sessions.");
  }
  released = true;
}

async function cleanUp() {
  if (!released) await release();
  if (workDir) await rm(workDir, { recursive: true, force: true });
}

/** What the simulators were billed for. The bill is complete once it has an end time. */
async function readBill() {
  const bills = await Promise.all(phones.map((id) => retry(async () => {
    const { metering } = await runcloudJson("ios", "get", id);
    if (!metering?.endedAt) throw new Error("The bill is not ready yet");
    return metering;
  })));
  const seconds = bills.reduce((sum, bill) => sum + bill.billedSeconds, 0);
  const dollars = bills.reduce((sum, bill) => sum + Number(bill.totalUsd), 0);
  return `${(seconds / 60).toFixed(1)} simulator minutes, $${dollars.toFixed(2)}`;
}

async function main() {
  const { video, columns, rows, start, seconds, output } = readOptions();
  const count = columns * rows;
  workDir = await mkdtemp(join(tmpdir(), "wall-"));

  console.log(`Cutting ${video} into ${count} slices`);
  const { slices, frameCount } = await sliceVideo(video, { columns, rows, start, seconds });

  console.log(`Starting ${count} simulators`);
  const started = performance.now();
  const elapsed = () => `${Math.round((performance.now() - started) / 1000)}s`;
  const [url] = await Promise.all([serve(slices), startPhones(count)]);
  await Promise.all(phones.map((id, i) => openPage(id, `${url}/?slice=${i}`)));
  console.log(`All playing after ${elapsed()}`);

  console.log("Recording");
  const files = await record(frameCount / 30);
  await release();
  console.log(`Recorded and released after ${elapsed()}`);

  console.log("Joining the recordings");
  const missed = await joinRecordings(files, { columns, rows, frameCount }, output);
  missed.forEach((frames, i) => {
    if (frames > 0) console.log(`Simulator ${i} missed ${frames} of ${frameCount} frames`);
  });
  console.log(`Saved ${output}`);
  console.log(`Cost: ${await readBill().catch(() => "not available yet")}`);
}

process.once("SIGINT", async () => {
  await cleanUp();
  process.exit(130);
});

try {
  await main();
} catch (error) {
  console.error(String(error.stderr ?? "").trim() || error.message);
  process.exitCode = 1;
} finally {
  await cleanUp();
}
