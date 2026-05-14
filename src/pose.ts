import {
  PoseLandmarker,
  FilesetResolver,
  type PoseLandmarkerResult,
  DrawingUtils,
} from '@mediapipe/tasks-vision';

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task';

const LM = {
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
} as const;

export interface FlightInput {
  /** -1 (turn left) .. +1 (turn right). Derived from arm height difference. */
  roll: number;
  /** -1 (dive) .. +1 (climb). Derived from average wrist height vs shoulders. */
  pitch: number;
  /** True when wrists are extended outward beyond shoulder width. */
  wingsOpen: boolean;
  /** 0..1 — current flapping intensity over the last ~1.2 s. */
  flapEnergy: number;
  /** True when a pose was detected this frame. */
  detected: boolean;
}

const NEUTRAL: FlightInput = {
  roll: 0,
  pitch: 0,
  wingsOpen: false,
  flapEnergy: 0,
  detected: false,
};

export class PoseTracker {
  private landmarker: PoseLandmarker | null = null;
  private video: HTMLVideoElement;
  private overlayCanvas: HTMLCanvasElement;
  private overlayCtx: CanvasRenderingContext2D;
  private drawingUtils: DrawingUtils | null = null;
  private lastVideoTime = -1;
  private lastInput: FlightInput = { ...NEUTRAL };

  // Flap detection state.
  private prevWristY = NaN;
  private wristDir = 0; // -1, 0, +1
  private flapEvents: number[] = []; // timestamps in seconds

  constructor(video: HTMLVideoElement, overlay: HTMLCanvasElement) {
    this.video = video;
    this.overlayCanvas = overlay;
    const ctx = overlay.getContext('2d');
    if (!ctx) throw new Error('Overlay 2D context unavailable');
    this.overlayCtx = ctx;
  }

  async init(): Promise<void> {
    const vision = await FilesetResolver.forVisionTasks(WASM_URL);
    this.landmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    this.drawingUtils = new DrawingUtils(this.overlayCtx);

    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: 'user' },
      audio: false,
    });
    this.video.srcObject = stream;
    await new Promise<void>((resolve) => {
      this.video.onloadedmetadata = () => {
        this.overlayCanvas.width = this.video.videoWidth;
        this.overlayCanvas.height = this.video.videoHeight;
        resolve();
      };
    });
    await this.video.play();
  }

  update(): FlightInput {
    if (!this.landmarker || this.video.readyState < 2) return this.lastInput;
    const t = this.video.currentTime;
    if (t === this.lastVideoTime) return this.lastInput;
    this.lastVideoTime = t;

    const result = this.landmarker.detectForVideo(this.video, performance.now());
    this.drawOverlay(result);
    this.lastInput = this.interpret(result);
    return this.lastInput;
  }

  private interpret(result: PoseLandmarkerResult): FlightInput {
    const poses = result.landmarks;
    if (!poses || poses.length === 0) {
      // Decay flap events even when no pose is detected.
      this.trimFlapEvents();
      return { ...NEUTRAL, flapEnergy: this.flapEnergyFromEvents() };
    }
    const lm = poses[0];
    const ls = lm[LM.LEFT_SHOULDER];
    const rs = lm[LM.RIGHT_SHOULDER];
    const lw = lm[LM.LEFT_WRIST];
    const rw = lm[LM.RIGHT_WRIST];
    if (!ls || !rs || !lw || !rw) return { ...NEUTRAL };

    const shoulderWidth = Math.abs(ls.x - rs.x) || 0.0001;
    const wristSpread = Math.abs(lw.x - rw.x);

    const armDiffY = lw.y - rw.y;
    const rollRaw = clamp(armDiffY / 0.25, -1, 1);

    const shoulderY = (ls.y + rs.y) / 2;
    const wristY = (lw.y + rw.y) / 2;
    const pitchRaw = clamp((shoulderY - wristY) / 0.25, -1, 1);

    // Loosened threshold: as soon as wrists move noticeably past shoulder width, count it as wings open.
    const wingsOpen = wristSpread > shoulderWidth * 1.15;

    // Flap detection: count wrist-direction reversals over a sliding window.
    if (!Number.isNaN(this.prevWristY)) {
      const dy = wristY - this.prevWristY;
      if (Math.abs(dy) > 0.006) {
        const newDir = Math.sign(dy);
        if (this.wristDir !== 0 && newDir !== this.wristDir) {
          this.flapEvents.push(performance.now() / 1000);
        }
        this.wristDir = newDir;
      }
    }
    this.prevWristY = wristY;
    this.trimFlapEvents();

    return {
      roll: -rollRaw,
      pitch: pitchRaw,
      wingsOpen,
      flapEnergy: wingsOpen ? this.flapEnergyFromEvents() : 0,
      detected: true,
    };
  }

  private trimFlapEvents(): void {
    const now = performance.now() / 1000;
    this.flapEvents = this.flapEvents.filter((t) => now - t < 1.2);
  }

  private flapEnergyFromEvents(): number {
    return Math.min(1, this.flapEvents.length / 6);
  }

  private drawOverlay(result: PoseLandmarkerResult) {
    const ctx = this.overlayCtx;
    const { width, height } = this.overlayCanvas;
    ctx.save();
    ctx.clearRect(0, 0, width, height);
    if (this.drawingUtils && result.landmarks.length > 0) {
      for (const landmarks of result.landmarks) {
        this.drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS, {
          color: '#7df9ff',
          lineWidth: 2,
        });
        this.drawingUtils.drawLandmarks(landmarks, {
          color: '#ffea00',
          radius: 3,
        });
      }
    }
    ctx.restore();
  }
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
