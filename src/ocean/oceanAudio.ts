export class OceanAudio {
  private context?: AudioContext;
  private output?: GainNode;
  private enabled = false;
  private enableRequest = 0;
  private playing = true;
  private volume = 0.3;

  async setEnabled(enabled: boolean): Promise<void> {
    const request = ++this.enableRequest;
    if (!enabled) {
      this.enabled = false;
      this.updateVolume();
      return;
    }

    if (!this.context) this.createSoundscape();
    const context = this.context;
    if (!context) throw new Error("Could not initialize ocean audio.");
    if (context.state === "suspended") await context.resume();
    if (context.state !== "running") throw new Error("The audio device could not start.");
    if (request !== this.enableRequest) return;
    this.enabled = true;
    this.updateVolume();
  }

  setPlaying(playing: boolean): void {
    this.playing = playing;
    this.updateVolume();
  }

  setVolume(volume: number): void {
    this.volume = volume;
    this.updateVolume();
  }

  private createSoundscape(): void {
    const context = new AudioContext();
    const output = context.createGain();
    output.gain.value = 0;
    output.connect(context.destination);

    const noise = context.createBuffer(2, context.sampleRate * 8, context.sampleRate);
    for (let channel = 0; channel < noise.numberOfChannels; channel += 1) {
      const samples = noise.getChannelData(channel);
      for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1;
    }
    const source = context.createBufferSource();
    source.buffer = noise;
    source.loop = true;

    const swellFilter = context.createBiquadFilter();
    swellFilter.type = "lowpass";
    swellFilter.frequency.value = 650;
    const swellGain = context.createGain();
    swellGain.gain.value = 0.5;
    source.connect(swellFilter).connect(swellGain).connect(output);

    const foamHighpass = context.createBiquadFilter();
    foamHighpass.type = "highpass";
    foamHighpass.frequency.value = 220;
    const foamLowpass = context.createBiquadFilter();
    foamLowpass.type = "lowpass";
    foamLowpass.frequency.value = 2400;
    const foamGain = context.createGain();
    foamGain.gain.value = 0.35;
    source.connect(foamHighpass).connect(foamLowpass).connect(foamGain).connect(output);

    const swellOscillator = context.createOscillator();
    const swellModulation = context.createGain();
    swellOscillator.frequency.value = 0.11;
    swellModulation.gain.value = 0.3;
    swellOscillator.connect(swellModulation).connect(swellGain.gain);

    const foamOscillator = context.createOscillator();
    const foamModulation = context.createGain();
    foamOscillator.frequency.value = 0.073;
    foamModulation.gain.value = 0.22;
    foamOscillator.connect(foamModulation).connect(foamGain.gain);

    source.start();
    swellOscillator.start();
    foamOscillator.start();
    this.context = context;
    this.output = output;
  }

  private updateVolume(): void {
    if (!this.context || !this.output) return;
    const now = this.context.currentTime;
    this.output.gain.cancelScheduledValues(now);
    this.output.gain.setTargetAtTime(this.enabled && this.playing ? this.volume : 0, now, 0.04);
  }
}
