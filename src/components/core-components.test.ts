import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

test('core refactored React components render expected structure via SSR', async () => {
  const server = await createServer({
    logLevel: 'silent',
    server: { middlewareMode: true, hmr: false },
    appType: 'custom',
  })
  try {
    const { TaskTimingEditor } = await server.ssrLoadModule('/src/features/automations/TaskTimingEditor.tsx')
    const { TaskListSection } = await server.ssrLoadModule('/src/features/automations/TaskListSection.tsx')
    const { ProjectConflictStrip } = await server.ssrLoadModule('/src/features/projects/ProjectConflictStrip.tsx')
    const { HomeModelPopover } = await server.ssrLoadModule('/src/features/home/HomeSkillModelPopovers.tsx')
    const { defaultAiSettings } = await server.ssrLoadModule('/src/domain.ts')

    // 1. TaskTimingEditor renders weekly buttons and time input
    const timingHtml = renderToStaticMarkup(
      React.createElement(TaskTimingEditor, {
        plan: { kind: 'weekly', start: '2026-12-24', time: '09:00:00', interval: 1, days: [5], day: 1 },
        set: () => {},
      }),
    )
    assert.match(timingHtml, /执行周期/)
    assert.match(timingHtml, /aria-pressed="true"/)
    assert.match(timingHtml, /09:00/)

    // 2. TaskListSection renders empty state and search/filter controls
    const listHtml = renderToStaticMarkup(
      React.createElement(TaskListSection, {
        search: '',
        filter: '全部',
        runs: [],
        visibleRuns: [],
        matching: [],
        projectName: () => '全部项目',
        onSearchChange: () => {},
        onFilterChange: () => {},
        onEdit: () => {},
        onViewRun: () => {},
        onRunNow: () => {},
        onAction: () => {},
        onShowHistory: () => {},
      }),
    )
    assert.match(listHtml, /新建任务/)
    assert.match(listHtml, /暂无匹配记录/)

    // 3. ProjectConflictStrip renders conflict status summary and manual selector
    const conflictHtml = renderToStaticMarkup(
      React.createElement(ProjectConflictStrip, {
        conflictStatus: '',
        conflictDotClass: 'sem-ok',
        conflictHitsCount: 0,
        hasBlockConflict: false,
        conflictOpen: false,
        onToggleOpen: () => {},
        onChangeStatus: () => {},
        otherRecords: [],
        allClientParties: '甲方公司',
        allOpposingParties: '乙方公司',
        allRelatedParties: '',
      }),
    )
    assert.match(conflictHtml, /是否存在利冲/)
    assert.match(conflictHtml, /未发现冲突/)
    assert.match(conflictHtml, /自动比对命中 0 条/)

    // 4. HomeModelPopover renders provider presets and API config entry
    const modelHtml = renderToStaticMarkup(
      React.createElement(HomeModelPopover, {
        aiSettings: defaultAiSettings(),
        onSelectProvider: () => {},
        onConfigureAi: () => {},
      }),
    )
    assert.match(modelHtml, /当前模型服务/)
    assert.match(modelHtml, /配置 API 密钥与参数/)
  } finally {
    await server.close()
  }
})
