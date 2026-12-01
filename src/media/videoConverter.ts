import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { injectStickerExif, StickerTooLargeError, STICKER_MAX_ANIMATED_BYTES } from './exif.js';

const execFileAsync = promisify(execFile);

const MAX_PRE_EXIF_BYTES = 490 * 1024;
const FFMPEG_TIMEOUT_MS = 30_000;

export interface VideoStickerResult {
  buffer: Buffer;
  durationSec: number;
}

interface CompressionProfile {
  fps: number;
  quality: number;
  intermediateSize: number;
  duration: number;
}

function buildProfiles(maxDurationSec: number): CompressionProfile[] {
  return [
    { fps: 15, quality: 60, intermediateSize: 512, duration: maxDurationSec },
    { fps: 14, quality: 45, intermediateSize: 512, duration: maxDurationSec },
    { fps: 12, quality: 35, intermediateSize: 384, duration: maxDurationSec },
    { fps: 12, quality: 25, intermediateSize: 320, duration: maxDurationSec },
    { fps: 10, quality: 22, intermediateSize: 256, duration: Math.min(maxDurationSec, 7) },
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
  opts: { pack: string; author: string; maxDurationSec: number; ffmpegPath: string },
): Promise<VideoStickerResult> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wpp-sticker-'));
  const inputPath = path.join(tmpDir, 'input.mp4');
  const outputPath = path.join(tmpDir, 'output.webp');

  try {
    await fs.writeFile(inputPath, input);

    const profiles = buildProfiles(opts.maxDurationSec);
    let lastSize = 0;

    for (const profile of profiles) {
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

      if (webpBuf.length <= MAX_PRE_EXIF_BYTES) {
        const buffer = await injectStickerExif(webpBuf, opts.pack, opts.author, true);
        return { buffer, durationSec: profile.duration };
      }
    }

    throw new StickerTooLargeError(lastSize, STICKER_MAX_ANIMATED_BYTES);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}
