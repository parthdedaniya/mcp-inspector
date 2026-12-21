import { useCallback, useEffect, useRef, useState } from 'react'
import { loadJson, saveJson } from '@/lib/storage'

/**
 * useState persisted to localStorage as JSON. Reads lazily on mount,
 * writes on every change. Cross-tab `storage` events keep other tabs
 * in sync. All app keys are namespaced `mcp-inspector-*` (see
 * lib/storage.ts) and compatible with the v1 app's data.
 */
export function useLocalStorageState<T>(
  key: string,
  initial: T | (() => T),
): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    const stored = loadJson<T | null>(key, null)
    if (stored !== null && stored !== undefined) return stored
    return typeof initial === 'function' ? (initial as () => T)() : initial
  })
  const valueRef = useRef(value)
  valueRef.current = value

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      const resolved =
        typeof next === 'function' ? (next as (prev: T) => T)(valueRef.current) : next
      valueRef.current = resolved
      setValue(resolved)
      saveJson(key, resolved)
    },
    [key],
  )

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key) return
      const stored = loadJson<T | null>(key, null)
      if (stored !== null && stored !== undefined) {
        valueRef.current = stored
        setValue(stored)
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [key])

  return [value, set]
}
