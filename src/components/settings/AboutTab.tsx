import { Cpu, Database, Layers, Sparkles } from 'lucide-react'

export default function AboutTab() {
  const techStack = [
    { icon: Layers, label: '前端框架', value: 'React 19 + TypeScript 6 + Vite 8' },
    { icon: Cpu, label: '桌面框架', value: 'Tauri 2.x（Rust 后端）' },
    { icon: Database, label: '数据存储', value: '本地 Markdown（YAML frontmatter）' },
    { icon: Sparkles, label: 'AI 集成', value: 'OpenAI / DeepSeek / Claude / 豆包 / 自定义' },
  ]

  return (
    <div className="settings-grid">
      <section className="panel about-panel">
        <div className="about-logo">
          <Sparkles size={32} />
          <div>
            <h2>法律人业务管理系统</h2>
            <p className="muted">本地 Markdown 工作区 · v0.4.0 (Build 20260630)</p>
          </div>
        </div>
        <ul className="info-list">
          <li>客户、利冲、合同、诉讼、非诉、开票、日历七个内置模块</li>
          <li>所有数据以独立 Markdown 文件保存，可用 Obsidian 等工具同时打开</li>
          <li>AI 解析支持 OpenAI / DeepSeek / Claude / 豆包(火山方舟) / 任意 OpenAI 兼容</li>
          <li>每条记录可挂附件目录；点表格 📎 图标即可管理</li>
          <li>无服务器、无账号；启动自动恢复上次工作区</li>
        </ul>
        <div className="tech-stack">
          <h3>技术栈</h3>
          <div className="tech-stack-grid">
            {techStack.map((item) => (
              <div key={item.label} className="tech-item">
                <item.icon size={18} />
                <div>
                  <span>{item.label}</span>
                  <strong>{item.value}</strong>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="license-section">
          <h3>开源许可</h3>
          <p className="muted">本项目采用 MIT 许可协议。</p>
        </div>
      </section>
    </div>
  )
}
