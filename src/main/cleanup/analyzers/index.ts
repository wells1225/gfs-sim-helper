// Read-only CC Cleanup analyzer exports (v0.12.0).
export {
  analyzeExactCopies,
  byRelPathName,
  compareKeepOrder,
  isBackupFolderName,
  isBackupFolderPath,
  type ExactCopyAnalysis,
  type ExactCopyEntry,
  type ExactCopySet,
  type KeepOrderCandidate
} from './exact-copies.ts'
export {
  analyzeContentDuplicates,
  buildOverlapKeyTable,
  compareResourceEntries,
  computePackageKeyDigest,
  CONTENT_HASH_CAPS,
  hashResourceForCompare,
  nominateOverlapCandidates,
  verifyPairFromHandles,
  type ContentHashCaps,
  type ContentPackageInput,
  type ContentVerificationResult,
  type OverlapCandidateClass,
  type OverlapCandidatePair,
  type OverlapKeyTable,
  type OverlapNominationResult,
  type PackageKeyDigest,
  type PairCheckStatus,
  type PairVerdictKind,
  type ResourceCompareResult,
  type ResourceHashResult,
  type VerifiedOverlapPair
} from './content-hash.ts'
export {
  analyzeOrphanRecolors,
  evaluateCleanupEligibility,
  isPossibleOverlayPackage,
  type CleanupEligibility,
  type CleanupEligibilityInput,
  type CleanupVerdictKind,
  type EligibilityBlockReason,
  type OrphanRecolorAnalysis,
  type OrphanRecolorGroup,
  type OrphanRecolorPackage
} from './orphan-recolors.ts'
export {
  classifyUnreadablePackages,
  inspectPackageReadability,
  type ClassifiedUnreadablePackage,
  type PackageReadabilityProbe,
  type UnreadablePackageAnalysis,
  type UnreadablePackageKind
} from './unreadable.ts'
