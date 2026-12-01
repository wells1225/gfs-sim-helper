// The Theme Pack object compiler (TP-2). TP-5 (build.ts) compiles each object here, merges every object's `strings`
// into the pack's one shared STBL, packs all resources with packDbpf, and admits the decoded bytes.
export {
  compilePackObject,
  type CompiledPackObject,
  type PackCustomTuning,
  type PackObjectInput,
  type PackObjectIssue,
  type PackObjectIssueCode,
  type PackObjectResource,
  type PackObjectResult,
  type PackObjectString
} from './compile.ts'
export { PACK_LITE_GROUP, packLampLite, type PackLampLite } from './lite.ts'
export {
  isPackId,
  isPackObjectId,
  objectStringKeyNames,
  packCatalogObjectInstance,
  packObjectInstance,
  packObjectSeed,
  packStringKey
} from './seeds.ts'
export { generatePackObjectSource, generatePackObjectSources, pictureTexture, themedDesign } from './generate.ts'
