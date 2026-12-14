import { Minus, Square, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useContextMenu } from '@/ui/ContextMenu'

export default function TitleBar({ title = 'Aerio', children }: { title?: string; children?: ReactNode }) {
  const { showContextMenu } = useContextMenu()
  const [maximized, setMaximized] = useState(false)

  useEffect(() => {
    void window.aerio.window.isMaximized().then(setMaximized)
    return window.aerio.onWindowState(setMaximized)
  }, [])

  return (
    <div className="titlebar" onContextMenu={(event) => showContextMenu(event, [
      { label: 'Minimize', icon: Minus, action: () => window.aerio.window.minimize() },
      { label: maximized ? 'Restore' : 'Maximize', icon: Square, action: () => window.aerio.window.maximize() },
      { label: 'Close', icon: X, separatorBefore: true, danger: true, action: () => window.aerio.window.close() }
    ], 'Window')}>
      <div className="titlebar-drag">
        <div className="brand-lockup">
          <span className="brand-mark">A</span>
          <span className="titlebar-title">{title}</span>
        </div>
      </div>
      {children && <div className="titlebar-center">{children}</div>}
      <div className="window-actions" aria-label="Window controls">
        <button className="window-button" aria-label="Minimize" onClick={() => void window.aerio.window.minimize()}>
          <Minus size={15} />
        </button>
        <button className="window-button" aria-label={maximized ? 'Restore' : 'Maximize'} onClick={() => void window.aerio.window.maximize()}>
          <Square size={12} />
        </button>
        <button className="window-button window-close" aria-label="Close" onClick={() => void window.aerio.window.close()}>
          <X size={16} />
        </button>
      </div>
    </div>
  )
}
