export interface AmbientSoundParams {
  altitudeMeters: number;
  waterDepthUnderTarget: number;
  activeVehicles: number;
  nightFactor: number;
}

/**
 * 100% Procedural Web Audio API Ambient Soundscape:
 * - High-altitude alpine wind (bandpass pink noise + slow gust LFO)
 * - Low-altitude downtown city hum & traffic murmur (warm lowpass bed)
 * - River & bay shoreline shimmer (gentle high-bandpass water presence)
 * - Subtle synthesized placement chime when building roads or landmarks
 *
 * Lazily initializes AudioContext strictly on user toggle to comply with browser autoplay policies.
 */
export class AmbientAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private cityGain: GainNode | null = null;
  private waterGain: GainNode | null = null;
  private noiseSource: AudioBufferSourceNode | null = null;
  private windLfo: OscillatorNode | null = null;

  private enabled = false;
  private volume = 0.55;

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.ensureInitialized();
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      if (this.masterGain && this.ctx) {
        this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.25);
      }
    } else if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.18);
    }
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    if (this.enabled && this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.1);
    }
  }

  public update(params: AmbientSoundParams): void {
    if (!this.enabled || !this.ctx || !this.windGain || !this.windFilter || !this.cityGain || !this.waterGain) {
      return;
    }

    const now = this.ctx.currentTime;

    // 1. High-altitude wind swells gently above 120m
    const altNorm = Math.max(0, Math.min(1, (params.altitudeMeters - 80) / 1400));
    const targetWindGain = 0.035 + altNorm * 0.15;
    const targetWindFreq = 260 + altNorm * 390;
    this.windGain.gain.setTargetAtTime(targetWindGain, now, 0.25);
    this.windFilter.frequency.setTargetAtTime(targetWindFreq, now, 0.25);

    // 2. Urban traffic murmur rises when zoomed close to active vehicles, softens at night
    const closeCityFactor = 1 - Math.max(0, Math.min(1, (params.altitudeMeters - 30) / 420));
    const trafficFactor = Math.min(1, params.activeVehicles / 90);
    const nightQuiet = 1 - params.nightFactor * 0.35;
    const targetCityGain = closeCityFactor * trafficFactor * nightQuiet * 0.22;
    this.cityGain.gain.setTargetAtTime(targetCityGain, now, 0.25);

    // 3. Shoreline & river shimmer rises when gliding low over water
    const waterProximity = params.waterDepthUnderTarget > 0.15 ? 1 : 0;
    const closeWaterFactor = 1 - Math.max(0, Math.min(1, (params.altitudeMeters - 20) / 300));
    const targetWaterGain = waterProximity * closeWaterFactor * 0.095;
    this.waterGain.gain.setTargetAtTime(targetWaterGain, now, 0.25);
  }

  /**
   * Plays a delicate wooden/glass placement click when building roads or plopping landmarks.
   */
  public playPlacementChime(pitchMultiplier = 1.0): void {
    if (!this.enabled || !this.ctx || !this.masterGain) return;

    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520 * pitchMultiplier, now);
    osc.frequency.exponentialRampToValueAtTime(340 * pitchMultiplier, now + 0.09);

    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.14, now + 0.01);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

    osc.connect(env);
    env.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  private ensureInitialized(): void {
    if (this.ctx || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    this.masterGain = master;

    // Synthesize a seamless 4-second Pink Noise buffer (Paul Kellet approximation)
    const sampleRate = ctx.sampleRate;
    const length = sampleRate * 4;
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.18;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    this.noiseSource = noise;

    // Wind branch (bandpass + subtle gust LFO)
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 420;
    windFilter.Q.value = 1.65;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.06;

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.12;
    const lfoDepth = ctx.createGain();
    lfoDepth.gain.value = 75;
    lfo.connect(lfoDepth);
    lfoDepth.connect(windFilter.frequency);
    lfo.start();
    this.windLfo = lfo;

    noise.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(master);
    this.windFilter = windFilter;
    this.windGain = windGain;

    // City murmur branch (warm lowpass rumble)
    const cityFilter = ctx.createBiquadFilter();
    cityFilter.type = 'lowpass';
    cityFilter.frequency.value = 165;
    cityFilter.Q.value = 0.8;
    const cityGain = ctx.createGain();
    cityGain.gain.value = 0;
    noise.connect(cityFilter);
    cityFilter.connect(cityGain);
    cityGain.connect(master);
    this.cityGain = cityGain;

    // Water shimmer branch (gentle highpass/bandpass brook shimmer)
    const waterFilter = ctx.createBiquadFilter();
    waterFilter.type = 'bandpass';
    waterFilter.frequency.value = 1480;
    waterFilter.Q.value = 0.9;
    const waterGain = ctx.createGain();
    waterGain.gain.value = 0;
    noise.connect(waterFilter);
    waterFilter.connect(waterGain);
    waterGain.connect(master);
    this.waterGain = waterGain;

    noise.start();
  }

  public dispose(): void {
    try {
      this.noiseSource?.stop();
      this.windLfo?.stop();
    } catch {
      // Ignore already-stopped audio nodes
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.masterGain = null;
    this.windGain = null;
    this.windFilter = null;
    this.cityGain = null;
    this.waterGain = null;
    this.noiseSource = null;
    this.windLfo = null;
  }
}
