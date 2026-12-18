// Node-only filesystem helper for hosted-app CD artifact digest computation.
// NEVER imported by ../index.js — import explicitly from 'storefront-connector-kit/hosted-cd/node'.

import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { computeHostedReleaseDigestsFromEntries, validateArtifactFilePath } from './index.js';

function createNodeCdError(code, message) {
  const err = new Error(`[${code}] ${message}`);
  err.code = code;
  return err;
}

function isOutsideRelative(rel) {
  return rel === '..' || rel.startsWith('../') || rel.startsWith('..\\') || isAbsolute(rel);
}

function isInsideDir(root, target) {
  return !isOutsideRelative(relative(resolve(root), resolve(target)));
}

/**
 * Walk a hosted-app artifact directory safely in a single pass (refusing symlinks,
 * path escapes, dotfiles, and non-regular files) and compute all 4 canonical release digests.
 */
export async function computeHostedReleaseDigests(artifactDir) {
  if (typeof artifactDir !== 'string' || !artifactDir.trim()) {
    throw createNodeCdError('missing_artifact_dir', 'artifactDir is required');
  }

  const resolvedRoot = resolve(artifactDir);
  let rootStat;
  try {
    rootStat = lstatSync(resolvedRoot);
  } catch (err) {
    throw createNodeCdError(
      'invalid_artifact_dir',
      `Artifact directory is not readable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw createNodeCdError('invalid_artifact_dir', 'Artifact directory must be a real directory (symlinks forbidden)');
  }
  const canonicalRoot = realpathSync(resolvedRoot);

  const entries = [];

  function visit(currentDir) {
    const dirEntries = readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of dirEntries) {
      const fullPath = join(currentDir, entry.name);
      if (!isInsideDir(resolvedRoot, fullPath)) {
        throw createNodeCdError('path_traversal_refused', `Artifact path escapes root: '${entry.name}'`);
      }
      const st = lstatSync(fullPath);
      if (st.isSymbolicLink()) {
        throw createNodeCdError(
          'symlink_forbidden',
          `Symlink forbidden inside artifact directory: '${relative(resolvedRoot, fullPath)}'`,
        );
      }
      const realEntry = realpathSync(fullPath);
      if (!isInsideDir(canonicalRoot, realEntry)) {
        throw createNodeCdError('path_traversal_refused', `Realpath escapes artifact directory: '${entry.name}'`);
      }
      if (st.isDirectory()) {
        if (entry.name.startsWith('.')) {
          throw createNodeCdError(
            'disallowed_artifact_file',
            `Dot-directory is forbidden inside artifact directory: '${relative(resolvedRoot, fullPath)}'`,
          );
        }
        visit(fullPath);
      } else if (st.isFile()) {
        const relPath = relative(resolvedRoot, fullPath).split(sep).join('/');
        if (isOutsideRelative(relPath)) {
          throw createNodeCdError('path_traversal_refused', `Relative path escapes artifact root: '${relPath}'`);
        }
        validateArtifactFilePath(relPath);
        const raw = readFileSync(fullPath);
        const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        entries.push({ path: relPath, bytes });
      } else {
        throw createNodeCdError(
          'unsupported_artifact_entry',
          `Unsupported non-regular file inside artifact: '${entry.name}'`,
        );
      }
    }
  }

  visit(resolvedRoot);
  return computeHostedReleaseDigestsFromEntries(entries);
}
