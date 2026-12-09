# Air DJ

A two-deck DJ mixer you play with your hands. Your webcam tracks both hands. Your left hand runs Deck A and your right hand runs Deck B. Choose a control by holding up fingers, pinch to grab it, and twist or move to change it.

**Live:** https://amuad06.github.io/air-dj/

![Air DJ: two decks synced at 122 BPM, with scrolling three-band waveforms and beat grids](docs/screenshot.png)

Video and audio are processed on your device and are never uploaded.

## Playing

1. Open the site in a recent Chrome, Edge, Safari or Firefox and press **Start**. Allow camera access when asked. The two demo tracks load unless you untick **Use demo tracks**.
2. Sit back so both hands and your upper body are in view. A short tutorial teaches the basics: open palm, finger count, pinch and twist, pinch fader, and flip to play. Skip it any time. It also offers the advanced gestures, which you can replay from Settings.
3. Press **G** any time for the gesture guide.
4. No camera? Choose **Use keyboard and mouse only**. Every control has a button, and almost every control has a key.

### Your own songs (MP3, WAV, M4A, MP4 and more)

Open **Load** in the top bar:

- **Two songs, one per deck** asks for two files. The first goes to Deck A and the second to Deck B.
- **File to Deck A / B** loads a single file.
- You can also drop files on the page. Drop one file on a deck to load it there, or two anywhere to fill both decks.

Any format your browser can decode works, including the audio track of **MP4, MOV and WebM videos**. Titles like `Artist - Song (Official Video).mp4` are cleaned up to *Song* by *Artist*. The tempo and beat grid are detected automatically, between 70 and 180 BPM. If the grid is off, fix it in **Settings → Beat grid**, or tap the tempo with **T** or four claps.

## Gestures

The ring around each hand shows the deck's current control. Gestures that need a hold show it filling up.

| Gesture | How | What it does |
| --- | --- | --- |
| Open palm | Palm to the camera, fingers relaxed | Resting pose. Nothing happens. |
| Finger count | Palm to the camera, hold up 1 to 5 fingers and keep still | Chooses the control: 1 volume, 2 filter, 3 EQ, 4 echo, 5 reverb or flanger |
| Pinch and twist | Pinch thumb and index, twist your wrist | Turns the chosen knob. Let go to leave it there, then pinch again to keep going. |
| Pinch fader | Pinch, move your hand up or down | Volume (1). For EQ (3), twist to pick low, mid or high, then move up or down to set its level. |
| Spread | While pinching on echo or reverb, fan your other fingers | Effect wet mix. Twist to change the effect's time or size. |
| Flip | Show the back of your hand and hold | Play or pause that deck, on the beat |
| Loop roll | Pinch thumb and middle finger and hold | Repeats a short slice while held. Raise your hand for shorter rolls. Letting go returns in time. |
| Loop | Pinch thumb and ring finger | Sets a loop on the beat. Do it again to exit. While looping, swipe up to double or down to halve. |
| Sync | Pinch thumb and pinky | Matches tempo and beats to the other deck |
| Fist | Make a fist and hold | Jumps to the cue point and stops. Keep the fist a moment longer, then open your hand to play from the cue. |
| Thumbs up | Hold | Sets the next empty hot cue on the current beat |
| Thumbs down | Hold | Exits the loop and turns off every effect on that deck |
| Tilt | Open palm, tip your fingers toward or away from the camera | Nudges the tempo up or down, like pushing a record |
| Swipe | Open palm, quick sideways swipe | Beat jump back (toward your body) or forward, by the loop size |
| Circle | Draw circles with your index finger | Jog: scrubs when stopped, nudges when playing |
| Point and push | Point, move your hand toward or away from the camera | Zooms that deck's waveform |
| Point and hold | Point at any button and hold still | Presses it |
| Wave | Wave an open hand side to side | Closes the top panel, toast or tutorial step |
| **Both hands:** pinch and move sideways | Pinch on both hands | Crossfader |
| **Both hands:** palms facing each other | Side-on hands, bring them closer | Master filter sweep. Releases when you let go. |
| **Both hands:** push toward the camera | Both open palms, quickly | Drop: echo-out and filter sweep on the master |
| **Both hands:** clap | Four claps in time | Taps a tempo for the deck you last used, then offers to apply it |
| **Both hands:** two fists | Hold | Panic: stops both decks and resets effects |

Two-hand gestures take priority and pause the one-hand gestures while they run. Any gesture can be turned off in **Settings → Gestures**.

## Keyboard

| Deck A | Deck B | Action |
| --- | --- | --- |
| Q | P | Play / pause |
| W | O | Cue |
| E | I | Sync |
| A | L | Loop on / off |
| S / F | K / J | Halve / double loop |
| Z / X | N / M | Beat jump back / forward |
| C | . | Echo on / off |
| V | / | Reverb or flanger on / off |
| 5 (hold) | 6 (hold) | Loop roll |
| − / = (hold) | ; / ' (hold) | Nudge slower / faster |
| 1 to 4 | 7 to 0 | Hot cues (Shift clears) |
| [ | ] | Load a file |

| Key | Action |
| --- | --- |
| ← / → | Crossfader |
| ↓ (hold) | Master filter |
| B | Drop |
| T | Tap tempo |
| Backspace | Panic |
| R | Record the mix (downloads when you stop) |
| U | Quantize on / off |
| Y | Key lock on / off |
| G | Gesture guide |
| , | Settings |
| D | Debug readout (FPS, inference time, live gesture features) |
| Esc | Close the top panel |

## How the recognizer works

The pipeline runs once per camera frame.

1. **Tracking** (`src/tracker.ts`). MediaPipe HandLandmarker finds up to two hands: 21 landmarks each, in image and world space. Hands are told apart by position: with two in view, the one further left on screen is your left hand. A single hand keeps its identity from frame to frame.
2. **Features** (`src/gestures/features.ts`). Each hand is smoothed with a One Euro filter, then measured.
   - Distances are in *hand sizes* (wrist to middle-finger base, in 3D), so thresholds hold at any distance from the camera.
   - Measured per hand: palm normal and facing, wrist roll and tilt, per-finger extension with hysteresis, pinch strength per finger (a curled finger can't pinch), finger spread, velocity, swipe and wave strokes, and a circle tracker.
3. **Recognizer** (`src/gestures/recognizer.ts`). A small state machine per hand: idle → selecting → clutched → releasing.
   - Discrete poses must be held: finger count, flip, fist and thumbs. Each hold is shown as a filling ring.
   - Pinches act as a *clutch*. Grabbing doesn't jump the value, since the control changes only by how far you move after the pinch. Let go, reposition and grab again, like turning a real knob in several twists.
   - A single-hand clutch waits briefly so a two-hand pose can claim it first.
4. **Two hands** (`src/gestures/twoHand.ts`). Crossfader, master filter, drop, clap and panic. While one of these is live, the one-hand recognizers are paused.
5. **Mapping** (`src/mapping.ts`). Turns events into mixer actions (`src/actions.ts`), the same actions the buttons and keys use, and builds the on-screen hand HUDs.

Audio runs on Web Audio. Each deck goes through gain, then SoundTouch for key lock, then a 3-band EQ with kills, a DJ filter, then echo, reverb and flanger, then volume and the crossfader. The master bus has a filter, a compressor and a limiter. Play, cues, loops, jumps and rolls are scheduled on the audio clock and land on the next beat when Quantize is on.

## Tuning

Every gesture threshold lives in **`src/gestures/config.ts`** (`GESTURES`), with units and a comment on each value. The ones most worth adjusting:

| If… | Adjust |
| --- | --- |
| Pinches fire too easily, or won't engage | `pinch.enter` / `pinch.exit`, `pinch.closed` / `pinch.open`, `pinch.minReach`, `pinch.margin` |
| Flip misfires, or won't trigger | `orientation.facingEnter` / `facingExit`, `holds.flip` |
| Finger counts are off by one | `fingers.extendEnter` / `extendExit`, `fingers.thumbEnter` / `thumbExit` |
| Thumbs up/down missed | `fingers.thumbVerticalDeg`, `fingers.thumbEnter` |
| Knob too fast or slow | `knob.degreesForFull`, `knob.faderTravel` |
| Nudge triggers while resting | `tilt.start` / `tilt.full` / `tilt.exit` |
| Swipes missed, or firing during waves | `swipe.speed`, `swipe.distance`, `wave.reversals`, `wave.speed` |
| Jog hard to start | `circle.engageDeg`, `circle.minRadius` |
| Claps, drops or master filter | `twoHand.clapSpeed` / `clapDistance`, `twoHand.dropRate`, `twoHand.filterClosed` / `filterOpen` |
| Jittery or laggy hands | `smoothing.minCutoff` / `smoothing.beta` |

Users can also change gesture sensitivity, every hold time and swap hands in Settings. Press **D** to see the live feature values while you tune.

## Development

```sh
npm install
npm run dev      # http://localhost:5173/air-dj/
npm run build    # type-check and build to dist/
npm run tracks   # regenerate the demo tracks (macOS, uses afconvert)
```

Pushing to `main` deploys to GitHub Pages through `.github/workflows/deploy.yml`. In the repo's **Settings → Pages**, set the source to **GitHub Actions**.

## Credits and licenses

- **Demo tracks.** "Glass Hours" (122 BPM house) and "Low Orbit" (124 BPM techno) are synthesized from code by `scripts/gen-demo-tracks.mjs`. They are released under **CC0 1.0**.
- **Hand tracking.** [MediaPipe](https://github.com/google-ai-edge/mediapipe) Tasks Vision and the HandLandmarker model, **Apache 2.0**.
- **Key lock.** [SoundTouchJS audio worklet](https://github.com/cutterbl/SoundTouchJS), **MPL 2.0**.
- **Icons.** [Lucide](https://lucide.dev), **ISC**.
- **Font.** [Inter](https://rsms.me/inter/), **SIL OFL 1.1**.
