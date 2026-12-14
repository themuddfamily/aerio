import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './app/App'
import { ContextMenuProvider } from './ui/ContextMenu'
import MessageWindow from './features/mail/MessageWindow'
import './styles/index.css'

const Root = new URLSearchParams(window.location.search).get('view') === 'message' ? MessageWindow : App

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ContextMenuProvider><Root /></ContextMenuProvider>
  </React.StrictMode>
)
