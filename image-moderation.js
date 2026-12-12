'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sharp = require('sharp');
const memguard = require('./memguard');
const logger = require('./logger');

const MODEL_PATH = path.join(__dirname, 'image-moderation-model.onnx');
const MODEL_SIZE_BYTES = 11335113;
const MODEL_SHA256 = 'f224f79c4bc956b0f5c00ffc74ed5ec6accc38bb157f71178d812bb02c01d853';
const SIZE = 384;
const BLOCK_THRESHOLD = 0.3;
const REVIEW_THRESHOLD = 0.2;
const MIN_SAFE_PROBABILITY = 0.7;
const unavailableMessage = 'Visual moderation is unavailable. Roblox decal publishing is disabled until the local scanner can run safely.';
const scanLane = new memguard.Semaphore(1);
let sessionPromise;

class ModerationUnavailableError extends Error {
  constructor(message = unavailableMessage) {
    super(message);
    this.status = 503;
  }
}

function isAvailable() {
  if (!fs.existsSync(MODEL_PATH)) return false;
  try { require.resolve('onnxruntime-web'); } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') return false;
    throw error;
  }
  return fs.statSync(MODEL_PATH).size === MODEL_SIZE_BYTES;
}

function classifyProbabilities(values) {
  if (!values || values.length !== 2) throw new ModerationUnavailableError('The local scanner returned an invalid result; publishing is blocked.');
  const safe = Number(values[0]);
  const risk = Number(values[1]);
  if (!Number.isFinite(safe) || !Number.isFinite(risk) || safe < 0 || risk < 0 ||
      safe > 1 || risk > 1 || Math.abs(safe + risk - 1) > 0.02) {
    throw new ModerationUnavailableError('The local scanner returned an invalid result; publishing is blocked.');
  }
  if (risk >= BLOCK_THRESHOLD) return { verdict: 'blocked', reason: 'Potentially inappropriate sexual imagery was detected.' };
  if (risk >= REVIEW_THRESHOLD || safe < MIN_SAFE_PROBABILITY) {
    return { verdict: 'uncertain', reason: 'The scanner could not confidently classify this image as safe.' };
  }
  return { verdict: 'safe' };
}

async function loadModel() {
  if (!isAvailable()) throw new ModerationUnavailableError();
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const digest = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(MODEL_PATH)) digest.update(chunk);
      if (digest.digest('hex') !== MODEL_SHA256) throw new Error('Moderation model checksum did not match the pinned build.');
      const ort = require('onnxruntime-web');
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      const session = await ort.InferenceSession.create(MODEL_PATH, {
        executionProviders: ['wasm'],
        intraOpNumThreads: 1,
        interOpNumThreads: 1,
        enableCpuMemArena: false,
        enableMemPattern: false,
        graphOptimizationLevel: 'basic',
      });
      if (session.inputNames.length !== 1 || session.inputNames[0] !== 'pixel_values' ||
          session.outputNames.length !== 1 || session.outputNames[0] !== 'probabilities') {
        await session.release();
        throw new Error('Model input/output does not match the supported classifier format.');
      }
      return session;
    })().catch((error) => {
      sessionPromise = null;
      logger.error('Local image moderation model failed to load', error);
      throw new ModerationUnavailableError();
    });
  }
  return sessionPromise;
}

async function scanBuffer(buffer) {
  return scanLane.run(async () => {
    if (!await memguard.relax(1000)) throw new ModerationUnavailableError('The server is under memory pressure; publishing is temporarily blocked.');
    try {
      const session = await loadModel();
      const { data, info } = await sharp(buffer, { limitInputPixels: 64 * 1000 * 1000 })
        .resize(SIZE, SIZE, { fit: 'contain', background: '#ffffff' })
        .flatten({ background: '#ffffff' })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      if (info.width !== SIZE || info.height !== SIZE || info.channels !== 3 || data.length !== SIZE * SIZE * 3) {
        throw new ModerationUnavailableError('The local scanner could not prepare this image; publishing is blocked.');
      }
      const plane = SIZE * SIZE;
      const input = new Float32Array(plane * 3);
      for (let pixel = 0, offset = 0; pixel < plane; pixel++, offset += 3) {
        input[pixel] = data[offset] / 255;
        input[plane + pixel] = data[offset + 1] / 255;
        input[2 * plane + pixel] = data[offset + 2] / 255;
      }
      const tensor = new (require('onnxruntime-web').Tensor)('float32', input, [1, 3, SIZE, SIZE]);
      const output = await session.run({ pixel_values: tensor });
      return classifyProbabilities(output.probabilities && output.probabilities.data);
    } catch (error) {
      if (error instanceof ModerationUnavailableError) throw error;
      logger.error('Local image moderation scan failed', error);
      throw new ModerationUnavailableError();
    }
  });
}

module.exports = { scanBuffer, isAvailable, classifyProbabilities, unavailableMessage, ModerationUnavailableError };
