import { Track, type Room } from 'livekit-client';

// Percept decides turn boundaries on live audio. Keep the mic local until release.
export class HeldSpeech {
  private recorder?: MediaRecorder;
  private released = false;
  private cancelled = false;
  private context = new AudioContext();
  private source?: AudioBufferSourceNode;
  private finish?: () => void;

  release() {
    this.released = true;
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  cancel() {
    this.cancelled = true;
    this.release();
    this.source?.stop();
    this.finish?.();
  }

  async run(room: Room, deviceId?: string) {
    let stream: MediaStream | undefined;
    let output: MediaStreamTrack | undefined;
    try {
      await this.context.resume();
      if (this.released) return;
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        echoCancellation: true, noiseSuppression: true,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      } });
      if (this.released) return;
      const recorder = this.recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      await new Promise<void>((resolve, reject) => {
        recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        recorder.onstop = () => resolve();
        recorder.onerror = () => reject(new Error('Microphone recording failed'));
        recorder.start();
      });
      stream.getTracks().forEach(t => t.stop());
      if (this.cancelled || !chunks.length) return;
      const buffer = await this.context.decodeAudioData(await new Blob(chunks).arrayBuffer());
      if (this.cancelled || buffer.duration < 0.18) return;
      const dest = this.context.createMediaStreamDestination();
      output = dest.stream.getAudioTracks()[0]!;
      const source = this.source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(dest);
      await room.localParticipant.publishTrack(output, { source: Track.Source.Microphone });
      if (this.cancelled) return;
      await new Promise<void>(resolve => {
        this.finish = resolve;
        source.onended = () => resolve();
        source.start(this.context.currentTime + 0.35);
      });
      await new Promise(resolve => setTimeout(resolve, 650));
    } finally {
      stream?.getTracks().forEach(t => t.stop());
      if (output) {
        output.stop();
        await room.localParticipant.unpublishTrack(output).catch(() => undefined);
      }
      await this.context.close();
    }
  }
}
