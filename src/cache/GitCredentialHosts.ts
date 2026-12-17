import { credentialHostOf } from "../gitCredential/hosts";
import { PublicKeys } from "../persistence/PersistenceKeys";
import type { Persistence } from "../providers";
import { mutatePublic } from "../persistence/lockedMutation";

/**
 * What proved a recorded host: a script pull that reached its git proxy with the stored token, or the gateway
 * vouching that it is one of the caller's sites.
 * @lastreviewed null
 */
export type GitCredentialHostProof = "script-pull" | "gateway";

/**
 * One recorded tenant host: when it was recorded, and what proved it (a record without `proof`, from before 1.15.0,
 * was a script pull).
 * @lastreviewed null
 */
interface RecordedHost {
  readonly recordedAt: number;
  readonly proof?: GitCredentialHostProof;
  /**
   * For a `gateway` proof: the fingerprint of the token and gateway the vouch was for (see {@link record}).
   * @lastreviewed null
   */
  readonly vouchedFor?: string;
}

/**
 * A recorded host and what proved it.
 * @lastreviewed null
 */
export interface GitCredentialRecordedHost {
  readonly host: string;
  readonly proof: GitCredentialHostProof;
  /**
   * For a `gateway` proof, the fingerprint of the token and gateway the vouch was for, `null` when none was
   * recorded; always `null` for a script pull. Not a secret, but not the token either: a vouch holds only while the
   * stored token and gateway still give this fingerprint.
   * @lastreviewed null
   */
  readonly vouchedFor: string | null;
}

type RecordedHosts = Record<string, RecordedHost>;

function isRecordedHosts(value: unknown): value is RecordedHosts {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as RecordedHost).recordedAt === "number" &&
      [undefined, "script-pull", "gateway"].includes((entry as RecordedHost).proof) &&
      ["undefined", "string"].includes(typeof (entry as RecordedHost).vouchedFor)
  );
}

/**
 * The tenant hosts git's credential helper answers for, besides the gateway's: each one is recorded
 * with its proof, a script pull through that host's git proxy that succeeded with the stored token,
 * or the gateway vouching that the host is one of the caller's sites
 * ({@link GatewaySiteHostCheck}). Together with the gateway's host they are the hosts
 * {@link GitCredentialService} answers git's credential requests for without asking anyone.
 *
 * Nothing else is trusted for this. The org cache forgets a host after three days unused, and no
 * host rule (such as "any `*.bluestep.net`") is taken on faith: a host rule may route git's requests
 * to b6p, but only a pull that worked or the gateway's word puts a host here.
 *
 * Every read and write goes to persistence, never to a copy held in memory, so a recording made by
 * another process (the extension beside the CLI, say) is seen and kept. Each record or forget is
 * one locked read-modify-write ({@link mutatePublic}), so neither loses the other's change: within
 * the process always, and across processes where the persistence has a lock
 * (`SharedFilePersistence` does).
 * @lastreviewed null
 */
export class GitCredentialHosts {
  constructor(private readonly persistence: Persistence) {}

  /**
   * The recorded hosts, sorted. A malformed stored value reads as none.
   * @lastreviewed null
   */
  async hosts(): Promise<string[]> {
    return (await this.recorded()).map((recorded) => recorded.host);
  }

  /**
   * The recorded hosts with what proved each, sorted by host. A malformed stored value reads as none.
   * @lastreviewed null
   */
  async recorded(): Promise<GitCredentialRecordedHost[]> {
    return [...toMap(await this.persistence.get<unknown>(PublicKeys.GIT_CREDENTIAL_HOSTS)).entries()]
      .map(([host, entry]): GitCredentialRecordedHost => {
        const proof = entry.proof ?? "script-pull";
        return { host, proof, vouchedFor: proof === "gateway" ? (entry.vouchedFor ?? null) : null };
      })
      .sort((a, b) => (a.host < b.host ? -1 : a.host > b.host ? 1 : 0));
  }

  /**
   * Record the host of `url`, a URL a script pull just reached with the stored token (`proof`
   * `script-pull`, the default), or a site the gateway just vouched for (`gateway`, with
   * `vouchedFor`, the fingerprint of the token and gateway it vouched for, so the vouch is not
   * taken for another account's token). A URL that is not https or carries credentials is not
   * recorded. A host already recorded by a script pull keeps that proof.
   * @returns whether the host is now recorded
   * @lastreviewed null
   */
  async record(
    url: string | URL,
    proof: GitCredentialHostProof = "script-pull",
    vouchedFor?: string
  ): Promise<boolean> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return false;
    }
    const host = credentialHostOf(parsed);
    if (host === null) {
      return false;
    }
    return this.mutate((recorded) => {
      const kept = recorded.get(host)?.proof ?? (recorded.has(host) ? "script-pull" : undefined);
      recorded.set(
        host,
        kept === "script-pull" || proof === "script-pull"
          ? { recordedAt: Date.now(), proof: "script-pull" }
          : { recordedAt: Date.now(), proof, vouchedFor }
      );
      return true;
    });
  }

  /**
   * Forget `host`, so it is no longer answered for.
   * @returns whether it was recorded
   * @lastreviewed null
   */
  async forget(host: string): Promise<boolean> {
    return this.mutate((recorded) => recorded.delete(host));
  }

  /**
   * One read-modify-write of the stored map through {@link mutatePublic}: queued in this process
   * across every instance on the same persistence, and under the persistence's lock across
   * processes when it has one.
   * @lastreviewed null
   */
  private mutate(change: (recorded: Map<string, RecordedHost>) => boolean): Promise<boolean> {
    return mutatePublic(this.persistence, PublicKeys.GIT_CREDENTIAL_HOSTS, (current) => {
      const recorded = toMap(current);
      const changed = change(recorded);
      return { changed, next: Object.fromEntries(recorded) as RecordedHosts, result: changed };
    });
  }
}

function toMap(stored: unknown): Map<string, RecordedHost> {
  return new Map(isRecordedHosts(stored) ? Object.entries(stored) : []);
}
