import { network } from "hardhat";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as fsSync from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { formatEther, isAddress, getAddress } from "viem";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const MIN_RECOMMENDED_BALANCE_WEI = 100_000_000_000_000n; // 0.0001 OKB (deployment cost is ~0.000043 OKB)

export interface ValidatedNetwork {
  networkName: string;
  chainId: number;
  isTestnet: boolean;
  isLocal: boolean;
}

/**
 * Validates the targeted deployment network and chain ID against strict allowlist rules.
 * Runs prior to any wallet verification or transaction dispatch.
 */
export function validateDeploymentNetwork(
  networkName: string,
  chainId: number | bigint
): ValidatedNetwork {
  const numericChainId = Number(chainId);

  // 1. Explicitly forbid X Layer Mainnet (Chain ID 196) and any production/mainnet network
  if (numericChainId === 196 || networkName.toLowerCase().includes("mainnet")) {
    throw new Error(
      `UNAUTHORIZED_NETWORK: Production network detected (name: "${networkName}", chain ID: ${numericChainId}). Deployments to X Layer Mainnet or any production network are strictly forbidden by vault policy.`
    );
  }

  // 2. Strict allowlist check
  if (networkName === "xlayerTestnet") {
    if (numericChainId !== 1952) {
      throw new Error(
        `CHAIN_ID_MISMATCH: Configured network is "xlayerTestnet" but RPC returned Chain ID ${numericChainId}. Expected 1952. Deployment halted.`
      );
    }
    return {
      networkName,
      chainId: numericChainId,
      isTestnet: true,
      isLocal: false,
    };
  }

  if (networkName === "localhost" || networkName === "default") {
    if (numericChainId !== 31337) {
      throw new Error(
        `CHAIN_ID_MISMATCH: Local simulation network "${networkName}" returned Chain ID ${numericChainId}. Expected 31337 for local Hardhat node. Deployment halted.`
      );
    }
    return {
      networkName,
      chainId: numericChainId,
      isTestnet: false,
      isLocal: true,
    };
  }

  // Any other network name or chain ID
  throw new Error(
    `UNAUTHORIZED_NETWORK: Network "${networkName}" with Chain ID ${numericChainId} is not permitted. Only "xlayerTestnet" (Chain ID 1952) and local simulation (Chain ID 31337) are allowed.`
  );
}

/**
 * Deployment variant and record separation (Milestone 7.6G, Finding 1;
 * v1 testnet closure approved after the final 7.6 review).
 *
 * - v1 testnet -> deployments/xlayer-testnet.json is the ORIGINAL v1
 *   deployment record. It is preserved, never redeployed: new v1 testnet
 *   deployments are NOT supported through this script, and
 *   DEPLOY_VARIANT=v1 on testnet fails closed before any deployment or
 *   record write, regardless of whether that record exists, is valid, or
 *   is empty/corrupted (see assertDeploymentTargetAllowed).
 * - v2 testnet -> deployments/xlayer-testnet-v2.json (separate record)
 * Local simulation always uses deployments/hardhat-simulated.json and is
 * unaffected by the v1 testnet closure.
 *
 * The variant is chosen with DEPLOY_VARIANT=v1|v2. On testnet the variant
 * is REQUIRED (no default) so an operator can never deploy v2 code into
 * the v1 record by omission. FORCE_DEPLOY only ever applies to the record
 * file resolved for the selected variant — in v2 mode it cannot touch the
 * v1 record — and it can never authorize a v1 testnet deployment or an
 * overwrite of the v1 record itself (see isForceOverwriteAllowed).
 */
export type DeployVariant = "v1" | "v2";

export interface DeploymentTarget {
  variant: DeployVariant;
  vaultVersion: 1 | 2;
  recordFilename: string;
  frontendEnvVar: string;
}

export function resolveDeploymentTarget(
  isTestnet: boolean,
  variantEnv: string | undefined
): DeploymentTarget {
  const raw = variantEnv?.trim().toLowerCase();
  let variant: DeployVariant;
  if (raw === undefined || raw === "") {
    if (isTestnet) {
      throw new Error(
        "DEPLOY_VARIANT_REQUIRED: Set DEPLOY_VARIANT=v2 for testnet deployments. " +
          "v2 writes deployments/xlayer-testnet-v2.json. DEPLOY_VARIANT=v1 is refused on testnet: " +
          "the original v1 deployment (deployments/xlayer-testnet.json) is preserved, not redeployed."
      );
    }
    variant = "v1";
  } else if (raw === "v1" || raw === "v2") {
    variant = raw;
  } else {
    throw new Error(
      `DEPLOY_VARIANT_INVALID: DEPLOY_VARIANT must be "v1" or "v2", got "${variantEnv}".`
    );
  }

  if (!isTestnet) {
    return {
      variant,
      vaultVersion: variant === "v2" ? 2 : 1,
      recordFilename: "hardhat-simulated.json",
      frontendEnvVar:
        variant === "v2"
          ? "NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS_V2"
          : "NEXT_PUBLIC_LOCAL_FACTORY_ADDRESS",
    };
  }

  return variant === "v2"
    ? {
        variant,
        vaultVersion: 2,
        recordFilename: "xlayer-testnet-v2.json",
        frontendEnvVar: "NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS_V2",
      }
    : {
        variant,
        vaultVersion: 1,
        recordFilename: "xlayer-testnet.json",
        frontendEnvVar: "NEXT_PUBLIC_XLAYER_FACTORY_ADDRESS",
      };
}

/**
 * Defense-in-depth: a v2 deployment must never resolve its output path to
 * the v1 testnet record, regardless of how the target was constructed.
 */
export function assertRecordPathSafe(target: DeploymentTarget, outputPath: string): void {
  const base = outputPath.split(/[\\/]/).pop();
  if (target.variant === "v2" && base === "xlayer-testnet.json") {
    throw new Error(
      "V2_RECORD_PATH_VIOLATION: A v2 deployment must never write to deployments/xlayer-testnet.json (the v1 record). Aborting."
    );
  }
  if (target.recordFilename !== base) {
    throw new Error(
      `DEPLOYMENT_RECORD_MISMATCH: Resolved record "${base}" does not match the target record "${target.recordFilename}". Aborting.`
    );
  }
}

/**
 * The original v1 testnet record is immutable through this script
 * (approved 7.6G Finding 1 fix): FORCE_DEPLOY is honored for the v2 record
 * and the local simulator record, but it can NEVER authorize overwriting
 * deployments/xlayer-testnet.json. There is no in-script v1 testnet
 * redeploy path at all — see assertDeploymentTargetAllowed.
 */
export function isForceOverwriteAllowed(target: DeploymentTarget): boolean {
  return target.recordFilename !== "xlayer-testnet.json";
}

/**
 * Fail-closed v1 testnet closure: a target that resolves to the original
 * v1 testnet record is refused outright. New v1 testnet deployments are
 * not supported through this script — the existing v1 deployment is
 * preserved, not redeployed. This refusal does not depend on the state of
 * deployments/xlayer-testnet.json: it applies whether that file exists,
 * is valid, is empty, or is corrupted, and FORCE_DEPLOY cannot bypass it.
 * Only the testnet v1 target resolves to "xlayer-testnet.json"; the v2
 * testnet target and every local target are unaffected.
 */
export function assertDeploymentTargetAllowed(target: DeploymentTarget): void {
  if (!isForceOverwriteAllowed(target)) {
    throw new Error(
      "V1_TESTNET_DEPLOYMENT_REFUSED: New v1 deployments on X Layer Testnet are not supported through this script. " +
        `deployments/${target.recordFilename} is the original v1 deployment record and is immutable through this script — ` +
        "FORCE_DEPLOY cannot bypass this protection. OVERWRITE_PREVENTED: the existing v1 deployment is preserved, not redeployed. " +
        "For a new testnet deployment, use DEPLOY_VARIANT=v2 (record: deployments/xlayer-testnet-v2.json)."
    );
  }
}

/**
 * Overwrite decision for an existing deployment record, extracted from
 * main() so it is unit-testable. Returns "proceed" when there is nothing
 * to protect or a forced overwrite is allowed ("proceed-forced"); throws
 * otherwise. A v1 testnet target is refused unconditionally, whatever the
 * record state (missing, valid, empty, or corrupted) — that check runs
 * before the record is even inspected.
 */
export function checkOverwriteGuard(
  target: DeploymentTarget,
  existingRecord: { factoryAddress?: unknown } | null,
  forceDeploy: boolean,
): "proceed" | "proceed-forced" {
  // Fail closed for the v1 testnet target regardless of record state.
  assertDeploymentTargetAllowed(target);

  const factoryAddress = existingRecord?.factoryAddress;
  const hasValidRecord =
    typeof factoryAddress === "string" &&
    isAddress(factoryAddress) &&
    factoryAddress !== ZERO_ADDRESS;
  if (!hasValidRecord) return "proceed";

  if (!forceDeploy) {
    throw new Error(
      `OVERWRITE_PREVENTED: Existing deployment record found at ${target.recordFilename} with Factory: ${factoryAddress}. Deployment halted to prevent accidental overwrite. Set FORCE_DEPLOY=true if re-deployment is explicitly intended.`
    );
  }
  return "proceed-forced";
}

/**
 * Deployment-readiness hardening (post-7.6 audit, approved by Olamide).
 *
 * 1. Git checkpoint: the deployment record must name the exact commit
 *    being deployed, derived from the repository HEAD — never a hardcoded
 *    or guessed value. Testnet deployments refuse a dirty tree; local
 *    deployments warn only. HEAD and cleanliness are re-verified
 *    immediately before the first deployment transaction.
 * 2. Compilation profile: deployment uses the reviewed DEFAULT Hardhat
 *    build profile (solc 0.8.34, optimizer disabled). Build-info showing
 *    any other configuration (e.g. the optimizer-enabled production
 *    profile) fails closed.
 * 3. Bytecode verification: on-chain runtime bytecode must EQUAL the
 *    selected build's artifact bytecode (with the factory's immutable
 *    implementation-address slots verified and masked), not merely exist.
 * 4. Initializer lock: only a decoded InvalidInitialization revert counts
 *    as proof of the lock. Success or an inconclusive (RPC/transport)
 *    outcome fails verification.
 *
 * Follow-up hardening (final review): profile validation is strict
 * (EVM version must be verifiably present and exactly "osaka"); every
 * source embedded in the selected build-info is compared byte-for-byte
 * against disk (source-to-artifact provenance); the initializer
 * classification is bound to the exact initialize() call on the exact
 * implementation address, including the raw error selector when
 * available; and the factory/implementation immutable layout must match
 * the verified layout exactly.
 */

export type GitCommandRunner = (args: string[]) => string;

const REPO_ROOT = path.resolve(__dirname, "..");

export function runGitCommand(args: string[]): string {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export interface GitCheckpoint {
  commit: string;
  dirty: boolean;
}

/** Resolve the repository HEAD and working-tree status. Throws
 *  GIT_CHECKPOINT_UNAVAILABLE when either cannot be determined reliably. */
export function resolveGitCheckpoint(runGit: GitCommandRunner = runGitCommand): GitCheckpoint {
  let headRaw: string;
  let statusRaw: string;
  try {
    headRaw = runGit(["rev-parse", "HEAD"]);
    statusRaw = runGit(["status", "--porcelain"]);
  } catch (err) {
    throw new Error(
      `GIT_CHECKPOINT_UNAVAILABLE: Could not determine the repository HEAD and working-tree status via git (${err instanceof Error ? err.message : String(err)}). Refusing to deploy without a reliable git checkpoint.`
    );
  }
  const commit = headRaw.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new Error(
      `GIT_CHECKPOINT_UNAVAILABLE: git rev-parse HEAD returned "${headRaw.trim()}", which is not a full commit hash. Refusing to deploy without a reliable git checkpoint.`
    );
  }
  return { commit, dirty: statusRaw.trim().length > 0 };
}

/** Testnet deployments fail closed on a dirty tree; local deployments
 *  warn only and are never blocked by uncommitted changes. */
export function assertGitCheckpointForDeployment(
  checkpoint: GitCheckpoint,
  isTestnet: boolean
): "clean" | "dirty-warned" {
  if (!checkpoint.dirty) return "clean";
  if (isTestnet) {
    throw new Error(
      "REPO_DIRTY: The working tree has uncommitted changes. Testnet deployments require a clean tree so the deployment record's gitCheckpoint is exactly the code being deployed. Commit or stash all changes first."
    );
  }
  console.warn(
    "[WARNING] Working tree is dirty; local deployment continues and will record the current HEAD as its gitCheckpoint."
  );
  return "dirty-warned";
}

/** Re-verify, immediately before the first deployment transaction, that
 *  HEAD is unchanged and (on testnet) the tree is still clean. */
export function assertGitCheckpointUnchanged(
  initial: GitCheckpoint,
  current: GitCheckpoint,
  isTestnet: boolean
): void {
  if (current.commit !== initial.commit) {
    throw new Error(
      `GIT_HEAD_CHANGED: HEAD moved from ${initial.commit} to ${current.commit} during deployment preparation. Aborting before any deployment transaction so the record cannot name the wrong commit.`
    );
  }
  if (isTestnet && current.dirty) {
    throw new Error(
      "REPO_DIRTY: The working tree became dirty during deployment preparation. Aborting before any deployment transaction."
    );
  }
}

export const EXPECTED_BUILD_PROFILE = {
  profileName: "default",
  solcVersion: "0.8.34",
  optimizerEnabled: false,
  evmVersion: "osaka",
} as const;

export interface ImmutableSlotRef {
  start: number;
  length: number;
}

export interface BuildInfoSource {
  path: string;
  content: string | null;
}

export interface BuildInfoEntry {
  solcVersion: string;
  optimizerEnabled: boolean;
  evmVersion?: string;
  factory: { deployedBytecode: string; immutableReferences: ImmutableSlotRef[] } | null;
  implementation: { deployedBytecode: string; immutableReferences: ImmutableSlotRef[] } | null;
  sources: BuildInfoSource[];
}

/**
 * Flatten a build-info immutableReferences map. STRICT (final review):
 * malformed structures fail closed — a group that is not an array, or a
 * reference whose start/length are not integers with start >= 0 and
 * length > 0, throws instead of being silently dropped. An absent map
 * (undefined or null) legitimately means "no immutables".
 */
export function flattenImmutableReferences(raw: unknown): ImmutableSlotRef[] {
  if (raw === undefined || raw === null) return [];
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("IMMUTABLE_LAYOUT_UNEXPECTED: Malformed immutableReferences in build-info (expected an object map).");
  }
  const refs: ImmutableSlotRef[] = [];
  for (const list of Object.values(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) {
      throw new Error("IMMUTABLE_LAYOUT_UNEXPECTED: Malformed immutableReferences group in build-info (expected an array).");
    }
    for (const r of list) {
      const start = (r as any)?.start;
      const length = (r as any)?.length;
      if (!r || typeof r !== "object" || !Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length <= 0) {
        throw new Error(
          `IMMUTABLE_LAYOUT_UNEXPECTED: Malformed immutable reference in build-info: ${JSON.stringify(r)}. Refusing to guess the immutable layout.`
        );
      }
      refs.push({ start, length });
    }
  }
  return refs.sort((a, b) => a.start - b.start);
}

/**
 * Select the ONE build-info entry that contains BOTH the factory and the
 * implementation artifacts AND matches the expected default-profile
 * compiler configuration. Selection never assumes a single build-info
 * file: entries lacking either artifact are ignored; entries with the
 * artifacts but a different compiler configuration are a profile
 * mismatch; zero or multiple matching entries fail closed.
 */
export function selectDeploymentBuildInfo(entries: BuildInfoEntry[]): BuildInfoEntry {
  const withArtifacts = entries.filter((e) => e.factory !== null && e.implementation !== null);
  if (withArtifacts.length === 0) {
    throw new Error(
      "BUILD_INFO_NOT_FOUND: No build-info entry contains both the SignatureVaultFactory and SignatureVault artifacts. Compile the project with the default build profile first (see DEPLOYMENT_RUNBOOK.md)."
    );
  }
  const matching = withArtifacts.filter(
    (e) =>
      e.solcVersion === EXPECTED_BUILD_PROFILE.solcVersion &&
      e.optimizerEnabled === EXPECTED_BUILD_PROFILE.optimizerEnabled &&
      // Strict (follow-up hardening): the EVM version must be verifiably
      // present and exactly the expected one. Missing settings or missing
      // EVM metadata fail closed — genuine default-profile build-info
      // always records evmVersion.
      e.evmVersion === EXPECTED_BUILD_PROFILE.evmVersion
  );
  if (matching.length === 0) {
    throw new Error(
      `BUILD_PROFILE_MISMATCH: Build-info artifacts were not produced by the expected default profile (solc ${EXPECTED_BUILD_PROFILE.solcVersion}, optimizer ${EXPECTED_BUILD_PROFILE.optimizerEnabled ? "enabled" : "disabled"}, evmVersion ${EXPECTED_BUILD_PROFILE.evmVersion}). Refusing to deploy artifacts from another compilation profile (e.g. the optimizer-enabled production profile).`
    );
  }
  if (matching.length > 1) {
    throw new Error(
      "BUILD_INFO_AMBIGUOUS: More than one build-info entry matches the expected profile and contains both artifacts. Refusing to guess which build to deploy; clean and recompile with the default build profile (see DEPLOYMENT_RUNBOOK.md)."
    );
  }
  return matching[0];
}

/** Read every artifacts/build-info pair from disk and normalize it into
 *  BuildInfoEntry records for selectDeploymentBuildInfo. */
/**
 * Parse the optimizer flag from build-info settings. STRICT (final
 * review): an absent optimizer object, an absent `enabled`, or an
 * explicit boolean false all mean disabled (solc semantics — the real
 * default-profile build-info omits the optimizer key entirely). An
 * explicit boolean true means enabled. Anything else (non-object
 * optimizer, non-boolean `enabled`) is malformed and throws — it is
 * never silently interpreted as disabled.
 */
export function parseOptimizerEnabled(settings: unknown): boolean {
  if (settings === undefined || settings === null) return false;
  if (typeof settings !== "object") {
    throw new Error("BUILD_PROFILE_MISMATCH: Malformed build-info settings (expected an object).");
  }
  const optimizer = (settings as { optimizer?: unknown }).optimizer;
  if (optimizer === undefined || optimizer === null) return false;
  if (typeof optimizer !== "object" || Array.isArray(optimizer)) {
    throw new Error("BUILD_PROFILE_MISMATCH: Malformed optimizer metadata in build-info (expected an object).");
  }
  const enabled = (optimizer as { enabled?: unknown }).enabled;
  if (enabled === undefined) return false;
  if (typeof enabled !== "boolean") {
    throw new Error("BUILD_PROFILE_MISMATCH: Malformed optimizer metadata in build-info ('enabled' must be a boolean).");
  }
  return enabled;
}

export function loadBuildInfoEntries(buildInfoDir: string): BuildInfoEntry[] {
  const entries: BuildInfoEntry[] = [];
  if (!fsSync.existsSync(buildInfoDir)) return entries;
  const files = fsSync.readdirSync(buildInfoDir).filter((f) => f.endsWith(".json") && !f.endsWith(".output.json"));
  for (const file of files) {
    const base = path.join(buildInfoDir, file);
    const outputPath = base.replace(/\.json$/, ".output.json");
    if (!fsSync.existsSync(outputPath)) continue;
    let input: any;
    let output: any;
    try {
      input = JSON.parse(fsSync.readFileSync(base, "utf8"));
      output = JSON.parse(fsSync.readFileSync(outputPath, "utf8"));
    } catch {
      continue;
    }
    const findContract = (name: string) => {
      const found: Array<{ deployedBytecode: string; immutableReferences: ImmutableSlotRef[] }> = [];
      const groups = output?.output?.contracts ?? {};
      for (const source of Object.values(groups) as any[]) {
        const c = source?.[name];
        const db = c?.evm?.deployedBytecode;
        if (db && typeof db.object === "string") {
          found.push({
            deployedBytecode: db.object,
            immutableReferences: flattenImmutableReferences(db.immutableReferences),
          });
        }
      }
      if (found.length > 1) {
        throw new Error(
          `BUILD_INFO_AMBIGUOUS: Build-info ${file} contains more than one artifact named ${name}. Refusing to guess.`
        );
      }
      return found[0] ?? null;
    };
    const rawSources = input?.input?.sources;
    const sources: BuildInfoSource[] =
      rawSources && typeof rawSources === "object"
        ? Object.entries(rawSources).map(([p, v]) => ({
            path: p,
            content: typeof (v as any)?.content === "string" ? (v as any).content : null,
          }))
        : [];
    entries.push({
      solcVersion: typeof input?.solcVersion === "string" ? input.solcVersion : "",
      optimizerEnabled: parseOptimizerEnabled(input?.input?.settings),
      evmVersion: typeof input?.input?.settings?.evmVersion === "string" ? input.input.settings.evmVersion : undefined,
      factory: findContract("SignatureVaultFactory"),
      implementation: findContract("SignatureVault"),
      sources,
    });
  }
  return entries;
}

/**
 * Source-to-artifact provenance (follow-up hardening). A clean git tree
 * alone does NOT prove the compiled artifacts are fresh — artifacts/ is
 * git-ignored. The build-info input embeds the exact source text solc
 * consumed, so every embedded source is compared byte-for-byte against
 * the file on disk:
 * - "project/..." sources are the repository's own files, which the git
 *   checkpoint + clean-tree checks tie to the deployed commit.
 * - "npm/..." sources are dependencies, verified against the installed
 *   files under node_modules (whose versions are pinned by the lockfile);
 *   the "@version" suffix in the build-info path is stripped to locate
 *   the installed file.
 * Missing files, unmapped paths, duplicate paths, missing embedded
 * content, or any content mismatch fail closed.
 */
export function mapBuildInfoSourcePath(sourcePath: string): string | null {
  // Reject anything that is not a clean relative path with forward-slash
  // separators: absolute paths, backslashes (unsupported separator),
  // empty segments, and "." / ".." traversal segments all fail closed.
  if (
    typeof sourcePath !== "string" ||
    sourcePath.length === 0 ||
    sourcePath.startsWith("/") ||
    sourcePath.includes("\\") ||
    /^[a-zA-Z]:/.test(sourcePath)
  ) {
    return null;
  }
  const segments = sourcePath.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) return null;
  if (sourcePath.startsWith("project/")) {
    const rel = segments.slice(1);
    if (rel.length === 0) return null;
    return path.join(...rel);
  }
  if (sourcePath.startsWith("npm/")) {
    const parts = segments.slice(1);
    const stripVersion = (seg: string) => seg.replace(/@\d+\.\d+\.\d+.*$/, "");
    if (parts[0].startsWith("@") && parts.length >= 3) {
      parts[1] = stripVersion(parts[1]);
    } else if (parts.length >= 2) {
      parts[0] = stripVersion(parts[0]);
    } else {
      return null;
    }
    if (parts.some((p) => p === "")) return null;
    return path.join("node_modules", ...parts);
  }
  return null;
}

export interface SourceProvenanceResult {
  total: number;
  projectSources: number;
  dependencySources: number;
}

export function verifyBuildInfoSources(
  entry: BuildInfoEntry,
  readFile: (absolutePath: string) => string,
  repoRoot: string = REPO_ROOT
): SourceProvenanceResult {
  if (!entry.sources || entry.sources.length === 0) {
    throw new Error(
      "SOURCE_PROVENANCE_MISMATCH: The selected build-info embeds no source inputs, so artifact provenance cannot be verified. Refusing to deploy unverifiable artifacts."
    );
  }
  const seen = new Set<string>();
  let projectSources = 0;
  let dependencySources = 0;
  for (const source of entry.sources) {
    if (seen.has(source.path)) {
      throw new Error(`SOURCE_PROVENANCE_MISMATCH: Duplicate source path in build-info: ${source.path}.`);
    }
    seen.add(source.path);
    if (source.content === null) {
      throw new Error(`SOURCE_PROVENANCE_MISMATCH: Build-info source ${source.path} has no embedded content to verify.`);
    }
    const mapped = mapBuildInfoSourcePath(source.path);
    if (mapped === null) {
      throw new Error(`SOURCE_PROVENANCE_MISMATCH: Cannot map build-info source path to a file on disk: ${source.path}.`);
    }
    // Containment (defense in depth): the resolved path must remain
    // inside the repository root — and dependency sources inside
    // node_modules specifically — before anything is read.
    const resolved = path.resolve(repoRoot, mapped);
    const rootWithSep = path.resolve(repoRoot) + path.sep;
    const modulesRoot = path.resolve(repoRoot, "node_modules") + path.sep;
    const isDependency = source.path.startsWith("npm/");
    if (!resolved.startsWith(rootWithSep) || (isDependency && !resolved.startsWith(modulesRoot))) {
      throw new Error(`SOURCE_PROVENANCE_MISMATCH: Resolved source path escapes its intended root: ${source.path}.`);
    }
    let onDisk: string;
    try {
      onDisk = readFile(resolved);
    } catch {
      throw new Error(`SOURCE_PROVENANCE_MISMATCH: Source file for ${source.path} is missing on disk (expected at ${mapped}). The artifacts may be stale or foreign.`);
    }
    if (onDisk !== source.content) {
      throw new Error(
        `SOURCE_PROVENANCE_MISMATCH: Build-info source ${source.path} differs from the file on disk at ${mapped}. The artifacts were compiled from different source contents (stale or foreign build). Recompile from a clean tree with the default build profile.`
      );
    }
    if (source.path.startsWith("project/")) projectSources++;
    else dependencySources++;
  }
  return { total: entry.sources.length, projectSources, dependencySources };
}

/**
 * Expected immutable layout (follow-up hardening), a property of the
 * default-profile build of the current contracts: the factory's runtime
 * bytecode carries exactly two 32-byte immutable slots holding the
 * implementation address (byte offsets 226 and 820), and the
 * implementation carries none. verifyRuntimeBytecode masks whatever the
 * artifact declares; this assertion stops an unexpected layout from
 * being silently accommodated. If the contracts change, these constants
 * and their review must be revisited — that tripwire is intentional.
 */
export const EXPECTED_FACTORY_IMMUTABLE_REFERENCES: ImmutableSlotRef[] = [
  { start: 226, length: 32 },
  { start: 820, length: 32 },
];

export function assertImmutableLayout(entry: BuildInfoEntry): void {
  if (!entry.factory || !entry.implementation) {
    throw new Error("IMMUTABLE_LAYOUT_UNEXPECTED: Build-info is missing the factory or implementation artifact.");
  }
  const actual = [...entry.factory.immutableReferences].sort((a, b) => a.start - b.start);
  const expected = EXPECTED_FACTORY_IMMUTABLE_REFERENCES;
  const matches =
    actual.length === expected.length &&
    actual.every((r, i) => r.start === expected[i].start && r.length === expected[i].length);
  if (!matches) {
    throw new Error(
      `IMMUTABLE_LAYOUT_UNEXPECTED: Factory immutable references ${JSON.stringify(actual)} do not match the expected layout ${JSON.stringify(expected)}. Refusing to deploy an artifact with an unverified immutable layout.`
    );
  }
  if (entry.implementation.immutableReferences.length !== 0) {
    throw new Error(
      `IMMUTABLE_LAYOUT_UNEXPECTED: Implementation artifact carries ${entry.implementation.immutableReferences.length} immutable reference(s); expected zero.`
    );
  }
}

function normalizeHex(hex: string): string {
  const h = hex.toLowerCase();
  return h.startsWith("0x") ? h.slice(2) : h;
}

/**
 * Exact runtime-bytecode verification. The bytes covered by immutable
 * references are verified separately (they must contain exactly the
 * expected implementation address, zero-padded to the slot length) and
 * masked out of both bytecodes; every remaining byte must be identical.
 * Throws POST_DEPLOY_CHECK_FAILED on any mismatch.
 */
export function verifyRuntimeBytecode(
  label: string,
  onChainBytecode: string,
  artifactBytecode: string,
  immutableReferences: ImmutableSlotRef[],
  expectedImplementationAddress: string
): void {
  const onChain = normalizeHex(onChainBytecode);
  const artifact = normalizeHex(artifactBytecode);
  if (onChain.length !== artifact.length) {
    throw new Error(
      `POST_DEPLOY_CHECK_FAILED: ${label} runtime bytecode length mismatch: on-chain ${onChain.length / 2} bytes vs artifact ${artifact.length / 2} bytes.`
    );
  }
  const expectedSlot = normalizeHex(expectedImplementationAddress).padStart(64, "0");
  const mask = (hex: string): string => {
    const chars = hex.split("");
    for (const ref of immutableReferences) {
      const s = ref.start * 2;
      const e = (ref.start + ref.length) * 2;
      if (e > chars.length) {
        throw new Error(
          `POST_DEPLOY_CHECK_FAILED: ${label} immutable reference [${ref.start}, +${ref.length}) lies outside the artifact bytecode.`
        );
      }
      for (let i = s; i < e; i++) chars[i] = "0";
    }
    return chars.join("");
  };
  for (const ref of immutableReferences) {
    const s = ref.start * 2;
    const e = (ref.start + ref.length) * 2;
    if (onChain.slice(s, e) !== expectedSlot.slice(expectedSlot.length - ref.length * 2)) {
      throw new Error(
        `POST_DEPLOY_CHECK_FAILED: ${label} immutable slot at byte ${ref.start} does not contain the implementation address ${expectedImplementationAddress}.`
      );
    }
  }
  const maskedOnChain = mask(onChain);
  const maskedArtifact = mask(artifact);
  if (maskedOnChain !== maskedArtifact) {
    let firstDiff = 0;
    while (firstDiff < maskedOnChain.length && maskedOnChain[firstDiff] === maskedArtifact[firstDiff]) firstDiff++;
    throw new Error(
      `POST_DEPLOY_CHECK_FAILED: ${label} runtime bytecode does not match the selected build artifact (first difference at byte ${Math.floor(firstDiff / 2)}).`
    );
  }
}

export type InitializeLockOutcome = "locked" | "inconclusive";

/** Selector of the Initializable InvalidInitialization() error. */
export const INVALID_INITIALIZATION_SELECTOR = "0xf92ee8a9";

/**
 * Classify a failed initialize() simulation (follow-up hardening: bound
 * to the exact call). In viem's real error shape the call identity and
 * the decoded revert live on DIFFERENT nodes of one chain:
 * ContractFunctionExecutionError carries functionName/contractAddress,
 * its ContractFunctionRevertedError cause carries the decoded error
 * (data.errorName) and the raw revert bytes. "locked" therefore
 * requires, within a single chain: a node identifying THIS call
 * (functionName "initialize", the exact implementation address), a
 * ContractFunctionRevertedError node whose decoded error is
 * InvalidInitialization, and — when raw revert data is present — the
 * matching 4-byte selector. Any conflicting identity (a different
 * function or address named anywhere in the chain), a selector
 * mismatch, or a missing identity fails closed as inconclusive, as do
 * RPC/transport failures and undecoded reverts. An InvalidInitialization
 * name floating in an unrelated error object does NOT count.
 */
export function classifyInitializeError(err: unknown, expectedContractAddress: string): InitializeLockOutcome {
  const expected = expectedContractAddress.toLowerCase();
  let sawCallIdentity = false;
  let sawExpectedRevert = false;
  let cur: unknown = err;
  for (let depth = 0; depth < 8 && cur !== null && typeof cur === "object"; depth++) {
    const node = cur as {
      name?: unknown;
      functionName?: unknown;
      contractAddress?: unknown;
      data?: unknown;
      raw?: unknown;
    };
    if (typeof node.functionName === "string") {
      if (node.functionName !== "initialize") return "inconclusive";
      if (typeof node.contractAddress === "string" && node.contractAddress.toLowerCase() === expected) {
        sawCallIdentity = true;
      }
    }
    if (typeof node.contractAddress === "string" && node.contractAddress.toLowerCase() !== expected) {
      return "inconclusive";
    }
    const data = node.data;
    if (
      node.name === "ContractFunctionRevertedError" &&
      data !== null &&
      typeof data === "object" &&
      (data as { errorName?: unknown }).errorName === "InvalidInitialization"
    ) {
      // Raw revert data, when present (any non-empty value other than
      // the empty-data marker "0x"), must be well-formed hex carrying
      // the full 4-byte selector, and the selector must match. Malformed
      // or truncated raw data never counts as proof.
      if (typeof node.raw === "string" && node.raw !== "" && node.raw !== "0x") {
        if (
          !/^0x[0-9a-fA-F]+$/.test(node.raw) ||
          node.raw.length < 10 ||
          (node.raw.length - 2) % 2 !== 0 // odd-length hex payload is malformed
        ) {
          return "inconclusive";
        }
        if (node.raw.slice(0, 10).toLowerCase() !== INVALID_INITIALIZATION_SELECTOR) {
          return "inconclusive";
        }
      } else if (node.raw !== undefined && node.raw !== null && typeof node.raw !== "string") {
        return "inconclusive";
      }
      sawExpectedRevert = true;
    }
    cur = (cur as { cause?: unknown }).cause;
  }
  return sawCallIdentity && sawExpectedRevert ? "locked" : "inconclusive";
}

export async function main() {
  console.log("============================================================");
  console.log("SIGNATURE Factory Deployment Script (Hardhat 3 + viem)");
  console.log("============================================================");

  const connection = await network.create();
  const { viem, networkName } = connection;
  const publicClient = await viem.getPublicClient();

  const chainId = await publicClient.getChainId();

  console.log(`Configured Network:  ${networkName}`);
  console.log(`Target Chain ID:     ${chainId}`);

  // 1. Strict Network Guard (runs before deployer check and before any transaction)
  const { isTestnet, isLocal } = validateDeploymentNetwork(networkName, chainId);

  // 1b. Git Checkpoint (hardening): resolve HEAD + tree status before
  // anything else can happen. Testnet refuses a dirty tree; local warns.
  const gitCheckpoint = resolveGitCheckpoint();
  assertGitCheckpointForDeployment(gitCheckpoint, isTestnet);
  console.log(`Git Checkpoint:      ${gitCheckpoint.commit}${gitCheckpoint.dirty ? " (dirty tree)" : ""}`);

  const [deployer] = await viem.getWalletClients();

  if (!deployer) {
    throw new Error(
      "No deployer wallet client available. For X Layer Testnet, set DEPLOYER_PRIVATE_KEY in your environment."
    );
  }

  const deployerAddress = deployer.account.address;
  const initialBalance = await publicClient.getBalance({ address: deployerAddress });

  console.log(`Deployer Address:    ${deployerAddress}`);
  console.log(`Deployer Balance:    ${formatEther(initialBalance)} OKB/ETH (${initialBalance.toString()} wei)`);

  // 2. Balance Sufficiency Check
  if (isTestnet && initialBalance < MIN_RECOMMENDED_BALANCE_WEI) {
    throw new Error(
      `INSUFFICIENT_FUNDS: Deployer balance is ${formatEther(initialBalance)} OKB. Minimum required for deployment is 0.0001 OKB. Please fund ${deployerAddress} from the X Layer Testnet faucet.`
    );
  }

  // 3. Existing Deployment Record Overwrite Safeguard
  const deploymentsDir = path.resolve(__dirname, "..", "deployments");
  await fs.mkdir(deploymentsDir, { recursive: true });

  // Variant-scoped record (7.6G Finding 1): v2 testnet deployments write
  // ONLY deployments/xlayer-testnet-v2.json; the v1 record is never opened
  // for writing in v2 mode, and FORCE_DEPLOY below applies solely to the
  // record resolved here.
  const target = resolveDeploymentTarget(isTestnet, process.env.DEPLOY_VARIANT);
  const targetFilename = target.recordFilename;
  const outputPath = path.join(deploymentsDir, targetFilename);
  assertRecordPathSafe(target, outputPath);
  // Fail closed for v1 on testnet BEFORE the record is read, before any
  // deployment transaction, and before any record write — regardless of
  // whether the v1 record exists or what state it is in.
  assertDeploymentTargetAllowed(target);
  console.log(`Deployment Variant:  v${target.vaultVersion} (record: ${targetFilename})`);

  let existingRecord: any = null;
  try {
    const rawExisting = await fs.readFile(outputPath, "utf8");
    existingRecord = JSON.parse(rawExisting);
  } catch {
    // File does not exist yet; safe to proceed
  }

  // Defense in depth: checkOverwriteGuard also refuses the v1 testnet
  // target unconditionally (any record state, FORCE_DEPLOY or not).
  const overwriteDecision = checkOverwriteGuard(
    target,
    existingRecord,
    process.env.FORCE_DEPLOY === "true",
  );
  if (overwriteDecision === "proceed-forced") {
    console.warn(`[WARNING] FORCE_DEPLOY=true detected. Overwriting previous deployment at ${targetFilename}.`);
  }

  // 3b. Build Profile & Artifacts (hardening): select the ONE build-info
  // entry holding both artifacts under the expected default profile, and
  // refuse optimizer-enabled or ambiguous builds BEFORE deploying.
  const buildInfo = selectDeploymentBuildInfo(
    loadBuildInfoEntries(path.resolve(__dirname, "..", "artifacts", "build-info"))
  );
  console.log(
    `Build Profile:       ${EXPECTED_BUILD_PROFILE.profileName} (solc ${buildInfo.solcVersion}, optimizer ${buildInfo.optimizerEnabled ? "enabled" : "disabled"})`
  );

  // 3b-ii. Source Provenance & Immutable Layout (follow-up hardening):
  // the selected artifacts must have been compiled from exactly the
  // sources on disk (project sources tie to the git checkpoint;
  // dependency sources to the installed, lockfile-pinned files), and the
  // factory/implementation immutable layout must match the verified one.
  const provenance = verifyBuildInfoSources(buildInfo, (p) => fsSync.readFileSync(p, "utf8"));
  console.log(
    `Source Provenance:   ${provenance.total} build-info sources match disk exactly (${provenance.projectSources} project, ${provenance.dependencySources} dependency)`
  );
  assertImmutableLayout(buildInfo);
  console.log("Immutable Layout:    factory slots [226, 820] x 32 bytes; implementation none — as expected");

  // 3c. Git Checkpoint Re-Verification (hardening): immediately before
  // the first deployment transaction, HEAD must be unchanged and, on
  // testnet, the tree must still be clean.
  assertGitCheckpointUnchanged(gitCheckpoint, resolveGitCheckpoint(), isTestnet);

  console.log("\nDeploying SignatureVaultFactory (zero constructor arguments)...");

  // 4. Deploy Factory with Zero Constructor Arguments
  const { contract: factory, deploymentTransaction } = await viem.sendDeploymentTransaction("SignatureVaultFactory");
  const factoryAddress = getAddress(factory.address);
  const txHash = deploymentTransaction.hash;

  // 5. Await Deployment Receipt & Block Confirmation
  const receipt = await publicClient.waitForTransactionReceipt({
    hash: txHash,
    confirmations: 1,
  });

  if (receipt.status !== "success") {
    throw new Error(`DEPLOYMENT_FAILED: Factory deployment transaction ${txHash} reverted on-chain.`);
  }

  const currentBlock = receipt.blockNumber;
  const block = await publicClient.getBlock({ blockNumber: currentBlock });
  const implementationAddress = getAddress(await factory.read.implementation());

  console.log(`[PASS] SignatureVaultFactory deployed at:       ${factoryAddress}`);
  console.log(`[PASS] Master SignatureVault implementation at: ${implementationAddress}`);
  console.log(`[PASS] Deployment Transaction Hash:             ${txHash}`);
  console.log(`[PASS] Gas Used:                                ${receipt.gasUsed.toString()}`);
  console.log(`[PASS] Mined in Block:                          ${currentBlock}`);

  // 6. On-Chain Bytecode Verification (hardening): EXACT equality against
  // the selected build's artifacts — factory immutable slots (which hold
  // the implementation address) are verified and masked; every other byte
  // must match. Presence alone is not accepted.
  const factoryBytecode = await publicClient.getBytecode({ address: factoryAddress });
  if (!factoryBytecode || factoryBytecode.length <= 2) {
    throw new Error("POST_DEPLOY_CHECK_FAILED: Factory contract has no deployed bytecode on-chain.");
  }
  verifyRuntimeBytecode(
    "Factory",
    factoryBytecode,
    buildInfo.factory!.deployedBytecode,
    buildInfo.factory!.immutableReferences,
    implementationAddress
  );

  const implBytecode = await publicClient.getBytecode({ address: implementationAddress });
  if (!implBytecode || implBytecode.length <= 2) {
    throw new Error("POST_DEPLOY_CHECK_FAILED: Master implementation contract has no deployed bytecode on-chain.");
  }
  verifyRuntimeBytecode(
    "Implementation",
    implBytecode,
    buildInfo.implementation!.deployedBytecode,
    buildInfo.implementation!.immutableReferences,
    implementationAddress
  );
  console.log("[PASS] On-chain runtime bytecode exactly matches the selected build artifacts for both Factory and Implementation.");

  // 7. Master Implementation Security & Initializer Lock Verification
  const implContract = await viem.getContractAt("SignatureVault", implementationAddress);
  const implOwner = await implContract.read.owner();
  if (implOwner !== ZERO_ADDRESS) {
    throw new Error(`SECURITY_BREACH: Master implementation has non-zero owner: ${implOwner}. Expected address(0).`);
  }

  const minInactivity = await implContract.read.MIN_INACTIVITY_PERIOD();
  if (minInactivity !== 600n) {
    throw new Error(`CONFIG_ERROR: Master implementation MIN_INACTIVITY_PERIOD is ${minInactivity}. Expected 600.`);
  }

  // Verify Initializer Lock (hardening): ONLY a decoded
  // InvalidInitialization revert proves the lock. A successful simulation
  // means NOT locked; any other error (RPC/transport/undecodable) is
  // inconclusive and fails closed — it is never counted as proof.
  let initializeSucceeded = false;
  let initializeError: unknown = null;
  try {
    await implContract.simulate.initialize([
      deployerAddress,
      "0x0000000000000000000000000000000000000001",
      600n,
      300n,
    ]);
    initializeSucceeded = true;
  } catch (initErr: any) {
    initializeError = initErr;
  }

  if (initializeSucceeded) {
    throw new Error("SECURITY_BREACH: Master implementation initialize() did NOT revert! Initializer is not locked.");
  }
  if (classifyInitializeError(initializeError, implementationAddress) !== "locked") {
    throw new Error(
      "INITIALIZER_CHECK_INCONCLUSIVE: The initialize() simulation failed without a decoded InvalidInitialization revert, so the initializer lock could not be proven (possible RPC/transport failure). Failing closed; retry when the RPC is healthy."
    );
  }
  console.log("[PASS] Master implementation initializer is permanently locked (simulated initialize reverted with InvalidInitialization).");

  // 8. Factory Registry Getter Check
  const initialVaults = await factory.read.getVaults([deployerAddress]);
  if (!Array.isArray(initialVaults) || initialVaults.length !== 0) {
    throw new Error("STATE_CHECK_FAILED: Fresh factory returned non-empty initial vaults for deployer.");
  }
  console.log("[PASS] Factory getVaults(deployer) returned empty array [].");

  // 9. Write Deployment Metadata (No Secrets)
  const deploymentData = {
    network: isTestnet ? "xlayerTestnet" : "hardhat-simulated",
    vaultVersion: target.vaultVersion,
    deployVariant: target.variant,
    chainId: Number(chainId),
    factoryAddress: factoryAddress,
    implementationAddress: implementationAddress,
    deployerAddress: deployerAddress,
    transactionHash: txHash,
    gasUsed: receipt.gasUsed.toString(),
    blockNumber: Number(currentBlock),
    timestamp: Number(block.timestamp),
    deployedAt: new Date().toISOString(),
    gitCheckpoint: gitCheckpoint.commit,
    buildProfile: EXPECTED_BUILD_PROFILE.profileName,
    compiler: {
      solcVersion: buildInfo.solcVersion,
      optimizerEnabled: buildInfo.optimizerEnabled,
      evmVersion: buildInfo.evmVersion ?? null,
    },
    notes: isTestnet
      ? "Deployed on X Layer Testnet"
      : "Simulated local deployment for verification and testing",
  };

  await fs.writeFile(outputPath, JSON.stringify(deploymentData, null, 2), "utf8");
  console.log(`[PASS] Deployment metadata securely written to: ${path.relative(process.cwd(), outputPath)}`);

  console.log("============================================================");
  console.log("NEXT STEPS FOR FRONTEND INTEGRATION:");
  console.log(`1. In frontend/.env.local, set the v${target.vaultVersion} factory address:`);
  console.log(`   ${target.frontendEnvVar}=${factoryAddress}`);
  console.log("2. View contract on Explorer: https://www.okx.com/web3/explorer/xlayer-test/address/" + factoryAddress);
  console.log("============================================================");

  return deploymentData;
}

const isDirectRun = process.argv.some((arg) => /deploy-factory(\.ts|\.js)?$/i.test(arg));
if (isDirectRun) {
  main().catch((error) => {
    console.error("Deployment failed:", error);
    process.exitCode = 1;
  });
}
