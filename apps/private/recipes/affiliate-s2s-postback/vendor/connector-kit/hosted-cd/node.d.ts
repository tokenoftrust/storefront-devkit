import type { HostedReleaseDigestsResult } from '../index.js';

/**
 * Walk a hosted-app artifact directory in Node.js (single-pass read; refuses symlinks,
 * special files, dotfiles, disallowed sidecars, and path escapes) and compute all four
 * canonical hosted-app release digests.
 */
export function computeHostedReleaseDigests(artifactDir: string): Promise<HostedReleaseDigestsResult>;
