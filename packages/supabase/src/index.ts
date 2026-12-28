export { canalUnico } from './realtime-channel-name'
export { createServiceRoleClient, type TypedSupabaseClient } from './service-client'
export {
  type GetUserResult,
  type SessionVerdict,
  sessionVerdict,
  shouldClearStaleSession,
} from './session-verdict'
export { signInErrorMessage } from './sign-in-error'
export {
  type CloseSessionCapableClient,
  closeLocalSession,
  type SignOutCapableClient,
  savedAccount,
  signOutEverywhere,
  signOutLocal,
} from './sign-out-local'
export type { Database, Enums, Tables, TablesInsert, TablesUpdate } from './types'
