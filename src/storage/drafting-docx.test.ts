import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { createBuiltinFreeDraftDocx, draftDocument, templateSupportsPlaceholder } from './drafting.ts'

test('DOCX 模板跨文本段填值，保留版式、中文、特殊字符与换行', async () => {
  const source = await createBuiltinFreeDraftDocx({
    draftTitle: '{client_name}',
    documentType: '律师函',
    draftBody: '{draft_body}',
  })
  const template = await JSZip.loadAsync(source, { base64: true })
  const xml = await template.file('word/document.xml')!.async('text')
  template.file('word/document.xml', xml.replace('{client_name}', '{client</w:t></w:r><w:r><w:t>_name}'))
  const input = await template.generateAsync({ type: 'base64' })
  assert.equal(await templateSupportsPlaceholder(input, 'client_name'), true)
  assert.equal(await templateSupportsPlaceholder(input, 'not_present'), false)
  const output = await draftDocument(input, {
    client_name: '甲方 & 乙方',
    draft_body: '第一行\n第二行 <说明>',
  })
  const archive = await JSZip.loadAsync(output, { base64: true, checkCRC32: true })
  const result = await archive.file('word/document.xml')!.async('text')
  assert.match(result, /甲方 &amp; 乙方/)
  assert.match(result, /第一行.*<w:br\s*\/>.*第二行 &lt;说明&gt;/s)
  assert.doesNotMatch(result, /\{client|draft_body|undefined/)
  assert.match(result, /<w:pgSz w:w="11906" w:h="16838"/)
  assert.ok(archive.file('_rels/.rels'))
})
