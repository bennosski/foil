# Foil / Ocean Lab

A real-time, 2D deep-water swell prototype rendered with WebGPU. The GPU computes a directional JONSWAP spectrum, evolves it in time, applies a radix-2 2D inverse FFT, and displaces a shaded water mesh. No CPU readback is used.

## Run locally

```sh
npm install
npm run dev
```

Open the localhost URL printed by Vite. WebGPU requires a compatible, up-to-date browser and a secure context; localhost qualifies. If the browser has no usable WebGPU adapter, the app displays a specific fallback message instead of silently switching to a different renderer.

Create a production build with `npm run build`.

## Defaults and domain

- JONSWAP: `Hs = 1.5 m`, `Tp = 4 s`, `gamma = 3`.
- Directional spread: `20°`; swell direction defaults straight ahead.
- Deep-water dispersion: `omega = sqrt(g * |k|)`.
- Periodic FFT tile: `L = 40 m`, `N = 256` (select 512 in the controls).
- Visible patch: 40 m × 40 m, extending 20 m to either side and 40 m forward from the camera. It samples one full 40 m period in each horizontal direction.
- Camera: starts 2 m above mean water, looking forward at a 15° downward pitch. Use ↑/↓ to move forward/backward and ←/→ to move laterally at 8 m/s.

For a 4 s swell, the deep-water peak wavelength is about 25 m. A 40 m square tile contains that wavelength and the view patch spans one full period in each horizontal direction. The rendered mesh follows the camera while the shader wraps world coordinates into the periodic FFT tile, so moving beyond a tile boundary continues the same wave pattern seamlessly. The FFT uses `delta-k = 2*pi/L`; this intentionally compact tile has coarse low-wavenumber resolution, so the prototype is tuned for a dominant swell rather than a broad, statistically rich ocean. Increase `L` in the UI when exploring a wider range of long-wave modes; the view patch remains 40 m × 40 m.

The discrete directional JONSWAP density is converted from frequency/radial wavenumber to the 2D `kx-kz` grid and normalized so its summed variance is `(Hs/4)^2`. Direction spread is a full width at half maximum in degrees, numerically normalized over angle. The direction control is relative to straight ahead (`0°` points toward `-z`). Random initial coefficients use a fixed seed so a given setting is repeatable.

## GPU layout

- `src/ocean/spectrum.ts`: JONSWAP and directional spreading, discrete variance normalization, initial complex coefficients.
- `src/ocean/shaders/evolve.wgsl`: time evolution plus elevation, horizontal displacement, slopes, and displacement derivatives.
- `src/ocean/shaders/fft.wgsl`: radix-2 inverse FFT butterflies, bit-reversed input, horizontal then vertical passes.
- `src/ocean/shaders/pack.wgsl`: inverse-transform normalization and packing to half-float field textures.
- `src/renderer/OceanRenderer.ts` and `src/ocean/shaders/water.wgsl`: displaced mesh, FFT-derived normals, Fresnel sky reflection, sun specular, teal absorption tint, restrained crest foam, horizon fade, and debug views.
- `src/ui/controls.ts`: spectrum, domain, camera, playback, and debug controls.

Horizontal orbital displacement is scaled by the chop control. The default is deliberately conservative; the Jacobian-derived foam cue helps reveal steepening, but it is not a full breaking-wave or fluid simulation. The packed slope and displacement derivative fields are also available for a future CPU-side dominant-mode approximation; this prototype does not read GPU textures back to the CPU.
