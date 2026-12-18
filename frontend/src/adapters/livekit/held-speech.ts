import { Track, type Room } from 'livekit-client';

// Percept decides turn boundaries on live audio. Keep the mic local until release.
export class HeldSpeech {
  private recorder?: MediaRecorder;
  private released = false;
  private cancelled = false;
  constructor(private readonly context: AudioContext) {}
  private source?: AudioBufferSourceNode;
  private finish?: () => void;

  get isReleased() { return this.released; }

  release() {
    this.released = true;
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  cancel() {
    this.cancelled = true;
    this.release();
    if (this.finish) this.source?.stop();
    this.finish?.();
  }

  async run(room: Room, stream: MediaStream) {
    let output: MediaStreamTrack | undefined;
    try {
      await this.context.resume();
      if (this.released) return;
      const recorder = this.recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      await new Promise<void>((resolve, reject) => {
        recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
        recorder.onstop = () => resolve();
        recorder.onerror = () => reject(new Error('Microphone recording failed'));
        recorder.start();
      });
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
      if (output) {
        output.stop();
        await room.localParticipant.unpublishTrack(output).catch(() => undefined);
      }
    }
  }
}
