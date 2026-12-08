import { createContext, useContext } from 'react'
import type { ShellFlags } from './visible-hubs.ts'

/** Optional flag overrides for unit tests so HubShellProps stays strictly identical to the frozen contract. */
export const ShellFlagsContext = createContext<Partial<ShellFlags> | undefined>(undefined)

export function useShellFlagOverrides(): Partial<ShellFlags> | undefined {
  return useContext(ShellFlagsContext)
}
