import type { Handlers } from '../../shared/ipc.ts'
import type { FixOutcome, Studio3dCreatePreview, Studio3dCreateRequest } from '../../shared/model.ts'
import type { AppContext } from '../ports.ts'

export type Studio3dCreatorChannel =
  | 'studio3d:projects'
  | 'studio3d:preview-mesh'
  | 'studio3d:pick-image'
  | 'studio3d:create-preview'
  | 'studio3d:create'
  | 'studio3d:job-cancel'
  | 'studio3d:qa-sheet'
  | 'studio3d:install'
  | 'studio3d:delete-project'

const NOT_STARTED: FixOutcome = { status: 'refused', refusal: { why: 'not-started' } }

// PR 3D-4 owns this file first (Picture mode); 3D-8 and 3D-12 extend it in turn. Until then every channel answers
// a clean not-ready shape, opens no dialog, and reads or writes nothing.
export function studio3dCreatorHandlers(_ctx: AppContext): Handlers<Studio3dCreatorChannel> {
  return {
    async 'studio3d:projects'() {
      return []
    },
    async 'studio3d:preview-mesh'() {
      return null
    },
    async 'studio3d:pick-image'() {
      return { status: 'refused', why: 'not-ready' }
    },
    async 'studio3d:create-preview'(req: Studio3dCreateRequest): Promise<Studio3dCreatePreview> {
      return {
        id: '',
        projectId: req.projectId ?? '',
        text: '',
        sendsToClaude: false,
        eligibility: { kind: 'not-ready' },
        estimatedMaxCents: 0
      }
    },
    async 'studio3d:create'() {
      return { status: 'not-ready' }
    },
    async 'studio3d:job-cancel'() {
      return { status: 'nothing-running' }
    },
    async 'studio3d:qa-sheet'() {
      return { status: 'not-ready' }
    },
    async 'studio3d:install'() {
      return NOT_STARTED
    },
    async 'studio3d:delete-project'() {
      return NOT_STARTED
    }
  }
}
