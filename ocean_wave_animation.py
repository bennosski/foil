import argparse
from pathlib import Path

import numpy as np


def jonswap_spectrum(
    f: np.ndarray,
    h_s: float = 1.8,
    t_p: float = 4.0,
    gamma: float = 3.3,
    g_val: float = 9.81,
) -> np.ndarray:
    """JONSWAP variance density spectrum S(f) [m^2 / Hz], normalized to H_s."""
    f_p = 1.0 / t_p
    sigma = np.where(f <= f_p, 0.07, 0.09)
    r = np.exp(-0.5 * ((f - f_p) / (sigma * f_p)) ** 2)

    base = (
        (g_val**2)
        * ((2.0 * np.pi) ** -4)
        * (f**-5)
        * np.exp(-1.25 * ((f_p / f) ** 4))
    )
    s_raw = base * (gamma**r)

    m0_target = (h_s / 4.0) ** 2
    df_local = np.gradient(f)
    m0_raw = np.sum(s_raw * df_local)
    return s_raw * (m0_target / m0_raw)


rng = np.random.default_rng(42)

h_s = 1.8
t_p = 4.0
gamma = 1.0
g = 9.81
xmax = 20.0

x = np.linspace(0.0, xmax, 2048, endpoint=False)

f_p = 1.0 / t_p
freqs = np.linspace(0.6 * f_p, 2.0 * f_p, 128)
df = freqs[1] - freqs[0]
omega = 2.0 * np.pi * freqs
k = (omega**2) / g

S_f = jonswap_spectrum(freqs, h_s=h_s, t_p=t_p, gamma=gamma, g_val=g)
amp = np.sqrt(2.0 * S_f * df)

phases = rng.uniform(0.0, 2.0 * np.pi, size=freqs.size)


def elevation(t: float) -> np.ndarray:
    arg = k[:, None] * x[None, :] - omega[:, None] * t + phases[:, None]
    return np.sum(amp[:, None] * np.cos(arg), axis=0)


def main() -> None:
    parser = argparse.ArgumentParser(description="Animate a deep-water ocean swell.")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=Path(__file__).with_suffix(".gif"),
        help="GIF output path (default: next to this script)",
    )
    parser.add_argument(
        "--show",
        action="store_true",
        help="Also open the animation in a Matplotlib window",
    )
    parser.add_argument(
        "--duration",
        type=float,
        default=30.0,
        help="Simulated time span in seconds (default: 30.0)",
    )
    parser.add_argument(
        "--fps",
        type=float,
        default=4.0,
        help="GIF frames per second (default: 4.0 -> 120 frames / 30 s = 1x real-time)",
    )
    args = parser.parse_args()

    import matplotlib

    if not args.show:
        matplotlib.use("Agg")

    import matplotlib.pyplot as plt
    from matplotlib.animation import FuncAnimation, PillowWriter

    frame_count = 120
    times = np.linspace(0.0, args.duration, frame_count)
    elevations = np.stack([elevation(t) for t in times])

    fig, ax = plt.subplots(figsize=(12, 4.5), constrained_layout=True)
    fig.patch.set_facecolor("#f4f8fb")
    ax.set_facecolor("#f4f8fb")
    line, = ax.plot(x, elevations[0], color="#087eaa", linewidth=1.8)
    ax.axhline(0.0, color="#7f9cac", linewidth=0.8, alpha=0.8)
    ax.set(
        xlim=(0.0, xmax),
        xlabel="Distance (m)",
        ylabel="Surface elevation (m)",
        title=f"JONSWAP swell  |  Hs={h_s} m, Tp={t_p} s, gamma={gamma}  |  equal x/y scale",
    )
    ax.set_aspect("equal", adjustable="datalim")
    ax.grid(True, color="#b9cbd4", alpha=0.45, linewidth=0.7)
    time_label = ax.text(
        0.98,
        0.94,
        "",
        transform=ax.transAxes,
        ha="right",
        va="top",
        color="#244656",
    )

    def update(frame: int):
        line.set_ydata(elevations[frame])
        time_label.set_text(f"t = {times[frame]:.1f} s")
        return line, time_label

    animation = FuncAnimation(
        fig,
        update,
        frames=frame_count,
        interval=1000.0 / args.fps,
        blit=True,
    )

    args.output.parent.mkdir(parents=True, exist_ok=True)
    animation.save(args.output, writer=PillowWriter(fps=args.fps), dpi=90)
    print(f"Saved animation to {args.output.resolve()}")

    if args.show:
        plt.show()
    else:
        plt.close(fig)


if __name__ == "__main__":
    main()