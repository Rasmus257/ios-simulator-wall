# ios-simulator-wall

Play any video across a wall of iOS simulators, running on [Run Cloud](https://run.cloud).

![Bad Apple playing across 24 iOS simulators in an 8 by 3 grid](images/bad-apple.gif)

Every tile is its own simulator with Safari open, playing one slice of the video. This is Bad Apple on 24 of them, made with an earlier version of this script.

## Quick start

You need Node 20 or newer, [ffmpeg](https://ffmpeg.org) and a [Run Cloud](https://run.cloud) account with billing set up. The simulators run in the cloud, so you don't need a Mac.

```bash
git clone https://github.com/Rasmus257/ios-simulator-wall
cd ios-simulator-wall
npm install
npx runcloud login
node wall.mjs video.mp4
```

About two minutes later you have `wall.mp4`: the first 15 seconds of your video on 4 simulators, in black and white and without sound.

## Options

```bash
node wall.mjs video.mp4 --grid 3x2 --start 30 --seconds 20
```

| Option | Default | |
| --- | --- | --- |
| `--grid` | `4x1` | Simulators across and down. `4x1` fits a widescreen video, `8x3` fits 4:3. |
| `--start` | `0` | Where in the video to start, in seconds. |
| `--seconds` | `15` | How much of the video to play, up to 60. |
| `--output` | `wall.mp4` | Where to save the result. |

The video is cropped to fill the grid.

## How it works

1. ffmpeg cuts the video into one slice per simulator.
2. Each simulator opens [a web page](phone.html) that plays its slice on a loop, and records its own screen.
3. [video.mjs](video.mjs) lines the recordings up and joins them into one video.

Lining them up is the hard part, because the simulators are rarely on the same frame at the same time. So the page draws the current frame number along its top edge, as a row of black and white cells:

![Three raw recordings, each with a different pattern of black and white cells under the status bar](images/markers.png)

These are three raw recordings at the same moment. They are on frames 270, 265 and 264. The script reads that number from every recorded frame, puts the frames in order, and paints over the cells.

## Time and cost

| | Bad Apple, 24 simulators | Default, 4 simulators |
| --- | --- | --- |
| Length of the video | 30s | 15s |
| Simulators started and ready to record | 2m 45s | 1m 16s |
| Recorded and released | 3m 56s | 1m 45s |
| Billed time per simulator | 3.7 minutes | 1.6 minutes |
| Cost | $1.78 | $0.13 |

Times count from the first simulator starting. In the big run, two simulators had to wait for a free slot, and two tiles were recorded again afterwards for another $0.08.

A simulator costs $0.02 a minute. Each one is billed from start to release, so most of this is getting ready, not recording. The script prints the times and the total cost after every run, and releases everything when it ends, also when you stop it with Ctrl-C.

Start small. A big grid needs that many free simulators at once, and the script stops if it can't get them all.

## Credits

The simulators, the screen recordings and the sandbox that serves the page all run on [Run Cloud](https://run.cloud).

The clip in the demo is from the [Bad Apple!! shadow art video](https://www.youtube.com/watch?v=FtutLA63Cp8). It isn't part of this project or its license.
