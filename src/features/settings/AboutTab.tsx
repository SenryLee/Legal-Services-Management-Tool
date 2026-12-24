import { version } from '../../../package.json'
import { Cpu, Database, Layers, Sparkles } from 'lucide-react'
import { BrandLogo } from '../../components/BrandLogo'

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
          <BrandLogo size="lg" />
          <div>
            <h2>法律人业务管理系统</h2>
            <p className="muted">本地 Markdown 工作区 · v{version} · Liquid Glass Edition</p>
          </div>
        </div>
        <ul className="info-list">
          <li>客户、利冲、合同、诉讼、非诉、开票、日历七个内置模块</li>
          <li>业务记录以 Markdown 文件保存，可用外部编辑器打开</li>
          <li>AI 解析支持 OpenAI / DeepSeek / Claude / 豆包(火山方舟) / 任意 OpenAI 兼容</li>
          <li>在台账中点击附件图标，查看记录关联的原件</li>
          <li>默认离线，启动时恢复上次工作区</li>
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
          <p className="muted">Markdown 编辑器复用 Frisket 的格式命令与快捷键，采用 MIT 许可协议。</p>
        </div>
      </section>
    </div>
  )
}
