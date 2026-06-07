/**
 * Node-only {@link GitProvider} backed by the `git` CLI, for reconstructing the
 * model as-of a ref in *local mode* (the repo is checked out on the studio host
 * under HERMES_WORKSPACE_DIR). Mirrors `@sylang/index/git`'s NodeGitProvider.
 *
 * In remote/cloud mode the repo is not on this host and git access goes through
 * the hermes-adapter proxy, which does not expose file-content-at-ref; callers
 * detect that case and degrade gracefully (see api/sylang/model-asof.ts).
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GitProvider } from './as-of'

const exec = promisify(execFile)

/** A {@link GitProvider} that shells out to `git` in a working directory. */
export class CliGitProvider implements GitProvider {
  constructor(private readonly repoDir: string) {}

  private async git(args: string[]): Promise<string> {
    const { stdout } = await exec('git', ['-c', 'core.quotePath=false', ...args], {
      cwd: this.repoDir,
      maxBuffer: 256 * 1024 * 1024,
    })
    return stdout
  }

  async resolveRef(ref: string): Promise<string> {
    return (await this.git(['rev-parse', `${ref}^{commit}`])).trim()
  }

  async listFiles(ref: string): Promise<string[]> {
    const out = await this.git(['ls-tree', '-r', '--name-only', ref])
    return out.split('\n').map((s) => s.trim()).filter((s) => s.length > 0)
  }

  async readFileAtRef(ref: string, path: string): Promise<string | null> {
    try {
      return await this.git(['show', `${ref}:${path}`])
    } catch {
      // Path absent at this ref (added later / never existed).
      return null
    }
  }

  /** List tags (newest first). Used to populate the release selector. */
  async listTags(): Promise<string[]> {
    try {
      const out = await this.git(['tag', '--sort=-creatordate'])
      return out.split('\n').map((s) => s.trim()).filter((s) => s.length > 0)
    } catch {
      return []
    }
  }

  /** True when the directory is a usable git work tree. */
  async isRepo(): Promise<boolean> {
    try {
      await this.git(['rev-parse', '--is-inside-work-tree'])
      return true
    } catch {
      return false
    }
  }
}
