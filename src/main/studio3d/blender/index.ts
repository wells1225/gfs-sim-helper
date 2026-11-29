export { BLENDER_ARCHETYPES, resolveArchetypeSpec } from './archetypes.ts'
export {
  checkContactPlane,
  checkGroundingAndSize,
  checkKeepOutBoxes,
  checkLodBoundsDrift,
  checkNormalsAndWinding,
  checkSurfaceSlots,
  checkUvBounds,
  checkWallAlignment,
  computeUvArea,
  measureContactPlaneHeight,
  triangleIntersectsAabb,
  type GeometryCheckFailure
} from './geometry-checks.ts'
export {
  HARNESS_BUNDLE_SHA256,
  HARNESS_ENTRY,
  HARNESS_FILES,
  harnessOutboxFiles,
  harnessPinnedFiles,
  type GeneratedHarnessFile
} from './harness.generated.ts'
export {
  ALLOWED_EXTRA_EXTENSIONS,
  BLENDER_OFFLINE_ENV,
  buildBlenderArgs,
  DEFAULT_MEMORY_MB,
  DEFAULT_TEXTURE_SIZE,
  DEFAULT_TIME_SEC,
  JOB_CONFIG_FILE,
  prepareBlenderJob,
  resolvePinnedBlender,
  runBlenderPipeline,
  SUPPORTED_MESH_EXTENSIONS,
  USER_SCRIPT_FILE
} from './pipeline.ts'
export type {
  ArchetypeOverrides,
  BlenderArchetypeSpec,
  BlenderFitReport,
  BlenderGuardModule,
  BlenderInputKind,
  BlenderJobConfigJson,
  BlenderPipelineDeps,
  BlenderPipelineInput,
  BlenderPipelineRequest,
  BlenderPipelineResult,
  BlenderTextureSize,
  ContactPlaneRule,
  FitRefusalReason,
  KeepOutBox,
  OutputValidationResult,
  SurfaceSlotPoint,
  ValidatedBlenderLod,
  ValidatedBlenderOutput
} from './types.ts'
export {
  MAX_DIFFUSE_PNG_BYTES,
  MAX_RESULT_JSON_BYTES,
  OUTPUT_FILES,
  readPlainBoundedFile,
  validateBlenderOutput
} from './validate-output.ts'
