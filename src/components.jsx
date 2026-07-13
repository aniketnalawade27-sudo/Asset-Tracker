import React, { useState, useEffect, createContext, useContext } from 'react'
import { STATUS_COLORS } from './api.js'

export function Badge({ status }) {
  const c = STATUS_COLORS[status] || { bg: '#F1EFE8', fg: '#444441' }
  return <span className="badge" style={{ background: c.bg, color: c.fg }}>{status}</span>
}

export function Modal({ title, subtitle, children, onClose }) {
  useEffect(() => {
    const h = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        {subtitle && <p className="sub">{subtitle}</p>}
        {children}
      </div>
    </div>
  )
}

// Lightweight toast system ---------------------------------------------------
const ToastCtx = createContext(() => {})
export const useToast = () => useContext(ToastCtx)

export function ToastProvider({ children }) {
  const [msg, setMsg] = useState(null)
  const show = (m) => {
    setMsg(m)
    window.clearTimeout(show._t)
    show._t = window.setTimeout(() => setMsg(null), 3200)
  }
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {msg && <div className="toast">{msg}</div>}
    </ToastCtx.Provider>
  )
}
