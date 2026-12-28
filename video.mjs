import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";

const FPS = 30;
const SLICE = { width: 90, height: 195 };
const SCREEN = { width: 390, height: 844 };
const MARKER_CELLS = 16;
const GAP = 4;
const MAX_WIDTH = 1920;

async function decode(file, filter, { input = [], output = [] } = {}) {
  const args = [
    "-loglevel", "error",
    ...input,
    "-i", file,
    ...output,
    "-vf", `${filter},format=gray`,
    "-fps_mode", "passthrough",
    "-f", "rawvideo", "-",
  ];
  const { stdout } = await promisify(execFile)("ffmpeg", args, {
    encoding: "buffer",
    maxBuffer: 2 ** 31,
  });
  return stdout;
}

/** Cuts the video into one gzipped strip of raw grayscale frames per phone. */
export async function sliceVideo(file, { columns, rows, start, seconds }) {
  const width = columns * SLICE.width;
  const height = rows * SLICE.height;
  const slices = [];
  for (let i = 0; i < columns * rows; i++) {
    const x = (i % columns) * SLICE.width;
    const y = Math.floor(i / columns) * SLICE.height;
    const filter = [
      `fps=${FPS}`,
      `scale=${width}:${height}:force_original_aspect_ratio=increase`,
      `crop=${width}:${height}`,
      `crop=${SLICE.width}:${SLICE.height}:${x}:${y}`,
    ].join(",");
    slices.push(await decode(file, filter, {
      input: ["-ss", String(start)],
      output: ["-t", String(seconds)],
    }));
  }
  const frameCount = slices[0].length / (SLICE.width * SLICE.height);
  return { frameCount, slices: slices.map((slice) => gzipSync(slice)) };
}

/** Reads the frame number phone.html drew at this row, or -1 if there is none. */
function readMarker(image, row, width) {
  let bits = 0;
  for (let i = 0; i < MARKER_CELLS; i++) {
    const x = Math.floor(((i + 0.5) * width) / MARKER_CELLS);
    if (image[row * width + x] > 127) bits |= 1 << i;
  }
  const frame = (bits >> 1) & 0xfff;
  const check = (bits >> 13) & 3;
  const valid = bits & 1 && !(bits >> 15) && check === ((frame ^ (frame >> 5)) & 3);
  return valid ? frame : -1;
}

/** Returns one image per video frame, and how many frames the recording missed. */
async function alignRecording(file, frameCount, { width, height }) {
  const raw = await decode(file, `scale=${width}:${height}:flags=area`);
  const images = [];
  for (let at = 0; at < raw.length; at += width * height) {
    images.push(raw.subarray(at, at + width * height));
  }

  const top = Math.round((47 / SCREEN.height) * height);
  const bottom = Math.round((61 / SCREEN.height) * height);
  const row = Math.round((top + bottom) / 2);
  const byFrame = new Map();
  for (const image of images) {
    const frame = readMarker(image, row, width);
    if (frame >= 0 && frame < frameCount) byFrame.set(frame, image);
    image.fill(0, (top - 1) * width, (bottom + 1) * width);
  }
  if (byFrame.size === 0) throw new Error(`No frame markers found in ${file}`);

  const aligned = [];
  let last = byFrame.get(Math.max(...byFrame.keys()));
  for (let frame = 0; frame < frameCount; frame++) {
    last = byFrame.get(frame) ?? last;
    aligned.push(last);
  }
  return { images: aligned, missed: frameCount - byFrame.size };
}

/** Lines the recordings up by frame number and tiles them into one video. */
export async function joinRecordings(files, { columns, rows, frameCount }, output) {
  const phoneWidth = Math.min(360, Math.floor((MAX_WIDTH - GAP) / columns) - GAP) & ~1;
  const phone = {
    width: phoneWidth,
    height: Math.round((phoneWidth * SCREEN.height) / SCREEN.width) & ~1,
  };
  const width = columns * (phone.width + GAP) + GAP;
  const height = rows * (phone.height + GAP) + GAP;

  const phones = [];
  for (const file of files) phones.push(await alignRecording(file, frameCount, phone));

  const ffmpeg = spawn("ffmpeg", [
    "-loglevel", "error", "-y",
    "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${width}x${height}`, "-r", String(FPS),
    "-i", "-",
    "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    output,
  ], { stdio: ["pipe", "inherit", "inherit"] });
  const closed = once(ffmpeg, "close");

  for (let frame = 0; frame < frameCount; frame++) {
    const canvas = Buffer.alloc(width * height);
    phones.forEach(({ images }, i) => {
      const left = GAP + (i % columns) * (phone.width + GAP);
      const top = GAP + Math.floor(i / columns) * (phone.height + GAP);
      for (let y = 0; y < phone.height; y++) {
        const from = y * phone.width;
        images[frame].copy(canvas, (top + y) * width + left, from, from + phone.width);
      }
    });
    if (!ffmpeg.stdin.write(canvas)) await once(ffmpeg.stdin, "drain");
  }
  ffmpeg.stdin.end();

  const [code] = await closed;
  if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);
  return phones.map(({ missed }) => missed);
}
