import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { injectStickerExif, StickerTooLargeError, STICKER_MAX_ANIMATED_BYTES } from './exif.js';

const execFileAsync = promisify(execFile);

const FFMPEG_TIMEOUT_MS = 45_000;

export interface VideoStickerResult {
  buffer: Buffer;
  durationSec: number;
  sizeKb: number;
  fps: number;
  intermediateSize: number;
}

interface CompressionProfile {
  fps: number;
  quality: number;
  intermediateSize: number;
  duration: number;
}

function buildProfiles(maxDurationSec: number): CompressionProfile[] {
  return [
    { fps: 20, quality: 70, intermediateSize: 512, duration: maxDurationSec },
    { fps: 15, quality: 58, intermediateSize: 512, duration: maxDurationSec },
    { fps: 15, quality: 42, intermediateSize: 384, duration: maxDurationSec },
    { fps: 12, quality: 32, intermediateSize: 320, duration: maxDurationSec },
    { fps: 10, quality: 22, intermediateSize: 256, duration: maxDurationSec },
    { fps: 8, quality: 15, intermediateSize: 224, duration: maxDurationSec },
    { fps: 8, quality: 12, intermediateSize: 192, duration: Math.min(maxDurationSec, 10) },
  ];
}

function buildVideoFilter(profile: CompressionProfile): string {
  const base = `setpts=PTS-STARTPTS,fps=${profile.fps},crop=min(iw\\,ih):min(iw\\,ih)`;
  if (profile.intermediateSize >= 512) {
    return `${base},scale=512:512:flags=lanczos`;
  }
  return `${base},scale=${profile.intermediateSize}:${profile.intermediateSize}:flags=lanczos,scale=512:512:flags=bilinear`;
}

export async function convertVideoToSticker(
  input: Buffer,
  opts: {
    pack: string;
    author: string;
    maxDurationSec: number;
    ffmpegPath: string;
    maxBytes?: number;
  },
): Promise<VideoStickerResult> {
  const limitBytes = opts.maxBytes ?? STICKER_MAX_ANIMATED_BYTES;
  const maxPreExifBytes = Math.max(1024, limitBytes - 1024);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wpp-sticker-'));
  const inputPath = path.join(tmpDir, 'input.mp4');
  const outputPath = path.join(tmpDir, 'output.webp');

  try {
    await fs.writeFile(inputPath, input);

    const profiles = buildProfiles(opts.maxDurationSec);
    let lastSize = 0;

    for (let i = 0; i < profiles.length; i += 1) {
      const profile = profiles[i];
      const vf = buildVideoFilter(profile);
      await execFileAsync(
        opts.ffmpegPath,
        [
          '-y',
          '-i',
          inputPath,
          '-t',
          String(profile.duration),
          '-vf',
          vf,
          '-vcodec',
          'libwebp_anim',
          '-loop',
          '0',
          '-preset',
          'default',
          '-an',
          '-fps_mode',
          'cfr',
          '-compression_level',
          '4',
          '-q:v',
          String(profile.quality),
          '-threads',
          '2',
          outputPath,
        ],
        { timeout: FFMPEG_TIMEOUT_MS },
      );

      const webpBuf = await fs.readFile(outputPath);
      lastSize = webpBuf.length;

      if (webpBuf.length <= maxPreExifBytes) {
        try {
          const buffer = await injectStickerExif(webpBuf, opts.pack, opts.author, true, limitBytes);
          return {
            buffer,
            durationSec: profile.duration,
            sizeKb: Math.ceil(buffer.length / 1024),
            fps: profile.fps,
            intermediateSize: profile.intermediateSize,
          };
        } catch (error) {
          if (error instanceof StickerTooLargeError) {
            continue;
          }
          throw error;
        }
      }

      if (i === 0) {
        if (webpBuf.length > limitBytes * 3.2) {
          i = 2;
        } else if (webpBuf.length > limitBytes * 2.1) {
          i = 1;
        }
      } else if (i === 2 && webpBuf.length > limitBytes * 1.75) {
        i = 3;
      }
    }

    throw new StickerTooLargeError(lastSize, limitBytes);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}
