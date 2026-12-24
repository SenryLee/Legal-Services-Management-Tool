import { isTauri } from './app-state'

export function subscribeWindowCloseRequested(
  canClose: () => boolean | Promise<boolean>,
  onError: (error: unknown) => void,
): () => void {
  if (!isTauri()) return () => {}
  let disposed = false
  let off: (() => void) | undefined
  import('@tauri-apps/api/window')
    .then(async ({ getCurrentWindow }) => {
      if (disposed) return
      const stop = await getCurrentWindow().onCloseRequested(async event => {
        try {
          if (!(await canClose())) event.preventDefault()
        } catch (error) {
          event.preventDefault()
          onError(error)
        }
      })
      if (disposed) stop()
      else off = stop
    })
    .catch(onError)
  return () => {
    disposed = true
    off?.()
  }
}

export function subscribeDragDropPaths(
  onPaths: (paths: string[]) => void,
  onError: (error: unknown) => void,
): () => void {
  if (!isTauri()) return () => {}
  let disposed = false
  let unlisten: (() => void) | undefined
  import('@tauri-apps/api/event')
    .then(({ listen }) =>
      listen<{ paths: string[] }>('tauri://drag-drop', event => {
        if (!disposed && event.payload.paths?.length) {
          onPaths([...new Set(event.payload.paths)])
        }
      }),
    )
    .then(off => {
      if (disposed) off()
      else unlisten = off
    })
    .catch(onError)
  return () => {
    disposed = true
    unlisten?.()
  }
}
