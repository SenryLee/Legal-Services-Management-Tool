import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import Docxtemplater from 'docxtemplater'
import PizZip from 'pizzip'
import { builtins, infer, litigation, localSkills, matchTemplates, projectConflict, type Candidate, type Conditions } from './routing.ts'
import type { RecordSummary } from '../domain'

const ids = (request: Conditions, all = builtins, allowed: string[] = []) =>
  matchTemplates(all, request, allowed).groups.flat().map(t => t.id).sort()

test('200 组参数化选模回归，覆盖 33 组民事起诉及答辩表单、跨库冲突、停用与主体分流', () => {
  const civil = builtins.filter(t => t.kind === '民事起诉状' && t.cause)
  assert.equal(civil.length, 33)
  for (const form of civil) {
    const { cause } = form
    const complaint = infer(cause + '一审原告民事起诉状')
    const defense = infer(cause + '一审被告民事答辩状')
    const reply = builtins.find(t => t.kind === '民事答辩状' && t.cause === cause)!
    assert.deepEqual(ids(complaint), [form.id,'L014','L076'], cause)
    assert.deepEqual(ids(defense), [reply.id,'L013'], cause)
    assert.deepEqual(ids({ ...defense, stage:'二审', role:'被上诉人' }), ['L013'])
    assert.deepEqual(ids({ ...complaint, role:'被告' }), [])
    const own: Candidate = { ...form, builtin:false, id:'A', scope:'project:1' }
    assert.deepEqual(ids(complaint, [own,{ ...own, id:'B' },form], ['project:1']), ['A','B'])
    assert.deepEqual(ids(complaint,[{ ...own, disabled:true },form],['project:1']), [form.id])
  }
  assert.deepEqual(ids(infer('法人版授权委托书')), ['L004'])
  assert.deepEqual(ids(infer('自然人授权委托书')), ['L003'])
})

test('关键条件缺失或冲突时不代选，不使用范围外的模板和停用技能', () => {
  for (const text of ['授权委托书','一审原告借款合同纠纷起诉状','民间借贷一审起诉状','二审原告起诉状','证据清单','律师调查令申请书','银行存款调查令申请书','劳动仲裁一审原告劳动争议起诉状']) {
    assert.deepEqual(ids(infer(text)), [], text)
  }
  assert.deepEqual(ids(infer('普通案件证据清单')), ['L016'])
  assert.deepEqual(ids(infer('法律援助证据清单')), ['L043'])
  assert.deepEqual(ids(infer('股权调查令申请书')), ['L068'])
  assert.deepEqual(ids({ ...infer('银行存款调查令申请书'),cause:'继承纠纷' }), ['L069'])
  const x = builtins.find(t => t.id === 'C045')!
  assert.deepEqual(ids(x,[{...x,scope:'client:other'}],['client:here']),[])
  assert.ok(projectConflict(x, {fields:{party_position:'被告'}} as unknown as RecordSummary))
  assert.deepEqual(localSkills('民间借贷起诉状',['lit-sue-plaintiff']),['lit-sue-plaintiff'])
  assert.deepEqual(localSkills('民间借贷起诉状',[]),[])
})

test('192 份原版副本及预填版本均与索引一致，109 个表单逐字段实际渲染', () => {
  const zip = new PizZip(readFileSync('src/assets/litigation-templates.zip'))
  assert.equal(new Set(builtins.map(t => t.id)).size,192)
  const digest = (name: string) => createHash('sha256').update(zip.file(name)!.asNodeBuffer()).digest('hex')
  let generated = 0
  for (const t of builtins) {
    const master = t.id + '.docx'
    assert.equal(digest(master), t.version, master)
    if (!t.variables?.length) continue
    const name = t.form ? t.id + '-fields.docx' : master
    if (t.form) assert.equal(digest(name),t.form,name)
    const doc = new Docxtemplater(new PizZip(zip.file(name)!.asNodeBuffer()), {
      delimiters: { start: '{{', end: '}}' }, paragraphLoop: true, linebreaks: true,
    })
    doc.render(Object.fromEntries(t.variables.map(v => [v, '示例_' + v])))
    const xml = doc.getZip().file('word/document.xml')!.asText()
    assert.doesNotMatch(xml, /undefined|\{\{|华擎/, name)
    for (const v of t.variables) {
      const marker = '示例_' + v
      const pos = xml.indexOf(marker)
      assert.ok(pos >= 0, name + ' ' + v)
      if (t.form && t.purpose === '法院表单') assert.match(xml.slice(pos - 100, pos), /<w:br\s*\/>\s*<w:t[^>]*>$/, name)
    }
    generated++
  }
  assert.equal(generated,109)
})

test('技能包只含技能和引用说明，标识与应用清单一致', () => {
  const zip = new PizZip(readFileSync('src-tauri/resources/litigation-skills.zip'))
  const names = Object.keys(zip.files)
  assert.equal(names.length,139)
  assert.equal(litigation.length,31)
  assert.ok(names.every(n => n.endsWith('.md')))
  for (const skill of litigation) assert.ok(zip.file(skill.id + '/SKILL.md')?.asText().includes(skill.name))
})
