export type SyntheticVideoSource = 'camera' | 'screen';
export type SyntheticScreenDocumentKind = 'usp_verf24' | 'gisa_auszug';

export interface CreateSyntheticVideoOptions {
  readonly source: SyntheticVideoSource;
  readonly fps?: 1 | 2;
  readonly width?: number;
  readonly height?: number;
  readonly documentKind?: SyntheticScreenDocumentKind;
}

export interface SyntheticVideoStreamHandle {
  readonly source: SyntheticVideoSource;
  readonly stream: MediaStream | null;
  readonly canvas: HTMLCanvasElement | null;
  readonly width: number;
  readonly height: number;
  readonly fps: 1 | 2;
  readonly isFallback: boolean;
  getFrameCount(): number;
  isPaused(): boolean;
  setPaused(paused: boolean): void;
  setDocumentKind(kind: SyntheticScreenDocumentKind): void;
  renderFrame(): void;
  dispose(): void;
}

export const SYNTHETIC_VIDEO_WIDTH = 1280;
export const SYNTHETIC_VIDEO_HEIGHT = 720;
export const SYNTHETIC_VIDEO_FPS = 2 as const;

type CapturableCanvas = HTMLCanvasElement & {
  captureStream?: (frameRate?: number) => MediaStream;
};

function createEmptyMediaStream(): MediaStream | null {
  if (typeof MediaStream === 'function') {
    try {
      return new MediaStream();
    } catch {
      return null;
    }
  }
  return null;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, radius);
  } else {
    ctx.rect(x, y, w, h);
  }
  ctx.closePath();
}

function drawScreenPortalFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frameCount: number,
  documentKind: SyntheticScreenDocumentKind,
): void {
  // Warm archival paper canvas matching the Austrian dossier design palette
  ctx.fillStyle = '#FAF9F6';
  ctx.fillRect(0, 0, width, height);

  // Mock browser chrome bar
  ctx.fillStyle = '#E8E4DC';
  ctx.fillRect(0, 0, width, 54);
  ctx.fillStyle = '#FFFFFF';
  drawRoundedRect(ctx, 180, 10, width - 380, 34, 6);
  ctx.fill();
  ctx.strokeStyle = '#7A766E';
  ctx.lineWidth = 1;
  ctx.stroke();

  const urlText =
    documentKind === 'gisa_auszug'
      ? 'https://www.gisa.gv.at/auszug/GISA-38492014'
      : 'https://www.usp.gv.at/e-gruendung/verf24';

  ctx.fillStyle = '#1B1A18';
  ctx.font = '15px "IBM Plex Mono", monospace';
  ctx.fillText(urlText, 196, 32);

  // Status badge in browser header
  ctx.fillStyle = '#ECFDF3';
  drawRoundedRect(ctx, width - 184, 12, 164, 30, 6);
  ctx.fill();
  ctx.fillStyle = '#14532D';
  ctx.font = '600 13px "IBM Plex Sans", sans-serif';
  ctx.fillText('ID Austria: Aktiv', width - 166, 32);

  // Portal header banner
  ctx.fillStyle = '#164A73';
  ctx.fillRect(0, 54, width, 84);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 24px "IBM Plex Sans", sans-serif';
  const heading =
    documentKind === 'gisa_auszug'
      ? 'GISA: Gewerbeinformationssystem Austria (Auszug)'
      : 'USP Unternehmensserviceportal: Verf 24 Betriebseroeffnung';
  ctx.fillText(heading, 48, 96);

  ctx.fillStyle = '#DBEAFE';
  ctx.font = '14px "IBM Plex Sans", sans-serif';
  const subheading =
    documentKind === 'gisa_auszug'
      ? 'GISA-Zahl 38492014 | Rechtsgrundlage: Par. 340 Abs. 1 GewO'
      : 'Elektronische Uebermittlung an Finanzaemter Oesterreich und SVS (Tarifstand 2026)';
  ctx.fillText(subheading, 48, 122);

  // Form surface card
  ctx.fillStyle = '#FFFFFF';
  drawRoundedRect(ctx, 48, 162, width - 96, height - 226, 10);
  ctx.fill();
  ctx.strokeStyle = '#D6D1C7';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const rows: ReadonlyArray<readonly [string, string, string, string]> =
    documentKind === 'gisa_auszug'
      ? [
          ['GISA-Zahl', '38492014', 'Status', 'Eingelangt (Sofortige Ausuebung)'],
          ['Rechtsform', 'Einzelunternehmen', 'Gewerbeart', 'Freies Gewerbe'],
          [
            'Gewerbewortlaut',
            'Dienstleistungen in der automatischen Datenverarbeitung und IT',
            'Behoerde',
            'Magistrat Wien MBA 1/8',
          ],
          ['Beginndatum', '2026-05-01', 'NeuFoe 2 Vermerk', 'Erstgruendung bestaetigt'],
        ]
      : [
          ['Rechtsform', 'Einzelunternehmen (nicht protokolliert)', 'Stichtag', '2026-05-01'],
          ['Taetigkeit', 'IT-Beratung und Webentwicklung', 'Einstufung', 'Freies Gewerbe'],
          ['USt-Regelung', 'Kleinunternehmerregelung (Par. 6 Abs. 1 Z 27)', 'Umsatzgrenze', '55.000 EUR brutto'],
          ['Planumsatz Jahr 1', '42.000,00 EUR', 'Plangewinn Jahr 1', '32.000,00 EUR'],
          ['SVS Meldung', 'Elektronisch via USP eGruendung', 'Frist (1 Monat)', '2026-06-01'],
        ];

  let y = 210;
  for (let i = 0; i < rows.length; i += 1) {
    const [labelA, valA, labelB, valB] = rows[i];

    ctx.fillStyle = '#54524D';
    ctx.font = '600 14px "IBM Plex Sans", sans-serif';
    ctx.fillText(labelA, 82, y);
    ctx.fillText(labelB, 680, y);

    ctx.fillStyle = '#F7F5F0';
    drawRoundedRect(ctx, 82, y + 10, 556, 40, 6);
    ctx.fill();
    ctx.strokeStyle = i === frameCount % rows.length ? '#164A73' : '#C8C2B8';
    ctx.lineWidth = i === frameCount % rows.length ? 2 : 1;
    ctx.stroke();

    ctx.fillStyle = '#F7F5F0';
    drawRoundedRect(ctx, 680, y + 10, 516, 40, 6);
    ctx.fill();
    ctx.strokeStyle = '#C8C2B8';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = '#1B1A18';
    ctx.font = '15px "IBM Plex Mono", monospace';
    ctx.fillText(valA, 96, y + 35);
    ctx.fillText(valB, 694, y + 35);

    y += 88;
  }

  // Subtle moving cursor indicator across the active form row
  const activeRowIndex = frameCount % rows.length;
  const cursorX = 590 + ((frameCount * 17) % 36);
  const cursorY = 236 + activeRowIndex * 88;
  ctx.fillStyle = '#164A73';
  ctx.beginPath();
  ctx.moveTo(cursorX, cursorY);
  ctx.lineTo(cursorX + 14, cursorY + 12);
  ctx.lineTo(cursorX + 6, cursorY + 14);
  ctx.lineTo(cursorX + 2, cursorY + 21);
  ctx.closePath();
  ctx.fill();

  // Footer ticker
  ctx.fillStyle = '#F2F0EB';
  ctx.fillRect(0, height - 38, width, 38);
  ctx.fillStyle = '#54524D';
  ctx.font = '13px "IBM Plex Mono", monospace';
  ctx.fillText(
    `Mock Screen Capture | 1280x720 | 2 fps | Frame #${String(frameCount).padStart(4, '0')}`,
    48,
    height - 14,
  );
}

function drawCameraFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  frameCount: number,
): void {
  // Archival dark slate camera backdrop
  ctx.fillStyle = '#1A1D22';
  ctx.fillRect(0, 0, width, height);

  // Document alignment guide
  ctx.strokeStyle = '#79BDF2';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 8]);
  drawRoundedRect(ctx, 140, 88, width - 280, height - 188, 12);
  ctx.stroke();
  ctx.setLineDash([]);

  // Stylized document / letter sheet held in front of webcam
  ctx.fillStyle = '#FAF9F6';
  drawRoundedRect(ctx, 310, 134, width - 620, height - 280, 8);
  ctx.fill();

  ctx.fillStyle = '#164A73';
  ctx.fillRect(310, 134, width - 620, 48);

  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 18px "IBM Plex Sans", sans-serif';
  ctx.fillText('Bescheid / Behoerdenschreiben (Kamera-Vorschau)', 338, 165);

  ctx.fillStyle = '#1B1A18';
  ctx.font = '15px "IBM Plex Mono", monospace';
  ctx.fillText('Absender: Sozialversicherung der Selbstaendigen (SVS)', 338, 224);
  ctx.fillText('Betreff: Verstaendigung ueber Pflichtversicherung 2026', 338, 256);
  ctx.fillText('Aktenzeichen: SVS-AT-2026-49102', 338, 288);
  ctx.fillText('Status: Vorlaeufige Beitragsvorschreibung eingelangt', 338, 320);

  // Subtle moving alignment cursor dot
  const indicatorX = 340 + ((frameCount * 42) % 560);
  ctx.fillStyle = '#164A73';
  ctx.beginPath();
  ctx.arc(indicatorX, 384, 7, 0, Math.PI * 2);
  ctx.fill();

  // Bottom HUD bar
  ctx.fillStyle = '#21252C';
  ctx.fillRect(0, height - 48, width, 48);
  ctx.fillStyle = '#F3F2EE';
  ctx.font = '14px "IBM Plex Mono", monospace';
  ctx.fillText(
    `Mock Camera | 1280x720 | 2 fps | Frame #${String(frameCount).padStart(4, '0')}`,
    36,
    height - 19,
  );
}

/**
 * Generates an offscreen 1280x720 canvas stream at 2 fps depicting either a
 * realistic Austrian USP / Verf 24 / GISA screen share or a stylized document
 * camera view, exporting a real MediaStream via canvas.captureStream(2).
 * Falls back cleanly in jsdom or environments without canvas capture support.
 */
export function createSyntheticVideoStream(
  options: CreateSyntheticVideoOptions,
): SyntheticVideoStreamHandle {
  const source = options.source;
  const fps: 1 | 2 = options.fps ?? SYNTHETIC_VIDEO_FPS;
  const width = options.width ?? SYNTHETIC_VIDEO_WIDTH;
  const height = options.height ?? SYNTHETIC_VIDEO_HEIGHT;

  let documentKind: SyntheticScreenDocumentKind = options.documentKind ?? 'usp_verf24';
  let frameCount = 0;
  let paused = false;
  let disposed = false;
  let intervalId: ReturnType<typeof setInterval> | null = null;

  const canCreateCanvas =
    typeof document !== 'undefined' && typeof document.createElement === 'function';

  let canvas: CapturableCanvas | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let stream: MediaStream | null = null;
  let isFallback = true;

  if (canCreateCanvas) {
    try {
      const el = document.createElement('canvas') as CapturableCanvas;
      el.width = width;
      el.height = height;
      canvas = el;

      if (typeof el.captureStream === 'function') {
        ctx = el.getContext('2d');
        stream = el.captureStream(fps);
        isFallback = false;
      } else {
        stream = createEmptyMediaStream();
      }
    } catch {
      stream = createEmptyMediaStream();
    }
  } else {
    stream = createEmptyMediaStream();
  }

  const renderFrame = (): void => {
    if (disposed) {
      return;
    }
    frameCount += 1;
    if (!ctx) {
      return;
    }

    if (source === 'screen') {
      drawScreenPortalFrame(ctx, width, height, frameCount, documentKind);
    } else {
      drawCameraFrame(ctx, width, height, frameCount);
    }
  };

  renderFrame();

  const intervalMs = Math.max(250, Math.round(1000 / fps));
  intervalId = globalThis.setInterval(() => {
    if (!paused && !disposed) {
      renderFrame();
    }
  }, intervalMs);

  return {
    source,
    stream,
    canvas,
    width,
    height,
    fps,
    isFallback,
    getFrameCount: () => frameCount,
    isPaused: () => paused,
    setPaused: (nextPaused: boolean) => {
      if (disposed) {
        return;
      }
      paused = nextPaused;
      if (stream) {
        for (const track of stream.getVideoTracks()) {
          track.enabled = !nextPaused;
        }
      }
    },
    setDocumentKind: (nextKind: SyntheticScreenDocumentKind) => {
      documentKind = nextKind;
      if (!paused && !disposed) {
        renderFrame();
      }
    },
    renderFrame,
    dispose: () => {
      if (disposed) {
        return;
      }
      disposed = true;
      if (intervalId !== null) {
        globalThis.clearInterval(intervalId);
        intervalId = null;
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
      }
    },
  };
}
