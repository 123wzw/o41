const FFT = require('fft.js');

class SignalProcessor {
  constructor(sampleRate = 256, bufferSize = 512) {
    this.sampleRate = sampleRate;
    this.bufferSize = bufferSize;
    this.signalBuffer = [];
    this.fft = new FFT(this.bufferSize);
    this.filterStateHighpass = { x1: 0, x2: 0, y1: 0, y2: 0 };
    this.filterStateBandpass = { x1: 0, x2: 0, y1: 0, y2: 0 };
    this.resetCounter = 0;
    this.resetInterval = 10000;
  }

  generateSimulatedEEG() {
    const noise = (Math.random() - 0.5) * 50;
    const alpha = Math.sin(2 * Math.PI * 10 * Date.now() / 1000) * 30;
    const beta = Math.sin(2 * Math.PI * 20 * Date.now() / 1000) * 20;
    const theta = Math.sin(2 * Math.PI * 6 * Date.now() / 1000) * 15;
    const delta = Math.sin(2 * Math.PI * 2 * Date.now() / 1000) * 25;
    const baselineDrift = Math.sin(2 * Math.PI * 0.1 * Date.now() / 1000) * 40;
    return noise + alpha + beta + theta + delta + baselineDrift;
  }

  butterworthBandpass(signal, lowCut, highCut, order = 2) {
    const nyquist = this.sampleRate / 2;
    const low = lowCut / nyquist;
    const high = highCut / nyquist;

    const wc1 = 2 * Math.PI * low;
    const wc2 = 2 * Math.PI * high;

    const k1 = Math.tan((wc2 - wc1) / 2);
    const k2 = 2 * Math.sin(wc1) * Math.sin(wc2) / (Math.cos(wc1) + Math.cos(wc2));

    const alpha = k1 * k2;
    const beta = (k1 + k2) / 2;

    const b0 = alpha;
    const b1 = 0;
    const b2 = -alpha;
    const a0 = 1 + beta + alpha;
    const a1 = -2 * k2;
    const a2 = 1 - beta + alpha;

    const MAX_VALUE = 1e6;
    const result = new Array(signal.length).fill(0);
    
    let x1 = this.filterStateBandpass.x1;
    let x2 = this.filterStateBandpass.x2;
    let y1 = this.filterStateBandpass.y1;
    let y2 = this.filterStateBandpass.y2;

    let resetCount = 0;
    for (let i = 0; i < signal.length; i++) {
      const x0 = this.clamp(signal[i], -MAX_VALUE, MAX_VALUE);
      
      let y0 = (b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
      
      if (!isFinite(y0) || Math.abs(y0) > MAX_VALUE) {
        y0 = this.clamp(y0, -MAX_VALUE, MAX_VALUE);
        y1 = 0;
        y2 = 0;
        x1 = 0;
        x2 = 0;
        resetCount++;
      }
      
      result[i] = y0;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
    }
    
    if (resetCount > 0) {
      console.warn(`Bandpass filter reset ${resetCount} times due to numerical instability`);
    }

    this.filterStateBandpass.x1 = x1;
    this.filterStateBandpass.x2 = x2;
    this.filterStateBandpass.y1 = y1;
    this.filterStateBandpass.y2 = y2;

    return result;
  }

  highpassFilter(signal, cutoff = 0.5, order = 2) {
    const nyquist = this.sampleRate / 2;
    const fc = cutoff / nyquist;

    const a = Math.tan(Math.PI * fc);
    const a2 = a * a;
    const sqrt2a = Math.SQRT2 * a;

    const b0 = 1 / (1 + sqrt2a + a2);
    const b1 = -2 * b0;
    const b2 = b0;
    const a1 = 2 * (a2 - 1) * b0;
    const a2_ = (1 - sqrt2a + a2) * b0;

    const MAX_VALUE = 1e6;
    const result = new Array(signal.length).fill(0);
    
    let x1 = this.filterStateHighpass.x1;
    let x2 = this.filterStateHighpass.x2;
    let y1 = this.filterStateHighpass.y1;
    let y2 = this.filterStateHighpass.y2;

    let resetCount = 0;
    for (let i = 0; i < signal.length; i++) {
      const x0 = this.clamp(signal[i], -MAX_VALUE, MAX_VALUE);
      
      let y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2_ * y2;
      
      if (!isFinite(y0) || Math.abs(y0) > MAX_VALUE) {
        y0 = this.clamp(y0, -MAX_VALUE, MAX_VALUE);
        y1 = 0;
        y2 = 0;
        x1 = 0;
        x2 = 0;
        resetCount++;
      }
      
      result[i] = y0;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
    }
    
    if (resetCount > 0) {
      console.warn(`Highpass filter reset ${resetCount} times due to numerical instability`);
    }

    this.filterStateHighpass.x1 = x1;
    this.filterStateHighpass.x2 = x2;
    this.filterStateHighpass.y1 = y1;
    this.filterStateHighpass.y2 = y2;

    return result;
  }

  clamp(value, min, max) {
    if (!isFinite(value)) return 0;
    return Math.max(min, Math.min(max, value));
  }

  resetFilterStates() {
    this.filterStateHighpass = { x1: 0, x2: 0, y1: 0, y2: 0 };
    this.filterStateBandpass = { x1: 0, x2: 0, y1: 0, y2: 0 };
  }

  processSignal(rawSignal) {
    this.resetCounter++;
    if (this.resetCounter >= this.resetInterval) {
      this.resetCounter = 0;
      this.resetFilterStates();
    }

    const clampedRaw = this.clamp(rawSignal, -1e6, 1e6);
    this.signalBuffer.push(clampedRaw);
    if (this.signalBuffer.length > this.bufferSize) {
      this.signalBuffer.shift();
    }

    if (this.signalBuffer.length < this.bufferSize) {
      return null;
    }

    let filtered = this.highpassFilter(this.signalBuffer, 0.5);
    filtered = this.butterworthBandpass(filtered, 1, 50);

    const lastFiltered = this.clamp(filtered[filtered.length - 1], -1e6, 1e6);

    const spectrum = this.computeSpectrum(filtered);
    const attentionIndex = this.calculateAttentionIndex(spectrum);

    return {
      rawSignal: clampedRaw,
      filteredSignal: lastFiltered,
      spectrum: spectrum,
      attentionIndex: attentionIndex,
      timestamp: Date.now()
    };
  }

  computeSpectrum(signal) {
    if (!Array.isArray(signal) || signal.length < this.bufferSize) {
      return {
        frequencies: Array(this.bufferSize / 2).fill(0).map((_, i) => i * this.sampleRate / this.bufferSize),
        magnitudes: Array(this.bufferSize / 2).fill(0)
      };
    }

    const fftSize = this.bufferSize;
    const input = new Array(fftSize * 2).fill(0);
    const MAX_SIGNAL = 1e6;
    
    for (let i = 0; i < fftSize; i++) {
      let val = signal[i] || 0;
      if (typeof val !== 'number' || !isFinite(val)) {
        val = 0;
      }
      val = this.clamp(val, -MAX_SIGNAL, MAX_SIGNAL);
      input[i * 2] = val;
      input[i * 2 + 1] = 0;
    }

    try {
      if (!this.fft || typeof this.fft.transform !== 'function') {
        this.fft = new FFT(fftSize);
      }
      this.fft.transform(input);
    } catch (e) {
      console.warn('FFT transform failed, returning zero spectrum:', e.message);
      return {
        frequencies: Array(this.bufferSize / 2).fill(0).map((_, i) => i * this.sampleRate / this.bufferSize),
        magnitudes: Array(this.bufferSize / 2).fill(0)
      };
    }

    const magnitudes = [];
    const frequencies = [];
    const MAX_MAG = 1e6;
    
    for (let i = 0; i < fftSize / 2; i++) {
      const re = input[i * 2];
      const im = input[i * 2 + 1];
      
      if (typeof re !== 'number' || typeof im !== 'number' || 
          !isFinite(re) || !isFinite(im)) {
        magnitudes.push(0);
      } else {
        const magSq = re * re + im * im;
        if (!isFinite(magSq) || magSq < 0) {
          magnitudes.push(0);
        } else {
          const mag = Math.sqrt(magSq) / fftSize;
          magnitudes.push(this.clamp(mag, 0, MAX_MAG));
        }
      }
      frequencies.push(i * this.sampleRate / fftSize);
    }

    return { frequencies, magnitudes };
  }

  calculateAttentionIndex(spectrum) {
    const { frequencies, magnitudes } = spectrum;

    let betaPower = 0;
    let thetaPower = 0;
    let alphaPower = 0;
    const MAX_POWER = 1e12;
    const MIN_TOTAL_POWER = 1e-12;

    for (let i = 0; i < frequencies.length; i++) {
      const freq = frequencies[i];
      const mag = this.clamp(magnitudes[i], 0, 1e6);
      const power = this.clamp(mag * mag, 0, MAX_POWER);

      if (!isFinite(power)) continue;

      if (freq >= 12 && freq <= 30) {
        betaPower = this.clamp(betaPower + power, 0, MAX_POWER);
      }
      if (freq >= 4 && freq <= 8) {
        thetaPower = this.clamp(thetaPower + power, 0, MAX_POWER);
      }
      if (freq >= 8 && freq <= 12) {
        alphaPower = this.clamp(alphaPower + power, 0, MAX_POWER);
      }
    }

    if (!isFinite(betaPower) || !isFinite(thetaPower) || !isFinite(alphaPower)) {
      return 50;
    }

    const totalPower = betaPower + thetaPower + alphaPower;
    
    if (!isFinite(totalPower) || totalPower < MIN_TOTAL_POWER) {
      return 50;
    }

    let attention = (betaPower / totalPower) * 100;
    
    if (!isFinite(attention)) {
      return 50;
    }
    
    attention = Math.max(0, Math.min(100, attention));

    return Math.round(attention * 10) / 10;
  }

  getBandPowers(spectrum) {
    const { frequencies, magnitudes } = spectrum;

    let delta = 0, theta = 0, alpha = 0, beta = 0, gamma = 0;
    const MAX_POWER = 1e12;

    for (let i = 0; i < frequencies.length; i++) {
      const freq = frequencies[i];
      const mag = this.clamp(magnitudes[i], 0, 1e6);
      const power = this.clamp(mag * mag, 0, MAX_POWER);

      if (!isFinite(power)) continue;

      if (freq >= 0.5 && freq < 4) {
        delta = this.clamp(delta + power, 0, MAX_POWER);
      } else if (freq >= 4 && freq < 8) {
        theta = this.clamp(theta + power, 0, MAX_POWER);
      } else if (freq >= 8 && freq < 13) {
        alpha = this.clamp(alpha + power, 0, MAX_POWER);
      } else if (freq >= 13 && freq < 30) {
        beta = this.clamp(beta + power, 0, MAX_POWER);
      } else if (freq >= 30 && freq < 50) {
        gamma = this.clamp(gamma + power, 0, MAX_POWER);
      }
    }

    return {
      delta: isFinite(delta) ? delta : 0,
      theta: isFinite(theta) ? theta : 0,
      alpha: isFinite(alpha) ? alpha : 0,
      beta: isFinite(beta) ? beta : 0,
      gamma: isFinite(gamma) ? gamma : 0
    };
  }
}

module.exports = SignalProcessor;
