/* Audio worklet used by the host's "Measure delay" test.
 *
 * Runs inside the audio engine and, while listening, reports the loudness of
 * every 128-sample block of the singer's mic together with the exact audio
 * clock time of that block. host.js uses this to find when a test beep came back.
 */
class DelayDetector extends AudioWorkletProcessor {
  constructor() {
    super();
    this.listening = false;
    this.port.onmessage = (event) => {
      this.listening = event.data.listening;
    };
  }

  process(inputs) {
    const samples = inputs[0] && inputs[0][0];
    if (this.listening && samples) {
      let sum = 0;
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
      // currentTime is the audio clock time of the first sample in this block.
      this.port.postMessage({ time: currentTime, rms: Math.sqrt(sum / samples.length) });
    }
    return true;
  }
}

registerProcessor("delay-detector", DelayDetector);
