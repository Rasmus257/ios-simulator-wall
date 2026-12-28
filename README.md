# ios-simulator-wall

Plays a video across a grid of iOS simulators. Each simulator opens a web page, plays its own slice of the video and records its own screen. The recordings are then lined up and joined into one video.

We used an earlier version of this to play Bad Apple on 24 of them.

## Run it

You need Node 20 or newer, [ffmpeg](https://ffmpeg.org), and a [Run Cloud](https://run.cloud) account with billing set up. The simulators run there, so this works on any computer, not only a Mac.

```bash
npm install
npx runcloud login
node wall.mjs video.mp4
```

This plays the first 15 seconds on 4 simulators and saves `wall.mp4`. It takes about two minutes.

```bash
node wall.mjs video.mp4 --grid 3x2 --start 30 --seconds 20
```

Every phone is a tall 9:19.5 rectangle, so `4x1` fits a widescreen video and `8x3` fits 4:3. The video is cropped to fill the grid. The result is black and white and has no sound.

## Cost

Simulators cost $0.02 a minute each, so the default run costs about $0.15. They are released when the script ends, including when you stop it with Ctrl-C.

Start small. A big grid needs that many free simulators at the same moment, and the script stops if it can't get them all.

## How the recordings line up

The simulators don't start recording at the same time, so the page draws the current frame number as a row of black and white cells along its top edge. `video.mjs` reads that number from every recorded frame, uses it to put the frames in order, and then paints over it.
