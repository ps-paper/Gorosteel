import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
// 다크 글래스 테마는 모든 스타일 뒤에 적용한다(App이 불러오는 rig.css·simulation.css 포함).
import './theme-glass.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
