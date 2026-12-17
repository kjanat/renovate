import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { SemVer } from 'semver';
import { logger } from '../../lib/logger/index.ts';
import { run } from './exec.ts';

const file = 'tools/docker/bake.hcl';
const tmp = fs.mkdtemp(path.join(os.tmpdir(), 'renovate-docker-bake-'));

export class DockerBakeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DockerBakeError';
    this.stack = `${this.name}: ${this.message}`;
  }
}

export interface MetaDataItem {
  'containerimage.digest'?: string;
}
export interface MetaData {
  'push-slim'?: MetaDataItem;
  'push-full'?: MetaDataItem;
}

export async function bake(
  target: string,
  opts: {
    platform?: string;
    version?: SemVer;
    args?: string[];
    delayMs?: number;
    tries?: number;
    channel?: string | false;
  },
): Promise<MetaData> {
  if (opts.version) {
    console.log(`Using version: ${opts.version.version}`);
    process.env.RENOVATE_VERSION = opts.version.version;
    if (!opts.version.prerelease.length) {
      process.env.RENOVATE_MAJOR_VERSION = `${opts.version.major}`;
      process.env.RENOVATE_MAJOR_MINOR_VERSION = `${opts.version.major}.${opts.version.minor}`;
    }
  }

  if (opts.channel) {
    process.env.CHANNEL = opts.channel.replace('maint/', '');
  }

  const metadataFile = path.join(await tmp, 'metadata.json');
  const args = [
    'buildx',
    'bake',
    '--file',
    file,
    '--metadata-file',
    metadataFile,
  ];

  if (opts.platform) {
    console.log(`Using platform: ${opts.platform}`);
    args.push('--set', `settings.platform=${opts.platform}`);
  }

  if (opts.args?.length) {
    console.log(`Using args: ${opts.args.join(' ')}`);
    args.push(...opts.args);
  }

  args.push(target);

  try {
    await run('docker', args, { tries: opts.tries, delay: opts.delayMs });
  } catch (error) {
    throw new DockerBakeError(error instanceof Error ? error.message : String(error));
  }

  const meta = JSON.parse(await fs.readFile(metadataFile, 'utf8'));
  logger.debug({ meta }, 'metadata');

  return meta;
}

/**
 * Signs an image with cosign, retrying a failed signing a few times.
 */
export async function sign(image: string): Promise<void> {
  logger.info(`Signing ${image} ...`);
  await run('cosign', ['sign', '--yes', image], { tries: 2, delay: 10_000 });
}
