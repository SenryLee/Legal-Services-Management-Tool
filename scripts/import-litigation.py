"""Build LegalBiz resources from the user's V3.2.1 suite, never editing the source."""
import hashlib
import io
import json
from pathlib import Path
import re
import sys
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
from lxml import etree as ET

source = Path(sys.argv[1])
root = Path(__file__).resolve().parents[1]
storage = root / 'src/storage'
suite = json.loads((storage / 'litigation.json').read_text())
assert (source / 'VERSION').read_text().splitlines()[0] == '3.2.1'
assert {s['id'] for s in suite} == {s.parent.name for s in (source / 'skills').glob('*/SKILL.md')}


def put(z, name, data):
    z.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)


with ZipFile(root / 'src-tauri/resources/litigation-skills.zip', 'w') as z:
    for info in suite:
        sid = info['id']
        folder = source / 'skills' / sid
        for f in sorted(folder.rglob('*.md')):
            txt = f.read_text()
            txt = re.sub('本套件归属律所唯一为.*?严禁出现其他律所名称。', '执业信息以用户确认的当前律所资料为准，禁止套用示例落款。', txt)
            if f.name == 'SKILL.md':
                txt = txt.split('---', 2)[2].strip()
                txt = re.sub(r'## 开工与交付\n[^\n]*', '## 开工与交付\\n用 read_document 查阅 .legalbiz/skills/lit-master/references/common-rules.md。按当前项目和用户确认的事实办案，合并补问，核对法援状态。所有选模请求须经 resolve_templates 查询应用模板库。提交稿不包含内部意见。', txt)
                txt = re.sub('^> .*模板铁律.*$', '', txt, flags=re.M)
                txt = f"# {info['name']}\n\n{info['description']}\n\n" + txt.strip()
            elif f.name in ('common-rules.md', 'template-workflow.md', 'stage-deliverables.md'):
                txt = ('# 工作台使用说明\n\n'
                       '以下资料保留套件原有的业务要求和工具示例。桌面版通过 resolve_templates 查询已启用的文书模板库。'
                       '按用户确认的案由、立场、程序、主体和法援状态逐份查询，收到候选后请用户选择，按实际返回的字段准备内容。'
                       '通过“进入起草”核对并生成文档。文中插件路径、命令、外部 PDF 与脚本仅作原流程说明，不能假定可用。'
                       '以本应用的工具权限、项目记录和模板版本为准。\n\n' + txt)
            assert '华擎' not in txt
            put(z, f.relative_to(source / 'skills').as_posix(), txt)
    assert len(z.namelist()) == 139

# Only known firm branding is redacted in the distributed copies. Keep run formatting.
replacements = [
    (r'广\s*东\s*华\s*擎\s*律\s*师\s*事\s*务\s*所', '【律师事务所名称】'),
    (r'GUANGDONG\s+HUAQING\s+LAW\s*FIRM', '【律所英文名称】'),
    (r'(?:广东省)?(?:广州市)+天河区体育西路153号(?:广州)?天河大厦主写字楼23[楼层](?:0103单元)?(?:、23A[楼层])?', '【律所地址】'),
    (r'（?020[）-]22130501', '【律所电话】'),
    ('粤华', '【字号】'), ('九江银行股份有限公司广州分行', '【开户行】'),
]
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def neutralize(raw, tid):
    out = io.BytesIO()
    with ZipFile(io.BytesIO(raw)) as doc, ZipFile(out, 'w') as result:
        for path in doc.namelist():
            data = doc.read(path)
            if path.startswith('word/media/') and tid in ('L001','L002','L006','L008','L009','L049','L078'):
                # Replace firm letterhead resources with a transparent spacer of identical layout size.
                from PIL import Image
                buf = io.BytesIO()
                jpeg = path.endswith(('.jpg', '.jpeg'))
                Image.new('RGB' if jpeg else 'RGBA', (1,1), 'white' if jpeg else (0,0,0,0)).save(buf, 'JPEG' if jpeg else 'PNG')
                data = buf.getvalue()
            elif path.endswith('.xml'):
                tree = ET.fromstring(data)
                changed = False
                if path.startswith('docProps/'):
                    for e in tree.iter():
                        if ET.QName(e).localname in ('creator','lastModifiedBy','Company','Manager','title','subject','description','keywords'):
                            e.text = ''
                            changed = True
                for p in tree.iter(W+'p'):
                    runs = list(p.iter(W+'t'))
                    for pattern, repl in replacements:
                        text = ''.join(n.text or '' for n in runs)
                        for match in reversed(list(re.finditer(pattern,text,re.I))):
                            pos = 0
                            for node in runs:
                                s = node.text or ''
                                a,b = match.start()-pos,match.end()-pos
                                if a < len(s) and b > 0:
                                    node.text = s[:max(0,a)] + (repl if a>=0 else '') + s[b:]
                                    changed = True
                                pos += len(s)
                if changed:
                    data = ET.tostring(tree, encoding='utf-8',xml_declaration=True,standalone=True)
                assert not re.search(r'华擎|HUAQING|天河大厦|粤华|22130501|九江银行', ''.join(tree.itertext()), re.I), (tid,path)
            put(result,path,data)
    return out.getvalue()


# Reviewed paragraph anchors for forms that have no named tags. The original form
# remains available separately. Every editable variant is generated from that form.
def prepare(data, tid):
    court = tid.startswith('C')
    if tid not in ('L003','L004','L016','L018','L019','L026') and not court:
        return None
    with ZipFile(io.BytesIO(data)) as doc:
        tree = ET.fromstring(doc.read('word/document.xml'))
        paragraphs = list(tree.iter(W+'p'))
        def change(i, pattern, replacement):
            nodes = list(paragraphs[i].iter(W+'t'))
            text = ''.join(n.text or '' for n in nodes)
            match = re.search(pattern, text)
            assert match, (tid,i,text,pattern)
            pos=0
            for node in nodes:
                s=node.text or ''
                a,b=match.start()-pos,match.end()-pos
                if a<len(s) and b>0:
                    node.text=s[:max(a,0)] + (replacement if a>=0 else '') + s[b:]
                pos+=len(s)
        def append(i,name):
            run=ET.SubElement(paragraphs[i],W+'r')
            if court:
                ET.SubElement(run,W+'br')
            ET.SubElement(run,W+'t').text='{{'+name+'}}'
        def token(i,name):
            change(i,'{{field_[0-9]+}}','{{'+name+'}}')
        if court:
            for i,p in enumerate(paragraphs):
                text=''.join(n.text or '' for n in p.iter(W+'t'))
                if '可完整表述' in text or '可概括描述申请执行的请求' in text:
                    if '诉讼请求' in text: append(i,'诉请')
                    elif '答辩事项' in text: append(i,'答辩事项')
                    elif '执行的请求' in text: append(i,'执行请求与理由')
                    elif '事实与理由' in text: append(i,'事实')
        if tid in ('L003','L004'):
            append(2,'委托人')
            append(3,'身份证号' if tid=='L003' else '法定代表人')
            for i in range(5,11):
                for n in paragraphs[i].iter(W+'t'):
                    n.text=re.sub('【([^】]+)】',r'{{\1}}',n.text or '')
            change(12,'委托人 +一案','委托人{{案件名称}}一案')
            change(12,'委托人 +阶段','委托人{{程序}}阶段')
            change(13,'【承办律师姓名】','{{承办律师姓名}}')
            change(13,'2、3','{{授权选项}}')
            change(14,'【协办人员姓名】','{{协办人员姓名}}')
            change(19 if tid=='L003' else 20,'2026年','    年')
        if tid=='L016':
            change(0,'【提交方身份】','{{提交方身份}}')
            token(2,'提交方')
            for i in [10,17,23]:
                for j,label in enumerate(['证据名称','证明对象','原件或复印件','页数','页码']):
                    token(i+j,label+str([10,17,23].index(i)+1))
            token(15,'备注')
        if tid=='L018':
            token(2,'申请人')
            for i,label in enumerate(['被申请人','统一社会信用代码','住所','法定代表人'],4): append(i,label)
            change(10,'人民币元','人民币{{保全金额}}元')
            for i in range(13,18): token(i,'事实与理由'+str(i-12))
            token(19,'法院')
            for i in range(25,28): token(i,'财产线索'+str(i-24))
        if tid=='L019':
            for i,label in {1:'申请人',2:'申请人代表',3:'申请人信用代码',4:'申请人住所',6:'被申请人',7:'被申请人代表',8:'被申请人信用代码',9:'联系电话',10:'被申请人住所',13:'保全金额',14:'户名',15:'开户行',16:'账号'}.items(): change(i,'xxx','{{'+label+'}}')
            change(19,'由 +提供','由{{担保主体}}提供')
            token(22,'事实与理由')
            token(23,'补充说明')
            change(25,'Xx市xx区人民法院','{{法院}}')
        if tid=='L026':
            for i,label in {2:'申请日期',5:'申请执行人',8:'申请人联系方式',11:'被执行人',14:'被执行人联系方式',18:'其他被执行人',21:'其他被执行人联系方式'}.items(): change(i,'[xX]{3}','{{'+label+'}}')
            for i,label in {23:'执行依据',25:'执行理由',27:'执行请求一',28:'执行请求二',29:'执行请求三',30:'执行请求四',31:'补充请求'}.items(): token(i,label)
            append(33,'保全情况')
            append(34,'财产状况')
        text=''.join(n.text or '' for n in tree.iter(W+'t'))
        fields=list(dict.fromkeys(re.findall(r'{{([^{}]+)}}',text)))
        if not fields or any(f.startswith('field_') for f in fields): return None
        output=io.BytesIO()
        with ZipFile(output,'w') as out:
            for path in doc.namelist():
                put(out,path,ET.tostring(tree,encoding='utf-8',xml_declaration=True,standalone=True) if path=='word/document.xml' else doc.read(path))
        return output.getvalue(),fields


templates = source / 'assets/templates'
catalog = json.loads((templates / 'catalog.json').read_text())['templates']
assert len({t['id'] for t in catalog}) == len(catalog) == 192
index = []
with ZipFile(root / 'src/assets/litigation-templates.zip','w') as z:
    for t in catalog:
        tid = t['id']
        original = (source / t['path']).read_bytes()
        ref = json.loads((templates / 'index' / (tid+'.json')).read_text())
        assert hashlib.sha256(original).hexdigest() == t['prepared_sha256'] == ref['sha256']
        data = neutralize(original,tid)
        put(z,tid+'.docx',data)
        item = {k:t[k] for k in ('id','kind','cause','party','subject','legal_aid','readonly','track') if t.get(k)}
        item['version'] = hashlib.sha256(data).hexdigest()
        if tid in ['L012','L013','L014','L020','L021','L076','L077']:
            item['variables'] = list(dict.fromkeys(re.findall(r'{{([^{}]+)}}',' '.join(ref['paragraphs'].values()))))
        ready = prepare(data,tid)
        if ready:
            prepared,fields=ready
            put(z,tid+'-fields.docx',prepared)
            item['variables']=fields
            item['form']=hashlib.sha256(prepared).hexdigest()
        index.append(item)
(storage / 'litigation-templates.json').write_text(json.dumps(index,ensure_ascii=False,indent=2)+'\n')
