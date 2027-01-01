# Foil / Ocean Lab

A real-time, 2D deep-water swell prototype rendered with WebGPU. The CPU builds a directional JONSWAP spectrum. The GPU evolves it in time, applies a 2D inverse FFT, and displaces a shaded water mesh. No CPU readback is used.

## Run locally

```sh
npm install
npm run dev
```

Open the localhost URL printed by Vite. WebGPU requires a compatible, up-to-date browser and a secure context; localhost qualifies. If the browser has no usable WebGPU adapter, the app displays a specific fallback message instead of silently switching to a different renderer.

Press **Play** to start the game and request fullscreen. If fullscreen is unavailable or denied, the game runs in the browser window instead. You can exit fullscreen using your browser's normal controls.

Create a production build with `npm run build`.

## Deploy to GitHub Pages

The GitHub Actions workflow builds and deploys the game when changes are pushed
to the default `larger_patch` branch. In the repository's **Settings → Pages**,
set **Build and deployment → Source** to **GitHub Actions**. The game will be
available at <https://bennosski.github.io/foil/> after the workflow succeeds.
You can also run the workflow manually from the Actions tab.

Commit all required source files before pushing, including
`src/ocean/oceanAudio.ts`. The production build uses relative asset paths so it
works under the `/foil/` project path. GitHub Pages provides HTTPS, which is
required for WebGPU outside localhost; players also need a compatible browser
and GPU.

Ocean sounds are on by default. If the browser blocks autoplay, click or press a key to start them. Mute or adjust their volume under “Playback & view”; the synthesized ambient sound pauses with the simulation and is not synchronized to individual waves.

## Defaults and domain

- JONSWAP: `Hs = 1.5 m`, `Tp = 4.5 s`, `gamma = 3`.
- Swell direction is fixed at `0°`; directional spread defaults to `24°` and can be set from `10°` to `60°`.
- Deep-water dispersion: `omega = sqrt(g * |k|)`.
- Wave components above 2.0 Hz are excluded before the spectrum is normalized.
- Periodic FFT tile: `L = 40 m`, `N = 512` (select 256 in the controls).
- Visible patch: 80 m × 80 m, extending 40 m to either side and 80 m forward from the camera. Its 640 × 640 mesh has 0.125 m spacing in both directions.
- Camera: first-person view is 1.8 m above the sampled water surface when level and follows the board's motion. Select third-person view to use the trailing camera, which defaults to a fixed height 2.6 m above sea level. In third person, enable “Follow water surface at rider” to follow the surface at the rider's position; the height slider then sets an offset above the water, with 0.25 s smoothing. The default look-down angle is 20° in first person and 15° in third person; each view retains its own setting.

For a 4.5 s swell, the deep-water peak wavelength is about 32 m. A 40 m square tile contains that wavelength. The rendered mesh follows the camera while the shader wraps world coordinates into the periodic FFT tile, so moving beyond a tile boundary continues the same wave pattern seamlessly. The FFT uses `delta-k = 2*pi/L`; this intentionally compact tile has coarse low-wavenumber resolution, so the prototype is tuned for a dominant swell rather than a broad, statistically rich ocean. Increase `L` in the UI when exploring a wider range of long-wave modes; the visible patch remains 80 m × 80 m.

The discrete directional JONSWAP density is converted from frequency/radial wavenumber to the 2D `kx-kz` grid and normalized so its summed variance is `(Hs/4)^2`. Direction spread is a full width at half maximum in degrees, numerically normalized over angle. Because the FFT evolves with a positive time phase, physical wave travel is opposite the spectrum's wavevector direction; at the default `0°`, waves travel toward `+z`. Random initial coefficients use a configurable 32-bit seed (default `0x5eed1232`) so a given setting is repeatable.

## CPU rider-position sample

The rider's visual position is sampled 6 m ahead of the third-person camera's horizontal reference position in world space; changing views does not change the rider position or physics. A deterministic table of the 64 highest-energy traveling components is extracted from the same seeded `h0(k)` coefficients uploaded to the GPU; the default query uses the top 32. This table is rebuilt only when the spectrum/grid or seed changes, while each frame evaluates elevation and its analytic x/z gradient at the rider using a short CPU sum. The physics slope and camera positioning use this same rider-position sample. No GPU readback is used.

“Preserve swell-only” keeps the selected modes’ original amplitudes. “Rescale total energy” (the default) scales those modes so their combined variance matches the realized variance of the full seeded spectrum. The depth argument to `sampleSwellAtPoint` defaults to zero and clamps positive values to the surface.

## Foil-motion prototype

The rider starts 45° to the right of the dominant swell's travel direction at the deep-water peak phase speed, `c = g Tp / (2π)` (about 7.03 m/s for the default 4.5 s period). Hold `A`/`D` or `←`/`→` to roll and turn; tap `Space` for a test-only +0.5 m/s speed impulse, capped at 12 knots. On devices whose primary pointer is touch, hold the left or right side of the ocean to roll and turn and tap the speedometer to pump. Waves can still accelerate the rider beyond the pump limit. The heading offset and speed are shown in the HUD; speed is also shown in knots in a dial with a 20 kt full-scale ring, at the top center in first person and bottom center in third person. The ride statistics panel below the logo is closed by default; expand it to see simulated duration, horizontal distance traveled, average and top speed, and average speed in the wind direction. Downwind speed is signed, so net upwind travel is negative. The 1/60 s fixed-step model advances with the simulation time scale and pauses with playback. If speed drops below 1 kt, the simulation stops and displays a stall alert; one second later a restart prompt appears. Pressing a game key, tapping the ocean on a touch device, or clicking Play after that delay resets rider motion, ride statistics, and simulation time while preserving the selected settings.

At each step, the slope is the analytic CPU gradient at the rider's visual position, projected onto the heading. The model uses `L = m g cos(theta)`, parasitic drag from `q = 0.5 rho v²`, induced drag from `qEff = 0.5 rho max(v, minSpeed)²`, and `a = (-m g sin(theta) - D) / m`. Air drag uses `F = -0.5 rhoAir CdA |vRider - vWind| (vRider - vWind)`, with wind aligned to the swell travel direction; its signed component along the rider heading is included in `D`. Thus a following wind can assist the rider. Defaults are `m = 80 kg`, `rho = 1025 kg/m³`, wing area `0.10 m²` (1000 cm²), aspect ratio `10`, Oswald efficiency `0.85`, `Cd0 = 0.01`, minimum induced-drag speed `2 m/s`, wind speed `20 kt`, air density `1.225 kg/m³`, and effective wind drag area `CdA = 0.65 m²` (a reasonable upright-rider estimate). The controls show wing area in cm² and minimum induced-drag speed and wind speed in knots, converting those values to SI units for the physics calculations. A downhill slope in the direction of travel accelerates the rider. The board remains vertically coupled to the sampled swell; this prototype does not integrate rider height, include water-relative flow, or apply curvature/centripetal forces.

The procedural rider and foil use the same rider-position swell sample as the physics. In first person, the camera follows the board's motion and only the board is drawn; its height and orientation remain unchanged, while its visual dimensions are 15% longer and 20% wider. Third person draws the full model 6 m ahead of the trailing camera: an opaque board with rounded sides and pointed ends, a black wetsuit, sideways stance, swept front wing, and rear stabilizer. The rider uses the ocean's sun direction, soft sky fill, and a subtle wetsuit sheen; the yellow board has directional shading and a subtle glossy finish, while the foil retains its flat colors. It pitches with the wave slope along the rider's heading. Steering rolls the system up to 35° at `45°/s * (10 / aspect ratio)^1.5`; releasing the steering input returns it to level at the same rate. At each physics step, yaw rate is `g * tan(roll) / speed`, capped at 1.5 rad/s in either direction, using speed at the start of the step and a 1 kt floor to avoid division by zero near stall. The rider keeps turning while roll returns to zero. Above 5 knots, a lightweight bubble spray trails the foil and grows denser and longer toward 20 knots. Its render pass clears ocean depth and uses its own depth ordering, so the board hides the mast behind it while the submerged foil remains visible over the water. Water shading is independent of the rider and board.

## GPU layout

- `src/ocean/spectrum.ts`: JONSWAP and directional spreading, discrete variance normalization, seeded initial complex coefficients, and the dominant-mode table.
- `src/ocean/swellProbe.ts`: prepared top-M mode selection and zero-readback CPU elevation/gradient sampling.
- `src/physics/foilPhysics.ts`: along-heading gravity, hybrid drag, and fixed-step speed update.
- `src/ocean/shaders/waves.wgsl`: two dispatches per frame. The first evolves the spectrum into elevation, horizontal displacement, slopes, and displacement derivatives, and transforms the rows. The second transforms the columns, normalizes, and packs the fields into half-float textures. Each workgroup transforms one row or column in workgroup memory, so the fields pass through a storage buffer only once per frame instead of after every FFT stage. The five horizontal-displacement fields are skipped while the displacement factor is 0.
- `src/renderer/OceanRenderer.ts` and `src/ocean/shaders/water.wgsl`: dense center mesh with coarser lateral strips, displaced surface, FFT-derived normals, Fresnel sky reflection, sun specular, teal absorption tint, restrained crest foam, horizon fade, and debug views.
- `src/ui/controls.ts`: spectrum, domain, camera, playback, and debug controls.

The horizontal orbital displacement factor scales horizontal displacement from 0 to 1 (default 0). Higher values compress the wave shape horizontally and make crests sharper. The Jacobian-derived foam cue helps reveal steepening, but it is not a full breaking-wave or fluid simulation. The packed slope and displacement derivative fields are also available for a future CPU-side dominant-mode approximation; this prototype does not read GPU textures back to the CPU.
